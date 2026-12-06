"""Layer 1 Automated QA Test Suite for Milestone 1 (QA-01, QA-02, QA-03, QA-04, QA-06, QA-07)."""

from __future__ import annotations

import asyncio
import json
import pathlib
from typing import Any

import httpx
import pytest
from tests.fixtures.virtual_serial import VirtualSerialPort

from mcp_engine.cli_wrapper import LocalSqliteCache, PlatformIOBridge
from mcp_engine.config import (
    EngineConfig,
    generate_session_token,
    normalize_windows_port,
    resolve_sandboxed_path,
)
from mcp_engine.kb import KnowledgeBase
from mcp_engine.serial_mux import SerialMultiplexer
from mcp_engine.server import create_app

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
KB_ROOT = REPO_ROOT / "knowledge-base"


# ---- QA-01: Serial Multiplexer Anti-Bentrok (Auto-Release & Auto-Resume) ----
@pytest.mark.asyncio
async def test_qa01_serial_multiplexer_auto_release_and_resume() -> None:
    events: list[dict[str, Any]] = []
    created_ports: list[VirtualSerialPort] = []

    def factory(port: str, baudrate: int, timeout: float) -> VirtualSerialPort:
        vp = VirtualSerialPort(port, baudrate, timeout, initial_lines=[b"Boot OK\r\n"])
        created_ports.append(vp)
        return vp

    async def on_event(ev: dict[str, Any]) -> None:
        events.append(ev)

    mux = SerialMultiplexer(
        kb=KnowledgeBase(KB_ROOT),
        serial_factory=factory,
        settle_delay_s=0.01,
        event_callback=on_event,
    )
    open_res = await mux.open_port("COM4", 115200)
    assert open_res["status"] == "OK"
    assert created_ports[0].is_open is True

    port_closed_during_flash = False

    async def fake_flash() -> dict[str, Any]:
        nonlocal port_closed_during_flash
        port_closed_during_flash = not created_ports[0].is_open
        return {"success": True, "exit_code": 0, "status": "OK", "raw_log": "Hash of data verified."}

    res = await mux.run_with_auto_release("COM4", fake_flash)
    assert res["success"] is True
    assert port_closed_during_flash is True
    assert len(created_ports) == 2
    assert created_ports[1].is_open is True

    event_names = [e["event"] for e in events]
    assert "PORT_PAUSED_FOR_FLASH" in event_names
    assert "PORT_RESUMED" in event_names
    assert event_names.index("PORT_PAUSED_FOR_FLASH") < event_names.index("PORT_RESUMED")

    await mux.close_all()


# ---- QA-02: Zero-Fake Telemetry ----
@pytest.mark.asyncio
async def test_qa02_zero_fake_telemetry_states() -> None:
    mux = SerialMultiplexer(kb=KnowledgeBase(KB_ROOT), settle_delay_s=0.01)
    # 1. No bridge connected -> HARDWARE_NOT_CONNECTED
    t_none = mux.read_electrical_telemetry()
    assert t_none["status"] == "HARDWARE_NOT_CONNECTED"
    assert t_none["bus_voltage_v"] is None
    assert t_none["current_ma"] is None

    # 2. Bridge connected but INA219 disconnected -> SENSOR_DISCONNECTED
    disconnected_pkt = (
        json.dumps(
            {
                "type": "telemetry",
                "seq": 1,
                "ts_ms": 1000,
                "voltage_rail": "5V",
                "power": {"sensor": "INA219", "connected": False, "bus_v": None, "current_ma": None},
                "gpio": {},
                "i2c_scan": [],
            }
        ).encode("utf-8")
        + b"\n"
    )
    bridge_id = b'{"type":"identity","role":"diagnostic_bridge","fw_version":"1.1.0"}\n'

    def bridge_factory(port: str, baudrate: int, timeout: float) -> VirtualSerialPort:
        return VirtualSerialPort(
            port, baudrate, timeout, identity_response=bridge_id, initial_lines=[disconnected_pkt]
        )

    mux2 = SerialMultiplexer(kb=KnowledgeBase(KB_ROOT), serial_factory=bridge_factory, settle_delay_s=0.01)
    await mux2.open_port("COM7", 115200)
    await asyncio.sleep(0.08)
    t_disc = mux2.read_electrical_telemetry("COM7")
    assert t_disc["status"] == "SENSOR_DISCONNECTED"
    assert t_disc["bus_voltage_v"] is None
    await mux2.close_all()


# ---- QA-03: Electrical Hazard Guardrail ----
def test_qa03_electrical_hazard_guardrails() -> None:
    kb = KnowledgeBase(KB_ROOT)

    # 5V signal to ESP32 GPIO4 + output on INPUT_ONLY GPIO34 + ADC2 with WiFi
    bad_plan = kb.validate_wiring_plan(
        board_id="esp32-devkit-v1",
        wifi_enabled=True,
        connections=[
            {"pin": "GPIO4", "direction": "input", "signal_voltage_v": 5.0, "component_id": "hc-sr04"},
            {"pin": "GPIO34", "direction": "output", "signal_voltage_v": 3.3},
            {"pin": "GPIO13", "direction": "input", "function": "ADC", "signal_voltage_v": 3.3},
        ],
    )
    assert bad_plan["valid"] is False
    joined = "\n".join(bad_plan["hazards"])
    assert "ELECTRICAL_HAZARD" in joined
    assert "INPUT_ONLY" in joined
    assert "ADC2_WIFI_CONFLICT" in joined

    # I2C address collision (INA219 & INA226 both default 0x40)
    i2c_conflict = kb.validate_wiring_plan(
        board_id="esp32-devkit-v1",
        connections=[
            {"pin": "GPIO21", "component_id": "ina219", "instance_id": "pwr1"},
            {"pin": "GPIO21", "component_id": "ina226", "instance_id": "pwr2"},
            {"pin": "GND"},
        ],
    )
    assert i2c_conflict["valid"] is False
    assert any("I2C_ADDRESS_CONFLICT" in h for h in i2c_conflict["hazards"])

    # Valid safe plan
    good_plan = kb.validate_wiring_plan(
        board_id="esp32-devkit-v1",
        wifi_enabled=True,
        connections=[
            {"pin": "GPIO21", "component_id": "bme280", "signal_voltage_v": 3.3},
            {"pin": "GPIO22", "component_id": "bme280", "signal_voltage_v": 3.3},
            {"pin": "GPIO32", "direction": "input", "function": "ADC", "signal_voltage_v": 3.3},
            {"pin": "GND"},
        ],
    )
    assert good_plan["valid"] is True
    assert good_plan["hazards"] == []


# ---- QA-04: Custom Library Fallback & Sandboxed Project Creation ----
def test_qa04_create_project_and_scaffold_custom_library(tmp_path: pathlib.Path) -> None:
    kb = KnowledgeBase(KB_ROOT)
    cache = LocalSqliteCache(tmp_path / "cache.sqlite3")
    pio = PlatformIOBridge(tmp_path, kb, cache)

    proj = pio.create_project("demo-esp32", "esp32-devkit-v1")
    assert proj["ok"] is True
    assert (tmp_path / "demo-esp32" / "platformio.ini").is_file()

    lib = pio.scaffold_custom_library(
        "demo-esp32",
        "CustomSensorX",
        "#pragma once\nint readSensorX();\n",
        '#include "CustomSensorX.h"\nint readSensorX() { return 42; }\n',
    )
    assert lib["ok"] is True
    lib_dir = tmp_path / "demo-esp32" / "lib" / "CustomSensorX"
    assert (lib_dir / "library.json").is_file()
    assert (lib_dir / "CustomSensorX.h").is_file()
    assert (lib_dir / "CustomSensorX.cpp").is_file()

    # Verify SQLite WAL cache works
    cache.set_library_cache("arduino:ina219", [{"name": "Adafruit INA219"}])
    assert cache.get_library_cache("arduino:ina219") == [{"name": "Adafruit INA219"}]


# ---- QA-06: Diagnostic Bridge Flash-Lock Protection ----
@pytest.mark.asyncio
async def test_qa06_diagnostic_bridge_flash_lock() -> None:
    bridge_id = b'{"type":"identity","role":"diagnostic_bridge","fw_version":"1.1.0"}\n'

    def bridge_factory(port: str, baudrate: int, timeout: float) -> VirtualSerialPort:
        return VirtualSerialPort(port, baudrate, timeout, identity_response=bridge_id)

    mux = SerialMultiplexer(kb=KnowledgeBase(KB_ROOT), serial_factory=bridge_factory, settle_delay_s=0.01)
    open_res = await mux.open_port("COM9", 115200)
    assert open_res["role"] == "diagnostic_bridge"

    called = False

    async def should_not_run() -> dict[str, Any]:
        nonlocal called
        called = True
        return {"success": True, "exit_code": 0}

    flash_res = await mux.run_with_auto_release("COM9", should_not_run, allow_bridge_update=False)
    assert flash_res["success"] is False
    assert flash_res["status"] == "PORT_LOCKED_BY_BRIDGE"
    assert called is False
    await mux.close_all()


# ---- QA-07: Local Security Auth, Origin Guard, Path Traversal & Windows COM10+ ----
@pytest.mark.asyncio
async def test_qa07_local_security_and_windows_port_normalization(tmp_path: pathlib.Path) -> None:
    assert normalize_windows_port("COM4") == "COM4"
    assert normalize_windows_port("COM12") == "\\\\.\\COM12"
    with pytest.raises(ValueError):
        normalize_windows_port("COM4; rm -rf /")

    with pytest.raises(PermissionError):
        resolve_sandboxed_path(tmp_path, "../../outside.txt")

    session_tok = generate_session_token()
    cfg = EngineConfig(
        workspace_root=tmp_path,
        kb_path=KB_ROOT,
        db_path=tmp_path / "test.sqlite3",
        lockfile_path=tmp_path / "engine.lock.json",
        token=session_tok,
    )
    app, _state = create_app(cfg, settle_delay_s=0.01)

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        # 1. Public /health works locally
        r_health = await client.get("/health")
        assert r_health.status_code == 200
        assert r_health.json() == {"status": "ok"}

        # 2. /mcp without token -> 401
        r_no_auth = await client.post("/mcp/", json={})
        assert r_no_auth.status_code == 401

        # 3. /mcp with disallowed Origin -> 403
        r_bad_origin = await client.post(
            "/mcp/",
            json={},
            headers={
                "Authorization": f"Bearer {session_tok}",
                "Origin": "https://evil.example",
            },
        )
        assert r_bad_origin.status_code == 403

        # 4. /health with invalid Host (DNS rebinding) -> 403
        r_bad_host = await client.get("/health", headers={"Host": "evil.example"})
        assert r_bad_host.status_code == 403
