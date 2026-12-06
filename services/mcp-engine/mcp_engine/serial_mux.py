"""Single-Owner Serial Multiplexer (Windows COM Safe + Diagnostic Bridge Flash-Lock).

Live Hardware Data Only: never fabricates voltage/current/power values. If no bridge
is connected, returns explicit HARDWARE_NOT_CONNECTED or SENSOR_DISCONNECTED.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

import serial
from serial.tools import list_ports

from mcp_engine.config import normalize_windows_port
from mcp_engine.kb import KnowledgeBase

EventCallback = Callable[[dict[str, Any]], Awaitable[None]]
logger = logging.getLogger(__name__)


class SerialPortLike(Protocol):
    """Minimal serial port interface (satisfied by pyserial.Serial and test fixtures)."""

    is_open: bool
    baudrate: int
    dtr: bool
    rts: bool

    def read(self, size: int = 1) -> bytes: ...
    def readline(self) -> bytes: ...
    def write(self, data: bytes) -> int | None: ...
    def flush(self) -> None: ...
    def close(self) -> None: ...


SerialFactory = Callable[[str, int, float], SerialPortLike]


def default_serial_factory(port: str, baudrate: int, timeout: float) -> SerialPortLike:
    return serial.Serial(port=port, baudrate=baudrate, timeout=timeout)


@dataclass
class PortSession:
    port: str
    baudrate: int
    handle: SerialPortLike | None = None
    role: str = "unknown"  # "target" | "diagnostic_bridge" | "unknown"
    paused_for_flash: bool = False
    ring_buffer: deque[dict[str, Any]] = field(default_factory=lambda: deque(maxlen=2000))
    last_telemetry: dict[str, Any] | None = None
    reader_task: asyncio.Task[None] | None = None


class SerialMultiplexer:
    """Single-owner manager for all physical serial ports."""

    def __init__(
        self,
        kb: KnowledgeBase,
        serial_factory: SerialFactory = default_serial_factory,
        settle_delay_s: float = 0.3,
        event_callback: EventCallback | None = None,
    ) -> None:
        self.kb = kb
        self._serial_factory = serial_factory
        self._settle_delay_s = settle_delay_s
        self._event_callback = event_callback
        self._sessions: dict[str, PortSession] = {}
        self._locks: dict[str, asyncio.Lock] = {}

    def _lock_for(self, norm_port: str) -> asyncio.Lock:
        if norm_port not in self._locks:
            self._locks[norm_port] = asyncio.Lock()
        return self._locks[norm_port]

    async def _emit(self, payload: dict[str, Any]) -> None:
        if self._event_callback is not None:
            await self._event_callback(payload)

    def list_connected_devices(self) -> list[dict[str, Any]]:
        devices: list[dict[str, Any]] = []
        for info in list_ports.comports():
            candidates = self.kb.detect_board_by_vid_pid(info.vid, info.pid)
            norm = normalize_windows_port(info.device)
            sess = self._sessions.get(norm)
            devices.append(
                {
                    "port": info.device,
                    "description": info.description,
                    "vid": f"0x{info.vid:04X}" if info.vid is not None else None,
                    "pid": f"0x{info.pid:04X}" if info.pid is not None else None,
                    "detected_board": candidates[0] if candidates else "unknown",
                    "candidate_boards": candidates,
                    "role": sess.role if sess else "unknown",
                    "is_open": bool(sess and sess.handle and sess.handle.is_open),
                    "baudrate": sess.baudrate if sess else None,
                }
            )
        return devices

    async def open_port(self, port: str, baudrate: int = 115200, probe_bridge: bool = True) -> dict[str, Any]:
        norm = normalize_windows_port(port)
        async with self._lock_for(norm):
            sess = self._sessions.get(norm)
            if sess and sess.handle and sess.handle.is_open:
                return {"status": "OK", "port": port, "baudrate": sess.baudrate, "role": sess.role}

            handle = await asyncio.to_thread(self._serial_factory, norm, baudrate, 0.1)
            sess = PortSession(port=port, baudrate=baudrate, handle=handle)
            self._sessions[norm] = sess

            if probe_bridge:
                await self._probe_bridge_identity(sess)

            sess.reader_task = asyncio.create_task(self._read_loop(norm, sess))
            return {"status": "OK", "port": port, "baudrate": baudrate, "role": sess.role}

    async def close_port(self, port: str) -> dict[str, Any]:
        norm = normalize_windows_port(port)
        async with self._lock_for(norm):
            sess = self._sessions.get(norm)
            if not sess:
                return {"status": "PORT_CLOSED", "port": port}
            await self._close_session_handle(sess)
            return {"status": "CLOSED", "port": port}

    async def close_all(self) -> None:
        for norm in list(self._sessions.keys()):
            async with self._lock_for(norm):
                await self._close_session_handle(self._sessions[norm])

    async def _close_session_handle(self, sess: PortSession) -> None:
        if sess.reader_task and not sess.reader_task.done():
            sess.reader_task.cancel()
            try:
                await sess.reader_task
            except asyncio.CancelledError:
                pass
        sess.reader_task = None
        if sess.handle and sess.handle.is_open:
            try:
                sess.handle.dtr = False
                sess.handle.rts = False
            except Exception as exc:
                logger.debug("Ignoring DTR/RTS release error on %s: %s", sess.port, exc)
            await asyncio.to_thread(sess.handle.close)
        sess.handle = None

    async def _probe_bridge_identity(self, sess: PortSession) -> None:
        """Send NDJSON identify handshake to detect Diagnostic Bridge (Flash-Lock protection)."""
        if not sess.handle or not sess.handle.is_open:
            return
        try:
            await asyncio.to_thread(sess.handle.write, b'{"cmd":"identify"}\n')
            await asyncio.to_thread(sess.handle.flush)
            raw = await asyncio.to_thread(sess.handle.readline)
            if raw:
                text = raw.decode("utf-8", errors="replace").strip()
                if text.startswith("{"):
                    parsed = json.loads(text)
                    if parsed.get("role") == "diagnostic_bridge":
                        sess.role = "diagnostic_bridge"
                        return
                    if parsed.get("type") == "telemetry":
                        sess.role = "diagnostic_bridge"
                        sess.last_telemetry = parsed
                        return
        except Exception as exc:
            logger.debug("Bridge identify probe skipped on %s: %s", sess.port, exc)
        if sess.role == "unknown":
            sess.role = "target"

    async def _read_loop(self, norm: str, sess: PortSession) -> None:
        while sess.handle and sess.handle.is_open and not sess.paused_for_flash:
            try:
                raw = await asyncio.to_thread(sess.handle.readline)
            except Exception:
                await asyncio.sleep(0.05)
                continue
            if not raw:
                await asyncio.sleep(0.02)
                continue
            ts = int(time.time())
            text = raw.decode("utf-8", errors="replace").rstrip("\r\n")
            entry = {"ts": ts, "data": text, "hex": raw.hex()}
            sess.ring_buffer.append(entry)

            if text.startswith("{"):
                try:
                    parsed = json.loads(text)
                    if parsed.get("role") == "diagnostic_bridge":
                        sess.role = "diagnostic_bridge"
                    elif parsed.get("type") == "telemetry":
                        sess.role = "diagnostic_bridge"
                        sess.last_telemetry = parsed
                        power = parsed.get("power", {})
                        connected = bool(power.get("connected", True))
                        await self._emit(
                            {
                                "event": "TELEMETRY_UPDATE",
                                "status": "OK" if connected else "SENSOR_DISCONNECTED",
                                "bus_v": power.get("bus_v") if connected else None,
                                "current_ma": power.get("current_ma") if connected else None,
                                "power_mw": power.get("power_mw") if connected else None,
                                "ts": ts,
                            }
                        )
                        continue
                except json.JSONDecodeError:
                    pass

            await self._emit(
                {
                    "event": "SERIAL_DATA",
                    "port": sess.port,
                    "line": text,
                    "encoding": "utf8",
                    "ts": ts,
                }
            )

    def read_serial_log(self, port: str, lines: int = 50, encoding: str = "utf8") -> dict[str, Any]:
        norm = normalize_windows_port(port)
        sess = self._sessions.get(norm)
        if not sess or not (sess.handle and sess.handle.is_open):
            return {"status": "PORT_CLOSED", "lines": []}
        tail = list(sess.ring_buffer)[-lines:]
        key = "hex" if encoding == "hex" else "data"
        return {"status": "OK", "lines": [{"timestamp": x["ts"], "data": x[key]} for x in tail]}

    async def send_serial_command(
        self, port: str, payload: str, append_newline: bool = True
    ) -> dict[str, Any]:
        norm = normalize_windows_port(port)
        async with self._lock_for(norm):
            sess = self._sessions.get(norm)
            if not sess or not sess.handle or not sess.handle.is_open:
                return {"sent": False, "bytes_written": 0, "status": "PORT_CLOSED"}
            data = (payload + ("\n" if append_newline else "")).encode("utf-8")
            written = await asyncio.to_thread(sess.handle.write, data)
            await asyncio.to_thread(sess.handle.flush)
            return {"sent": True, "bytes_written": int(written or len(data))}

    async def reset_board(self, port: str, mode: str = "normal") -> dict[str, Any]:
        norm = normalize_windows_port(port)
        async with self._lock_for(norm):
            sess = self._sessions.get(norm)
            if not sess or not sess.handle or not sess.handle.is_open:
                return {"ok": False, "status": "PORT_CLOSED"}
            if mode == "bootloader":
                sess.handle.dtr = False
                sess.handle.rts = True
                await asyncio.sleep(0.1)
                sess.handle.dtr = True
                sess.handle.rts = False
                await asyncio.sleep(0.05)
                sess.handle.dtr = False
            else:
                sess.handle.rts = True
                await asyncio.sleep(0.1)
                sess.handle.rts = False
            return {"ok": True, "port": port, "mode": mode}

    def is_diagnostic_bridge(self, port: str) -> bool:
        norm = normalize_windows_port(port)
        sess = self._sessions.get(norm)
        return bool(sess and sess.role == "diagnostic_bridge")

    async def run_with_auto_release(
        self,
        port: str,
        operation: Callable[[], Awaitable[dict[str, Any]]],
        allow_bridge_update: bool = False,
        triggered_by: str = "mcp_agent",
    ) -> dict[str, Any]:
        """Auto-release serial handle before flashing, wait Windows settle delay, then auto-resume."""
        norm = normalize_windows_port(port)
        async with self._lock_for(norm):
            sess = self._sessions.get(norm)
            if sess and sess.role == "diagnostic_bridge" and not allow_bridge_update:
                return {
                    "success": False,
                    "exit_code": -1,
                    "status": "PORT_LOCKED_BY_BRIDGE",
                    "raw_log": (
                        f"Flash ditolak: {port} teridentifikasi sebagai diagnostic_bridge. "
                        "Gunakan allow_bridge_update=true hanya dengan konfirmasi eksplisit user."
                    ),
                }

            was_open = bool(sess and sess.handle and sess.handle.is_open)
            prev_baud = sess.baudrate if sess else 115200

            if was_open and sess is not None:
                sess.paused_for_flash = True
                await self._emit(
                    {"event": "PORT_PAUSED_FOR_FLASH", "port": port, "triggered_by": triggered_by}
                )
                await self._close_session_handle(sess)
                await asyncio.sleep(self._settle_delay_s)

            try:
                result = await operation()
            finally:
                if was_open and sess is not None:
                    await asyncio.sleep(self._settle_delay_s)
                    handle = await asyncio.to_thread(self._serial_factory, norm, prev_baud, 0.1)
                    sess.handle = handle
                    sess.paused_for_flash = False
                    sess.reader_task = asyncio.create_task(self._read_loop(norm, sess))
                    await self._emit({"event": "PORT_RESUMED", "port": port})

            return result

    def read_electrical_telemetry(self, bridge_port: str | None = None) -> dict[str, Any]:
        """Return latest real telemetry from Diagnostic Bridge or explicit HARDWARE_NOT_CONNECTED."""
        target_sess: PortSession | None = None
        if bridge_port:
            norm = normalize_windows_port(bridge_port)
            sess = self._sessions.get(norm)
            if sess and sess.handle and sess.handle.is_open and sess.role == "diagnostic_bridge":
                target_sess = sess
        else:
            for sess in self._sessions.values():
                if sess.handle and sess.handle.is_open and sess.role == "diagnostic_bridge":
                    target_sess = sess
                    break

        if target_sess is None or target_sess.last_telemetry is None:
            return {
                "status": "HARDWARE_NOT_CONNECTED",
                "bus_voltage_v": None,
                "shunt_mv": None,
                "current_ma": None,
                "power_mw": None,
                "gpio": {},
                "i2c_scan": [],
            }

        pkt = target_sess.last_telemetry
        power = pkt.get("power", {})
        if not power.get("connected", True):
            return {
                "status": "SENSOR_DISCONNECTED",
                "bus_voltage_v": None,
                "shunt_mv": None,
                "current_ma": None,
                "power_mw": None,
                "gpio": pkt.get("gpio", {}),
                "i2c_scan": pkt.get("i2c_scan", []),
            }

        return {
            "status": "OK",
            "sensor": power.get("sensor"),
            "voltage_rail": pkt.get("voltage_rail"),
            "bus_voltage_v": power.get("bus_v"),
            "shunt_mv": power.get("shunt_mv"),
            "current_ma": power.get("current_ma"),
            "power_mw": power.get("power_mw"),
            "gpio": pkt.get("gpio", {}),
            "i2c_scan": pkt.get("i2c_scan", []),
        }
