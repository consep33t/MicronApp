"""Runtime configuration, port discovery, lockfile management, and path sandboxing."""

from __future__ import annotations

import asyncio
import json
import os
import pathlib
import re
import secrets
import socket
from dataclasses import dataclass, field
from datetime import UTC, datetime

PORT_RANGE_START = 8765
PORT_RANGE_END = 8799

SAFE_IDENT_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
SAFE_PORT_RE = re.compile(r"^(\\\\\.\\)?([Cc][Oo][Mm]\d{1,3}|/dev/[A-Za-z0-9._/-]+)$")


def default_lockfile_path() -> pathlib.Path:
    local_app_data = os.getenv("LOCALAPPDATA")
    if local_app_data:
        base = pathlib.Path(local_app_data) / "micronApp"
    else:
        base = pathlib.Path.home() / ".micronApp"
    base.mkdir(parents=True, exist_ok=True)
    return base / "engine.lock.json"


def default_kb_path() -> pathlib.Path:
    env_path = os.getenv("MICRON_KB_PATH")
    if env_path:
        return pathlib.Path(env_path).resolve()
    return (pathlib.Path(__file__).resolve().parents[3] / "knowledge-base").resolve()


def default_db_path() -> pathlib.Path:
    env_path = os.getenv("MICRON_DB_PATH")
    if env_path:
        return pathlib.Path(env_path).resolve()
    return default_lockfile_path().parent / "micron_cache.sqlite3"


def find_available_port(start: int = PORT_RANGE_START, end: int = PORT_RANGE_END) -> int:
    for port in range(start, end + 1):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError(f"No available local TCP port in range {start}-{end}")


def generate_session_token() -> str:
    return secrets.token_hex(32)


def normalize_windows_port(port: str) -> str:
    """Normalize Windows COM10+ ports to \\\\.\\COMx format while validating syntax."""
    cleaned = port.strip()
    if not SAFE_PORT_RE.match(cleaned):
        raise ValueError(f"Invalid serial port identifier: {port!r}")
    if cleaned.upper().startswith("COM"):
        num = int(cleaned[3:])
        if num >= 10:
            return f"\\\\.\\{cleaned.upper()}"
        return cleaned.upper()
    return cleaned


def validate_identifier(value: str, field_name: str) -> str:
    cleaned = value.strip()
    if not SAFE_IDENT_RE.match(cleaned):
        raise ValueError(f"Invalid {field_name}: {value!r}")
    return cleaned


def resolve_sandboxed_path(workspace_root: pathlib.Path, target_path: str | pathlib.Path) -> pathlib.Path:
    """Ensure target_path resolves strictly inside workspace_root (prevents path traversal)."""
    root = workspace_root.resolve()
    candidate = pathlib.Path(target_path)
    resolved = (root / candidate).resolve() if not candidate.is_absolute() else candidate.resolve()
    try:
        resolved.relative_to(root)
    except ValueError as exc:
        raise PermissionError(
            f"Path traversal blocked: {target_path!r} escapes workspace {str(root)!r}"
        ) from exc
    return resolved


def is_pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


@dataclass
class EngineConfig:
    workspace_root: pathlib.Path
    kb_path: pathlib.Path = field(default_factory=default_kb_path)
    db_path: pathlib.Path = field(default_factory=default_db_path)
    lockfile_path: pathlib.Path = field(default_factory=default_lockfile_path)
    host: str = "127.0.0.1"
    port: int = PORT_RANGE_START
    token: str = field(default_factory=generate_session_token)
    parent_pid: int | None = None

    def write_lockfile(self) -> None:
        self.lockfile_path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "pid": os.getpid(),
            "parent_pid": self.parent_pid,
            "port": self.port,
            "mcp_url": f"http://{self.host}:{self.port}/mcp",
            "ws_url": f"ws://{self.host}:{self.port}/ws/events",
            "token": self.token,
            "started_at": datetime.now(UTC).isoformat(),
        }
        self.lockfile_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    def remove_lockfile(self) -> None:
        try:
            if self.lockfile_path.exists():
                self.lockfile_path.unlink()
        except OSError:
            pass


def read_lockfile(lockfile_path: pathlib.Path | None = None) -> dict[str, object] | None:
    path = lockfile_path or default_lockfile_path()
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


async def parent_pid_watchdog(
    parent_pid: int, on_parent_dead: asyncio.Event, interval_s: float = 2.0
) -> None:
    """Monitor parent Tauri PID; signal shutdown if parent dies unexpectedly."""
    while not on_parent_dead.is_set():
        if not is_pid_alive(parent_pid):
            on_parent_dead.set()
            return
        await asyncio.sleep(interval_s)
