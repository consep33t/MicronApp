"""Safe PlatformIO CLI Wrapper (shell=False), Workspace Ops, and SQLite WAL Cache."""

from __future__ import annotations

import asyncio
import json
import pathlib
import re
import shutil
import sqlite3
import subprocess
import sys
from datetime import UTC, datetime
from typing import Any

from mcp_engine.config import resolve_sandboxed_path, validate_identifier
from mcp_engine.kb import KnowledgeBase

FLASH_PCT_RE = re.compile(r"Flash:\s*\[.*?\]\s*([\d.]+)%")
RAM_PCT_RE = re.compile(r"RAM:\s*\[.*?\]\s*([\d.]+)%")
ERROR_LINE_RE = re.compile(r"(error:|fatal error:)", re.IGNORECASE)
WARN_LINE_RE = re.compile(r"warning:", re.IGNORECASE)
ESP_CHIP_RE = re.compile(r"(?:Chip is|Chip type:)\s+(.+)")
ESP_FEATURES_RE = re.compile(r"Features:\s+(.+)")
ESP_CRYSTAL_RE = re.compile(r"(?:Crystal is|Crystal frequency:)\s+(.+)")
ESP_MAC_RE = re.compile(r"MAC:\s+([0-9a-fA-F:]+)")
ESP_FLASH_SIZE_RE = re.compile(r"Detected flash size:\s+(.+)")
SAFE_HOST_RE = re.compile(r"^[A-Za-z0-9.-]{1,64}$")

PARTITION_PRESETS: dict[str, dict[str, Any]] = {
    "default_4mb": {
        "label": "Default 4MB (2x 1.25MB OTA App + 1.4MB LittleFS)",
        "app_pct": 64,
        "fs_pct": 34,
        "nvs_pct": 2,
        "csv": (
            "# Name,   Type, SubType, Offset,  Size, Flags\n"
            "nvs,      data, nvs,     0x9000,  0x5000,\n"
            "otadata,  data, ota,     0xe000,  0x2000,\n"
            "app0,     app,  ota_0,   0x10000, 0x140000,\n"
            "app1,     app,  ota_1,   0x150000,0x140000,\n"
            "spiffs,   data, spiffs,  0x290000,0x160000,\n"
            "coredump, data, coredump,0x3F0000,0x10000,\n"
        ),
    },
    "huge_app_4mb": {
        "label": "Huge App 4MB (3.0MB Single App + 0.9MB LittleFS)",
        "app_pct": 75,
        "fs_pct": 23,
        "nvs_pct": 2,
        "csv": (
            "# Name,   Type, SubType, Offset,  Size, Flags\n"
            "nvs,      data, nvs,     0x9000,  0x5000,\n"
            "otadata,  data, ota,     0xe000,  0x2000,\n"
            "app0,     app,  ota_0,   0x10000, 0x300000,\n"
            "spiffs,   data, spiffs,  0x310000,0xE0000,\n"
            "coredump, data, coredump,0x3F0000,0x10000,\n"
        ),
    },
    "min_spiffs_ota_4mb": {
        "label": "Max OTA 4MB (2x 1.9MB OTA App + 192KB LittleFS)",
        "app_pct": 93,
        "fs_pct": 5,
        "nvs_pct": 2,
        "csv": (
            "# Name,   Type, SubType, Offset,  Size, Flags\n"
            "nvs,      data, nvs,     0x9000,  0x5000,\n"
            "otadata,  data, ota,     0xe000,  0x2000,\n"
            "app0,     app,  ota_0,   0x10000, 0x1E0000,\n"
            "app1,     app,  ota_1,   0x1F0000,0x1E0000,\n"
            "spiffs,   data, spiffs,  0x3D0000,0x20000,\n"
            "coredump, data, coredump,0x3F0000,0x10000,\n"
        ),
    },
}


class LocalSqliteCache:
    """SQLite WAL Mode local cache matching docs/iot-backend-data-spec.md."""

    def __init__(self, db_path: pathlib.Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path)
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA foreign_keys = ON;")
        return conn

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS devices (
                    device_id TEXT PRIMARY KEY,
                    board_type TEXT NOT NULL,
                    firmware_version TEXT,
                    last_seen TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                );
                CREATE TABLE IF NOT EXISTS telemetry_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    device_id TEXT NOT NULL,
                    metric_name TEXT NOT NULL,
                    metric_value REAL NOT NULL,
                    unit TEXT NOT NULL,
                    recorded_at TEXT NOT NULL,
                    FOREIGN KEY (device_id) REFERENCES devices(device_id)
                );
                CREATE INDEX IF NOT EXISTS idx_telemetry_device_time
                    ON telemetry_logs(device_id, recorded_at DESC);
                CREATE TABLE IF NOT EXISTS serial_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    port TEXT NOT NULL,
                    direction TEXT NOT NULL CHECK (direction IN ('rx', 'tx')),
                    payload TEXT NOT NULL,
                    recorded_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS library_cache (
                    query_key TEXT PRIMARY KEY,
                    response_json TEXT NOT NULL,
                    cached_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS mqtt_outbox (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    topic TEXT NOT NULL,
                    payload TEXT NOT NULL,
                    qos INTEGER NOT NULL DEFAULT 1,
                    synced INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );
                """
            )

    def get_library_cache(self, query_key: str) -> list[dict[str, Any]] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT response_json FROM library_cache WHERE query_key = ?", (query_key,)
            ).fetchone()
            if not row:
                return None
            return list(json.loads(row[0]))

    def set_library_cache(self, query_key: str, results: list[dict[str, Any]]) -> None:
        now = datetime.now(UTC).isoformat()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO library_cache(query_key, response_json, cached_at)
                VALUES (?, ?, ?)
                ON CONFLICT(query_key) DO UPDATE SET
                    response_json = excluded.response_json,
                    cached_at = excluded.cached_at
                """,
                (query_key, json.dumps(results), now),
            )


def resolve_pio_executable() -> str:
    """Locate pio executable inside active venv first, then system PATH."""
    venv_pio = pathlib.Path(sys.executable).parent / ("pio.exe" if sys.platform == "win32" else "pio")
    if venv_pio.is_file():
        return str(venv_pio)
    found = shutil.which("pio")
    if found:
        return found
    raise FileNotFoundError("PlatformIO CLI ('pio') not found in active venv or PATH.")


class PlatformIOBridge:
    """Deterministic, shell=False wrapper around PlatformIO CLI and sandboxed workspace ops."""

    def __init__(self, workspace_root: pathlib.Path, kb: KnowledgeBase, cache: LocalSqliteCache) -> None:
        self.workspace_root = workspace_root.resolve()
        self.kb = kb
        self.cache = cache

    async def _run_subprocess(self, args: list[str], cwd: pathlib.Path | None = None) -> tuple[int, str, str]:
        """Run external CLI strictly with shell=False to eliminate command injection."""
        def _exec() -> subprocess.CompletedProcess[str]:
            return subprocess.run(
                args,
                cwd=str(cwd) if cwd else None,
                shell=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=False,
            )

        proc = await asyncio.to_thread(_exec)
        return proc.returncode, proc.stdout, proc.stderr

    def list_projects(self) -> list[str]:
        """List all PlatformIO projects (containing platformio.ini) inside workspaces/."""
        ws_dir = self.workspace_root / "workspaces"
        if not ws_dir.is_dir():
            return []
        found: list[str] = []
        for ini in sorted(ws_dir.rglob("platformio.ini")):
            if ".pio" not in ini.parts:
                found.append(str(ini.parent.relative_to(self.workspace_root)).replace("\\", "/"))
        return found

    async def search_boards(self, query: str) -> dict[str, Any]:
        """Search PlatformIO official board registry (pio boards <query> --json-output)."""
        clean_q = query.strip()
        if len(clean_q) > 80:
            raise ValueError("Board search query too long")
        pio = resolve_pio_executable()
        args = [pio, "boards", "--json-output"]
        if clean_q:
            args.insert(2, clean_q)
        rc, out, err = await self._run_subprocess(args)
        if rc == 0 and out.strip():
            try:
                parsed = json.loads(out)
                if isinstance(parsed, list):
                    return {"ok": True, "boards": parsed[:40]}
            except json.JSONDecodeError:
                pass
        return {"ok": False, "boards": [], "raw_error": err or out}

    async def run_pio_task(
        self, project_path: str, env: str, target: str, port: str | None = None
    ) -> dict[str, Any]:
        """Run safe allowlisted PlatformIO task (clean, buildfs, uploadfs, erase)."""
        allowed = {"clean", "buildfs", "uploadfs", "erase"}
        if target not in allowed:
            raise ValueError(f"Unsupported PlatformIO task target: {target!r}")
        safe_env = validate_identifier(env, "env")
        proj_dir = resolve_sandboxed_path(self.workspace_root, project_path)
        pio = resolve_pio_executable()
        args = [pio, "run", "-d", str(proj_dir), "-e", safe_env, "-t", target]
        if port and target in {"uploadfs", "erase"}:
            args.extend(["--upload-port", port])
        rc, out, err = await self._run_subprocess(args)
        return {
            "success": rc == 0,
            "exit_code": rc,
            "target": target,
            "raw_log": f"{out}\n{err}".strip(),
        }

    def create_project(self, name: str, board_id: str, framework: str = "arduino") -> dict[str, Any]:
        safe_name = validate_identifier(name, "project name")
        safe_fw = validate_identifier(framework, "framework")
        board = self.kb.get_board(board_id)
        if board is None:
            return {
                "ok": False,
                "error": f"Board {board_id!r} tidak ditemukan di knowledge-base/boards/.",
            }

        proj_dir = resolve_sandboxed_path(self.workspace_root, safe_name)
        (proj_dir / "src").mkdir(parents=True, exist_ok=True)
        (proj_dir / "lib").mkdir(parents=True, exist_ok=True)
        (proj_dir / "include").mkdir(parents=True, exist_ok=True)

        pio_board = board["platformio_board"]
        platform = "espressif32" if "esp32" in board_id else "atmelavr"
        ini_content = (
            f"[env:{board_id}]\n"
            f"platform = {platform}\n"
            f"board = {pio_board}\n"
            f"framework = {safe_fw}\n"
            f"monitor_speed = 115200\n"
        )
        (proj_dir / "platformio.ini").write_text(ini_content, encoding="utf-8")
        main_cpp = proj_dir / "src" / "main.cpp"
        if not main_cpp.exists():
            main_cpp.write_text(
                "#include <Arduino.h>\n\n"
                "void setup() {\n"
                "  Serial.begin(115200);\n"
                "}\n\n"
                "void loop() {\n"
                "  delay(1000);\n"
                "}\n",
                encoding="utf-8",
            )
        return {"ok": True, "project_path": str(proj_dir), "env": board_id}

    def scaffold_custom_library(
        self,
        project_path: str,
        lib_name: str,
        header_code: str,
        source_code: str,
    ) -> dict[str, Any]:
        safe_lib = validate_identifier(lib_name, "lib_name")
        proj_dir = resolve_sandboxed_path(self.workspace_root, project_path)
        lib_dir = resolve_sandboxed_path(proj_dir, pathlib.Path("lib") / safe_lib)
        lib_dir.mkdir(parents=True, exist_ok=True)

        lib_json = {
            "name": safe_lib,
            "version": "0.1.0",
            "description": f"Custom local library {safe_lib} generated by micronApp",
            "frameworks": ["arduino", "espidf"],
            "platforms": ["espressif32", "atmelavr"],
        }
        (lib_dir / "library.json").write_text(json.dumps(lib_json, indent=2), encoding="utf-8")
        (lib_dir / f"{safe_lib}.h").write_text(header_code, encoding="utf-8")
        (lib_dir / f"{safe_lib}.cpp").write_text(source_code, encoding="utf-8")
        return {
            "ok": True,
            "library_dir": str(lib_dir),
            "files": ["library.json", f"{safe_lib}.h", f"{safe_lib}.cpp"],
        }

    async def detect_esp_chip(self, port: str) -> dict[str, Any]:
        """Use esptool (shell=False) to accurately identify exact ESP32 family, flash size, and MAC."""
        rc, out, err = await self._run_subprocess(
            [sys.executable, "-m", "esptool", "--port", port, "flash-id"]
        )
        combined = f"{out}\n{err}".strip()
        chip_m = ESP_CHIP_RE.search(combined)
        feat_m = ESP_FEATURES_RE.search(combined)
        xtal_m = ESP_CRYSTAL_RE.search(combined)
        mac_m = ESP_MAC_RE.search(combined)
        flash_m = ESP_FLASH_SIZE_RE.search(combined)

        chip_str = chip_m.group(1).strip() if chip_m else None
        recommended_board = "unknown"
        if chip_str:
            upper = chip_str.upper()
            if "ESP32-S3" in upper:
                recommended_board = "esp32-s3-devkitc-1"
            elif "ESP32-C3" in upper:
                recommended_board = "esp32-c3-supermini"
            elif "ESP32" in upper:
                recommended_board = "esp32-devkit-v1"

        return {
            "success": rc == 0 and chip_str is not None,
            "exit_code": rc,
            "port": port,
            "chip_model": chip_str,
            "features": feat_m.group(1).strip() if feat_m else None,
            "crystal": xtal_m.group(1).strip() if xtal_m else None,
            "mac": mac_m.group(1).strip() if mac_m else None,
            "flash_size": flash_m.group(1).strip() if flash_m else None,
            "recommended_kb_board": recommended_board,
            "raw_log": combined,
        }

    async def compile_firmware(self, project_path: str, env: str) -> dict[str, Any]:
        safe_env = validate_identifier(env, "env")
        proj_dir = resolve_sandboxed_path(self.workspace_root, project_path)
        pio = resolve_pio_executable()
        rc, out, err = await self._run_subprocess([pio, "run", "-d", str(proj_dir), "-e", safe_env])
        combined = f"{out}\n{err}".strip()
        return self._parse_compile_output(rc, combined)

    async def upload_ota(
        self,
        project_path: str,
        env: str,
        host: str,
        ota_port: int = 3232,
        auth_password: str = "",
    ) -> dict[str, Any]:
        """Flash ESP32 over WiFi (ArduinoOTA / espota) via PlatformIO with shell=False."""
        clean_host = host.strip()
        if not SAFE_HOST_RE.match(clean_host):
            raise ValueError(f"Invalid OTA host/IP: {host!r}")
        if not (1 <= ota_port <= 65535):
            raise ValueError(f"Invalid OTA port: {ota_port}")
        safe_env = validate_identifier(env, "env")
        proj_dir = resolve_sandboxed_path(self.workspace_root, project_path)
        pio = resolve_pio_executable()
        args = [
            pio,
            "run",
            "-d",
            str(proj_dir),
            "-e",
            safe_env,
            "-t",
            "upload",
            "--upload-port",
            clean_host,
        ]
        if ota_port != 3232:
            args.extend(["--upload-flags", f"--port={ota_port}"])
        if auth_password.strip():
            args.extend(["--upload-flags", f"--auth={auth_password.strip()}"])
        rc, out, err = await self._run_subprocess(args)
        return {
            "success": rc == 0,
            "exit_code": rc,
            "status": "OK" if rc == 0 else "OTA_FLASH_FAILED",
            "host": clean_host,
            "raw_log": f"{out}\n{err}".strip(),
        }

    def apply_partition_preset(self, project_path: str, preset_id: str) -> dict[str, Any]:
        """Write verified ESP32 partitions.csv and link board_build.partitions in platformio.ini."""
        if preset_id not in PARTITION_PRESETS:
            raise ValueError(f"Unknown partition preset: {preset_id!r}")
        proj_dir = resolve_sandboxed_path(self.workspace_root, project_path)
        csv_path = resolve_sandboxed_path(proj_dir, "partitions.csv")
        csv_text = str(PARTITION_PRESETS[preset_id]["csv"])
        csv_path.write_text(csv_text, encoding="utf-8")

        ini_path = resolve_sandboxed_path(proj_dir, "platformio.ini")
        if ini_path.is_file():
            ini_text = ini_path.read_text(encoding="utf-8")
            if "board_build.partitions" in ini_text:
                ini_text = re.sub(
                    r"board_build\.partitions\s*=.*",
                    "board_build.partitions = partitions.csv",
                    ini_text,
                )
            else:
                ini_text = ini_text.rstrip() + "\nboard_build.partitions = partitions.csv\n"
            ini_path.write_text(ini_text, encoding="utf-8")

        return {
            "ok": True,
            "preset_id": preset_id,
            "file": "partitions.csv",
            "csv": csv_text,
        }

    async def upload_firmware(self, project_path: str, env: str, port: str) -> dict[str, Any]:
        safe_env = validate_identifier(env, "env")
        proj_dir = resolve_sandboxed_path(self.workspace_root, project_path)
        pio = resolve_pio_executable()
        rc, out, err = await self._run_subprocess(
            [pio, "run", "-d", str(proj_dir), "-e", safe_env, "-t", "upload", "--upload-port", port]
        )
        combined = f"{out}\n{err}".strip()
        return {
            "success": rc == 0,
            "exit_code": rc,
            "status": "OK" if rc == 0 else "FLASH_FAILED",
            "raw_log": combined,
        }

    async def search_library(self, query: str, framework: str = "arduino") -> dict[str, Any]:
        clean_q = query.strip()
        if not clean_q or len(clean_q) > 100:
            raise ValueError("Invalid library search query")
        cache_key = f"{framework}:{clean_q.lower()}"

        def _query_registry() -> list[dict[str, Any]]:
            from platformio.registry.client import RegistryClient

            client = RegistryClient()
            res = client.list_packages(query=clean_q, qualifiers={"types": ["library"]})
            items = res.get("items", []) if isinstance(res, dict) else []
            return list(items) if isinstance(items, list) else []

        try:
            items = await asyncio.to_thread(_query_registry)
            if items:
                self.cache.set_library_cache(cache_key, items)
                return {"ok": True, "source": "live", "items": items}
        except Exception as exc:
            err_msg = str(exc)
        else:
            err_msg = ""

        cached = self.cache.get_library_cache(cache_key)
        if cached is not None:
            return {"ok": True, "source": "sqlite_cache", "items": cached}
        return {"ok": False, "source": "error", "items": [], "raw_error": err_msg}

    async def install_library(
        self, project_path: str, library_name: str, version: str | None = None
    ) -> dict[str, Any]:
        proj_dir = resolve_sandboxed_path(self.workspace_root, project_path)
        pkg_spec = f"{library_name.strip()}@{version.strip()}" if version else library_name.strip()
        pio = resolve_pio_executable()
        rc, out, err = await self._run_subprocess(
            [pio, "pkg", "install", "-d", str(proj_dir), "-l", pkg_spec]
        )
        return {
            "success": rc == 0,
            "exit_code": rc,
            "library": pkg_spec,
            "raw_log": f"{out}\n{err}".strip(),
        }

    @staticmethod
    def _parse_compile_output(exit_code: int, raw_log: str) -> dict[str, Any]:
        errors: list[str] = []
        warnings: list[str] = []
        for line in raw_log.splitlines():
            if ERROR_LINE_RE.search(line):
                errors.append(line.strip())
            elif WARN_LINE_RE.search(line):
                warnings.append(line.strip())
        flash_m = FLASH_PCT_RE.search(raw_log)
        ram_m = RAM_PCT_RE.search(raw_log)
        return {
            "success": exit_code == 0,
            "exit_code": exit_code,
            "errors": errors,
            "warnings": warnings,
            "flash_usage_pct": float(flash_m.group(1)) if flash_m else None,
            "ram_usage_pct": float(ram_m.group(1)) if ram_m else None,
            "raw_log": raw_log,
        }
