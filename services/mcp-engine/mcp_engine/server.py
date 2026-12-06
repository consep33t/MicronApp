"""FastAPI + MCPServer (Streamable HTTP) + Multiplexed WebSocket + Local Security."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import pathlib
import shlex
import shutil
import subprocess
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any

import uvicorn
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import StreamingResponse
from mcp.server.mcpserver import MCPServer
from starlette.types import ASGIApp

from mcp_engine.cli_wrapper import PARTITION_PRESETS, LocalSqliteCache, PlatformIOBridge
from mcp_engine.config import (
    EngineConfig,
    find_available_port,
    parent_pid_watchdog,
    resolve_sandboxed_path,
)
from mcp_engine.context_manager import LocalContextManager
from mcp_engine.dev_tools import (
    PARTITION_PRESET_CSVS,
    analyze_firmware_memory,
    build_diagnostics_bundle,
    decode_esp_crash,
    generate_wiring_sketch,
    parse_and_validate_partitions,
    save_partition_table,
)
from mcp_engine.iot_stack import LocalIotStack, generate_iot_db_schema
from mcp_engine.kb import KnowledgeBase
from mcp_engine.lab_engine import LabStorage, generate_blynk_scaffold, install_micronlink_library
from mcp_engine.protocol_tools import (
    build_modbus_rtu_frame,
    compute_checksums,
    verify_modbus_rtu_frame,
)
from mcp_engine.security import RawLocalSecurityMiddleware
from mcp_engine.serial_mux import SerialFactory, SerialMultiplexer, default_serial_factory
from mcp_engine.templates_gallery import apply_firmware_template, list_firmware_templates


@dataclass
class EngineState:
    config: EngineConfig
    kb: KnowledgeBase
    cache: LocalSqliteCache
    pio: PlatformIOBridge
    mux: SerialMultiplexer
    iot: LocalIotStack
    ctx: LocalContextManager
    lab: LabStorage
    mcp: MCPServer
    ws_clients: set[WebSocket] = field(default_factory=set)
    active_project: str | None = None

    async def broadcast_event(self, payload: dict[str, Any]) -> None:
        dead: list[WebSocket] = []
        for ws in list(self.ws_clients):
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.ws_clients.discard(ws)


def build_mcp_server(state: EngineState) -> MCPServer:
    """Register all 7 MCP Resources and core MCP Tools on MCPServer."""
    mcp = MCPServer("micronApp")

    # ---- 7 MCP Resources (Read-Only Passive Context) ----
    @mcp.resource("iot://ports")
    def res_ports() -> str:
        return json.dumps(state.mux.list_connected_devices(), indent=2)

    @mcp.resource("iot://project/status")
    def res_project_status() -> str:
        return json.dumps(
            {
                "workspace_root": str(state.config.workspace_root),
                "active_project": state.active_project,
                "boards_available": state.kb.list_boards(),
                "components_available": state.kb.list_components(),
            },
            indent=2,
        )

    @mcp.resource("iot://serial/{port}/tail")
    def res_serial_tail(port: str) -> str:
        return json.dumps(state.mux.read_serial_log(port, lines=100), indent=2)

    @mcp.resource("iot://telemetry/power")
    def res_telemetry_power() -> str:
        return json.dumps(state.mux.read_electrical_telemetry(), indent=2)

    @mcp.resource("iot://kb/boards/{board_id}")
    def res_kb_board(board_id: str) -> str:
        board = state.kb.get_board(board_id)
        if board is None:
            return json.dumps({"error": f"Board {board_id!r} not found in knowledge-base"})
        return json.dumps(board, indent=2)

    @mcp.resource("iot://kb/components/{component_id}")
    def res_kb_component(component_id: str) -> str:
        comp = state.kb.get_component(component_id)
        if comp is None:
            return json.dumps({"error": f"Component {component_id!r} not found in knowledge-base"})
        return json.dumps(comp, indent=2)

    @mcp.resource("iot://mqtt/messages/tail")
    def res_mqtt_tail() -> str:
        return json.dumps(state.iot.read_messages(limit=100), indent=2)

    # ---- A. Workspace & File/Editor Tools ----
    @mcp.tool()
    def get_workspace_info() -> dict[str, Any]:
        return {
            "workspace_root": str(state.config.workspace_root),
            "active_project": state.active_project,
            "boards_available": state.kb.list_boards(),
        }

    @mcp.tool()
    def create_project(name: str, board_id: str, framework: str = "arduino") -> dict[str, Any]:
        res = state.pio.create_project(name, board_id, framework)
        if res.get("ok"):
            state.active_project = name
        return res

    @mcp.tool()
    def list_files(project_path: str, glob: str = "**/*") -> dict[str, Any]:
        proj = resolve_sandboxed_path(state.config.workspace_root, project_path)
        files = [str(p.relative_to(proj)) for p in sorted(proj.glob(glob)) if p.is_file()]
        return {"ok": True, "files": files}

    @mcp.tool()
    def read_file(
        project_path: str,
        rel_path: str,
        start_line: int | None = None,
        end_line: int | None = None,
    ) -> dict[str, Any]:
        proj = resolve_sandboxed_path(state.config.workspace_root, project_path)
        target = resolve_sandboxed_path(proj, rel_path)
        lines = target.read_text(encoding="utf-8").splitlines()
        s = max(1, start_line) - 1 if start_line else 0
        e = end_line if end_line else len(lines)
        return {"ok": True, "rel_path": rel_path, "content": "\n".join(lines[s:e])}

    @mcp.tool()
    async def write_file(project_path: str, rel_path: str, content: str) -> dict[str, Any]:
        proj = resolve_sandboxed_path(state.config.workspace_root, project_path)
        target = resolve_sandboxed_path(proj, rel_path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        await state.broadcast_event(
            {"event": "FILE_CHANGED", "rel_path": rel_path, "triggered_by": "mcp_agent"}
        )
        return {"ok": True, "rel_path": rel_path, "bytes": len(content.encode("utf-8"))}

    @mcp.tool()
    async def patch_file(project_path: str, rel_path: str, target: str, replacement: str) -> dict[str, Any]:
        proj = resolve_sandboxed_path(state.config.workspace_root, project_path)
        file_p = resolve_sandboxed_path(proj, rel_path)
        text = file_p.read_text(encoding="utf-8")
        if target not in text:
            return {"ok": False, "error": "Target text not found in file"}
        file_p.write_text(text.replace(target, replacement), encoding="utf-8")
        await state.broadcast_event(
            {"event": "FILE_CHANGED", "rel_path": rel_path, "triggered_by": "mcp_agent"}
        )
        return {"ok": True, "rel_path": rel_path}

    # ---- B. Device, Build & Flashing Tools ----
    @mcp.tool()
    def list_connected_devices() -> list[dict[str, Any]]:
        return state.mux.list_connected_devices()

    @mcp.tool()
    async def detect_esp_chip(port: str) -> dict[str, Any]:
        async def _probe() -> dict[str, Any]:
            return await state.pio.detect_esp_chip(port)

        return await state.mux.run_with_auto_release(
            port=port,
            operation=_probe,
            allow_bridge_update=False,
            triggered_by="mcp_agent",
        )

    @mcp.tool()
    async def compile_firmware(project_path: str, env: str) -> dict[str, Any]:
        await state.broadcast_event(
            {"event": "MCP_TOOL_CALLED", "tool": "compile_firmware", "status": "running"}
        )
        res = await state.pio.compile_firmware(project_path, env)
        await state.broadcast_event(
            {
                "event": "MCP_TOOL_CALLED",
                "tool": "compile_firmware",
                "status": "success" if res["success"] else "error",
            }
        )
        return res

    @mcp.tool()
    async def flash_firmware(
        project_path: str, env: str, port: str, allow_bridge_update: bool = False
    ) -> dict[str, Any]:
        async def _upload() -> dict[str, Any]:
            return await state.pio.upload_firmware(project_path, env, port)

        return await state.mux.run_with_auto_release(
            port=port,
            operation=_upload,
            allow_bridge_update=allow_bridge_update,
            triggered_by="mcp_agent",
        )

    # ---- C. Serial Monitor & Board Control ----
    @mcp.tool()
    async def open_serial_port(port: str, baudrate: int = 115200) -> dict[str, Any]:
        return await state.mux.open_port(port, baudrate=baudrate)

    @mcp.tool()
    def read_serial_log(port: str, lines: int = 50, encoding: str = "utf8") -> dict[str, Any]:
        return state.mux.read_serial_log(port, lines=lines, encoding=encoding)

    @mcp.tool()
    async def send_serial_command(
        port: str, payload: str, append_newline: bool = True
    ) -> dict[str, Any]:
        return await state.mux.send_serial_command(port, payload, append_newline=append_newline)

    @mcp.tool()
    async def reset_board(port: str, mode: str = "normal") -> dict[str, Any]:
        return await state.mux.reset_board(port, mode=mode)

    # ---- D. Library Management ----
    @mcp.tool()
    async def search_library(query: str, framework: str = "arduino") -> dict[str, Any]:
        return await state.pio.search_library(query, framework=framework)

    @mcp.tool()
    async def install_library(
        project_path: str, library_name: str, version: str | None = None
    ) -> dict[str, Any]:
        return await state.pio.install_library(project_path, library_name, version=version)

    @mcp.tool()
    def scaffold_custom_library(
        project_path: str, lib_name: str, header_code: str, source_code: str
    ) -> dict[str, Any]:
        return state.pio.scaffold_custom_library(project_path, lib_name, header_code, source_code)

    # ---- E. Electrical Guardrail, Telemetry & Diagnostics ----
    @mcp.tool()
    def recommend_components_and_pins(board_id: str, component_ids: list[str]) -> dict[str, Any]:
        return state.kb.recommend_components_and_pins(board_id, component_ids)

    @mcp.tool()
    def validate_wiring_plan(
        board_id: str, connections: list[dict[str, Any]], wifi_enabled: bool = True
    ) -> dict[str, Any]:
        return state.kb.validate_wiring_plan(board_id, connections, wifi_enabled=wifi_enabled)

    @mcp.tool()
    def read_electrical_telemetry(bridge_port: str | None = None) -> dict[str, Any]:
        return state.mux.read_electrical_telemetry(bridge_port=bridge_port)

    @mcp.tool()
    def diagnose_circuit(
        target_port: str | None = None,
        bridge_port: str | None = None,
        compiler_log: str = "",
    ) -> dict[str, Any]:
        lines: list[str] = []
        if target_port:
            log_res = state.mux.read_serial_log(target_port, lines=200)
            lines = [str(item["data"]) for item in log_res.get("lines", [])]
        telemetry = state.mux.read_electrical_telemetry(bridge_port=bridge_port)
        return state.kb.diagnose_circuit(lines, telemetry=telemetry, compiler_log=compiler_log)

    # ---- F. IoT Backend, MQTT, Cache & Database Schema (Milestone 4) ----
    @mcp.tool()
    def configure_local_iot_stack(
        mqtt_port: int = 1883,
        ws_port: int = 9001,
        broker_mode: str = "embedded",
        enable_sqlite_cache: bool = True,
    ) -> dict[str, Any]:
        return state.iot.configure(
            mqtt_port=mqtt_port,
            ws_port=ws_port,
            broker_mode=broker_mode,
            enable_sqlite_cache=enable_sqlite_cache,
        )

    @mcp.tool()
    async def mqtt_publish(
        topic: str,
        payload: str,
        qos: int = 1,
        retain: bool = False,
    ) -> dict[str, Any]:
        return await state.iot.publish(
            topic=topic,
            payload=payload,
            qos=qos,
            retain=retain,
            broadcast=state.broadcast_event,
        )

    @mcp.tool()
    def mqtt_read_messages(topic_prefix: str = "", limit: int = 50) -> list[dict[str, Any]]:
        return state.iot.read_messages(topic_prefix=topic_prefix, limit=limit)

    @mcp.tool()
    def generate_iot_db_schema_tool(
        entities: list[dict[str, Any]],
        target_db: str = "sqlite",
    ) -> dict[str, Any]:
        return generate_iot_db_schema(entities=entities, target_db=target_db)

    @mcp.tool()
    def generate_blynk_template(
        template_name: str,
        board_id: str = "esp32-devkit-v1",
        datastreams: list[dict[str, Any]] | None = None,
        project_path: str | None = None,
    ) -> dict[str, Any]:
        res = generate_blynk_scaffold(
            template_name=template_name,
            board_id=board_id,
            datastreams=datastreams or [],
        )
        if project_path and res.get("ok"):
            proj_dir = resolve_sandboxed_path(state.config.workspace_root, project_path)
            for rel, content in res["files"].items():
                dest = resolve_sandboxed_path(proj_dir, rel)
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_text(content, encoding="utf-8")
            res["written_to_project"] = project_path
        return res

    @mcp.tool()
    def query_local_telemetry_db(sql: str, limit: int = 100) -> dict[str, Any]:
        return state.lab.query_readonly(sql=sql, limit=limit)

    @mcp.tool()
    def compute_sensor_calibration(
        sensor_name: str,
        unit: str,
        board_id: str,
        points: list[dict[str, float]],
        project_path: str | None = None,
    ) -> dict[str, Any]:
        return state.lab.compute_and_save_calibration(
            sensor_name=sensor_name,
            unit=unit,
            board_id=board_id,
            points=points,
            workspace_root=state.config.workspace_root,
            project_path=project_path,
        )

    @mcp.tool()
    def create_experiment_run(
        project_path: str,
        board_id: str,
        port: str,
        goal: str,
        target_metric: str,
        target_value: str,
        max_attempts: int = 3,
    ) -> dict[str, Any]:
        return state.lab.create_experiment_run(
            project_path=project_path,
            board_id=board_id,
            port=port,
            goal=goal,
            target_metric=target_metric,
            target_value=target_value,
            max_attempts=max_attempts,
        )

    @mcp.tool()
    def record_experiment_iteration(
        run_id: int,
        hypothesis: str,
        parameter_patch: str,
        build_ok: bool,
        flash_ok: bool,
        observed_value: str,
        serial_excerpt: str,
        passed: bool,
        notes: str = "",
    ) -> dict[str, Any]:
        return state.lab.record_experiment_iteration(
            run_id=run_id,
            hypothesis=hypothesis,
            parameter_patch=parameter_patch,
            build_ok=build_ok,
            flash_ok=flash_ok,
            observed_value=observed_value,
            serial_excerpt=serial_excerpt,
            passed=passed,
            notes=notes,
        )

    @mcp.tool()
    def install_micronlink_lib(project_path: str) -> dict[str, Any]:
        return install_micronlink_library(state.config.workspace_root, project_path)

    @mcp.tool()
    def decode_esp_crash_log(
        raw_log: str,
        project_path: str | None = None,
        env: str | None = None,
    ) -> dict[str, Any]:
        """Decode ESP32 Guru Meditation Error / Backtrace / Reset Reason and resolve ELF symbols."""
        return decode_esp_crash(
            raw_log=raw_log,
            workspace_root=state.config.workspace_root,
            project_path=project_path or state.active_project,
            env=env,
        )

    @mcp.tool()
    async def generate_wiring_cpp_sketch(
        board_id: str,
        component_ids: list[str],
        include_micronlink: bool = True,
        project_path: str | None = None,
        write_to_project: bool = False,
    ) -> dict[str, Any]:
        """Generate a compile-ready C++ src/main.cpp sketch from verified board/component pin allocations."""
        rec = state.kb.recommend_components_and_pins(board_id, component_ids)
        if not rec.get("ok"):
            return rec
        res = generate_wiring_sketch(
            board_id=board_id,
            allocations=list(rec.get("allocations", [])),
            kb=state.kb,
            include_micronlink=include_micronlink,
            workspace_root=state.config.workspace_root if write_to_project else None,
            project_path=project_path if write_to_project else None,
            write_to_project=write_to_project,
        )
        if write_to_project and res.get("written_to_project"):
            await state.broadcast_event(
                {
                    "event": "FILE_CHANGED",
                    "rel_path": res["written_to_project"],
                    "triggered_by": "wiring_codegen",
                }
            )
        return res

    @mcp.tool()
    def analyze_firmware_memory_map(
        project_path: str,
        env: str | None = None,
        flash_size_mb: int = 4,
    ) -> dict[str, Any]:
        """Analyze compiled firmware.elf section/symbol sizes and project partitions.csv."""
        return analyze_firmware_memory(
            workspace_root=state.config.workspace_root,
            project_path=project_path,
            env=env,
            flash_size_mb=flash_size_mb,
        )

    @mcp.tool()
    def validate_partition_csv(csv_text: str, flash_size_mb: int = 4) -> dict[str, Any]:
        """Validate ESP32 partitions.csv alignment, overlaps, and flash capacity."""
        return parse_and_validate_partitions(csv_text=csv_text, flash_size_mb=flash_size_mb)

    @mcp.tool()
    def compute_protocol_crc(payload: str, input_format: str = "hex") -> dict[str, Any]:
        """Compute CRC-8 Maxim, CRC-16 Modbus/CCITT, CRC-32 IEEE, XOR8, and Sum8."""
        return compute_checksums(payload=payload, input_format=input_format)

    @mcp.tool()
    async def scaffold_firmware_template(
        template_id: str,
        project_name: str,
        board_id: str = "esp32-devkit-v1",
    ) -> dict[str, Any]:
        """Create a PlatformIO firmware project from a verified built-in starter template."""
        res = apply_firmware_template(
            workspace_root=state.config.workspace_root,
            template_id=template_id,
            project_name=project_name,
            board_id=board_id,
        )
        if res.get("ok"):
            state.active_project = str(res["project_path"])
            await state.broadcast_event(
                {
                    "event": "FILE_CHANGED",
                    "rel_path": "src/main.cpp",
                    "triggered_by": "template_gallery",
                }
            )
        return res

    @mcp.tool()
    def export_diagnostics_bundle(
        project_path: str = "workspaces/esp32-selftest",
        env: str | None = None,
        board_id: str = "esp32-devkit-v1",
        port: str | None = None,
    ) -> dict[str, Any]:
        """Generate a secret-sanitized Markdown diagnostics report for troubleshooting."""
        serial_tail: list[str] = []
        if port:
            serial_tail = list(state.mux.read_serial_log(port, lines=30).get("lines", []))
        return build_diagnostics_bundle(
            engine_version="2.9.0",
            workspace_root=state.config.workspace_root,
            project_path=project_path,
            env=env,
            board_id=board_id,
            kb=state.kb,
            devices=state.mux.list_connected_devices(),
            telemetry=state.mux.read_electrical_telemetry(port),
            tables=state.lab.list_tables(),
            calibrations_count=len(state.lab.list_calibrations(limit=100)),
            rules_count=len(state.lab.list_rules()),
            macros_count=len(state.lab.list_serial_macros()),
            serial_tail=serial_tail,
        )

    return mcp


def create_app(
    config: EngineConfig,
    serial_factory: SerialFactory = default_serial_factory,
    settle_delay_s: float = 0.3,
) -> tuple[ASGIApp, EngineState]:
    kb = KnowledgeBase(config.kb_path)
    cache = LocalSqliteCache(config.db_path)
    pio = PlatformIOBridge(config.workspace_root, kb, cache)

    state_holder: list[EngineState] = []

    async def _emit_cb(payload: dict[str, Any]) -> None:
        if state_holder:
            await state_holder[0].broadcast_event(payload)

    mux = SerialMultiplexer(
        kb=kb,
        serial_factory=serial_factory,
        settle_delay_s=settle_delay_s,
        event_callback=_emit_cb,
    )
    iot = LocalIotStack(cache=cache)
    ctx = LocalContextManager(cache=cache, workspace_root=config.workspace_root)
    lab = LabStorage(cache=cache)
    placeholder_mcp = MCPServer("micronApp")
    state = EngineState(
        config=config,
        kb=kb,
        cache=cache,
        pio=pio,
        mux=mux,
        iot=iot,
        ctx=ctx,
        lab=lab,
        mcp=placeholder_mcp,
    )
    state_holder.append(state)
    state.mcp = build_mcp_server(state)
    mcp_sub_app = state.mcp.streamable_http_app(streamable_http_path="/", stateless_http=True)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        watchdog_task: asyncio.Task[None] | None = None
        shutdown_event = asyncio.Event()
        if config.parent_pid:
            watchdog_task = asyncio.create_task(
                parent_pid_watchdog(config.parent_pid, shutdown_event)
            )
        async with mcp_sub_app.router.lifespan_context(mcp_sub_app):
            yield
        if watchdog_task:
            watchdog_task.cancel()
        await state.mux.close_all()

    api = FastAPI(title="micronApp Core MCP Engine", version="2.9.0", lifespan=lifespan)

    @api.get("/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @api.get("/api/devices")
    async def api_devices() -> dict[str, Any]:
        return {"devices": state.mux.list_connected_devices()}

    @api.post("/api/detect-chip")
    async def api_detect_chip(body: dict[str, Any]) -> dict[str, Any]:
        port = str(body.get("port", "")).strip()
        await state.broadcast_event(
            {"event": "MCP_TOOL_CALLED", "tool": "detect_esp_chip", "status": "running"}
        )

        async def _probe() -> dict[str, Any]:
            return await state.pio.detect_esp_chip(port)

        res = await state.mux.run_with_auto_release(
            port=port, operation=_probe, allow_bridge_update=False, triggered_by="desktop_ui"
        )
        await state.broadcast_event(
            {
                "event": "MCP_TOOL_CALLED",
                "tool": "detect_esp_chip",
                "status": "success" if res.get("success") else "error",
            }
        )
        return res

    @api.get("/api/kb/board/{board_id}")
    async def api_kb_board(board_id: str) -> dict[str, Any]:
        board = state.kb.get_board(board_id)
        if board is None:
            return {"ok": False, "error": f"Board {board_id!r} not found"}
        return {"ok": True, "board": board}

    @api.get("/api/kb/catalog")
    async def api_kb_catalog() -> dict[str, Any]:
        return {
            "boards": state.kb.list_boards(),
            "components": state.kb.list_components(),
        }

    @api.get("/api/projects")
    async def api_projects() -> dict[str, Any]:
        return {"projects": state.pio.list_projects()}

    @api.get("/api/project/envs")
    async def api_project_envs(project_path: str = "workspaces/esp32-selftest") -> dict[str, Any]:
        import re as _re

        proj = resolve_sandboxed_path(state.config.workspace_root, project_path)
        ini_p = proj / "platformio.ini"
        envs: list[str] = []
        if ini_p.is_file():
            for m in _re.finditer(r"^\s*\[env:([^\]]+)\]", ini_p.read_text(encoding="utf-8"), _re.M):
                envs.append(m.group(1).strip())
        return {"ok": True, "project_path": project_path, "envs": envs or ["esp32-devkit-v1"]}

    @api.post("/api/projects/create")
    async def api_create_project(body: dict[str, Any]) -> dict[str, Any]:
        name = str(body.get("name", "")).strip()
        board_id = str(body.get("board_id", "esp32-devkit-v1")).strip()
        framework = str(body.get("framework", "arduino")).strip()
        rel_name = f"workspaces/{name}" if not name.startswith("workspaces/") else name
        safe_leaf = name.split("/")[-1]
        res = state.pio.create_project(safe_leaf, board_id, framework)
        # Keep newly created projects organized inside workspaces/<name>
        if res.get("ok"):
            src_dir = pathlib.Path(res["project_path"])
            ws_target = resolve_sandboxed_path(state.config.workspace_root, rel_name)
            if src_dir != ws_target and not ws_target.exists():
                ws_target.parent.mkdir(parents=True, exist_ok=True)
                src_dir.rename(ws_target)
                res["project_path"] = rel_name
        return res

    @api.get("/api/boards/search")
    async def api_search_boards(q: str = "esp32") -> dict[str, Any]:
        return await state.pio.search_boards(q)

    @api.post("/api/libraries/search")
    async def api_search_libraries(body: dict[str, Any]) -> dict[str, Any]:
        query = str(body.get("query", "")).strip()
        framework = str(body.get("framework", "arduino")).strip()
        return await state.pio.search_library(query, framework=framework)

    @api.post("/api/libraries/install")
    async def api_install_library(body: dict[str, Any]) -> dict[str, Any]:
        project_path = str(body.get("project_path", "workspaces/esp32-selftest"))
        library_name = str(body.get("library_name", "")).strip()
        version = body.get("version")
        await state.broadcast_event(
            {"event": "MCP_TOOL_CALLED", "tool": "install_library", "status": "running"}
        )
        res = await state.pio.install_library(
            project_path, library_name, version=str(version) if version else None
        )
        await state.broadcast_event(
            {
                "event": "BUILD_OUTPUT",
                "action": "compile",
                "success": res["success"],
                "raw_log": res.get("raw_log", ""),
            }
        )
        await state.broadcast_event(
            {
                "event": "MCP_TOOL_CALLED",
                "tool": "install_library",
                "status": "success" if res["success"] else "error",
            }
        )
        return res

    @api.post("/api/libraries/scaffold")
    async def api_scaffold_library(body: dict[str, Any]) -> dict[str, Any]:
        return state.pio.scaffold_custom_library(
            project_path=str(body.get("project_path", "workspaces/esp32-selftest")),
            lib_name=str(body.get("lib_name", "")),
            header_code=str(body.get("header_code", "")),
            source_code=str(body.get("source_code", "")),
        )

    @api.post("/api/task")
    async def api_pio_task(body: dict[str, Any]) -> dict[str, Any]:
        project_path = str(body.get("project_path", "workspaces/esp32-selftest"))
        env = str(body.get("env", "esp32-devkit-v1"))
        target = str(body.get("target", "clean"))
        port = body.get("port")

        async def _run() -> dict[str, Any]:
            return await state.pio.run_pio_task(project_path, env, target, port=str(port) if port else None)

        if target in {"uploadfs", "erase"} and port:
            res = await state.mux.run_with_auto_release(
                port=str(port), operation=_run, allow_bridge_update=False, triggered_by="desktop_ui"
            )
        else:
            res = await _run()
        await state.broadcast_event(
            {
                "event": "BUILD_OUTPUT",
                "action": "compile",
                "success": bool(res.get("success")),
                "raw_log": str(res.get("raw_log", "")),
            }
        )
        return res

    @api.post("/api/wiring/recommend")
    async def api_wiring_recommend(body: dict[str, Any]) -> dict[str, Any]:
        board_id = str(body.get("board_id", "esp32-devkit-v1"))
        comp_ids = [str(c) for c in body.get("component_ids", [])]
        return state.kb.recommend_components_and_pins(board_id, comp_ids)

    @api.post("/api/wiring/validate")
    async def api_wiring_validate(body: dict[str, Any]) -> dict[str, Any]:
        board_id = str(body.get("board_id", "esp32-devkit-v1"))
        connections = list(body.get("connections", []))
        wifi_enabled = bool(body.get("wifi_enabled", True))
        return state.kb.validate_wiring_plan(board_id, connections, wifi_enabled=wifi_enabled)

    @api.get("/api/agents/status")
    async def api_agents_status() -> dict[str, Any]:
        agents = {}
        for cli in ("agy", "claude", "codex"):
            path = shutil.which(cli)
            agents[cli] = {"installed": path is not None, "path": path}
        mcp_config_snippet = {
            "mcpServers": {
                "micron-app": {
                    "type": "streamable-http",
                    "url": f"http://127.0.0.1:{state.config.port}/mcp/",
                    "headers": {"Authorization": f"Bearer {state.config.token}"},
                }
            }
        }
        return {"agents": agents, "mcp_config": mcp_config_snippet}

    @api.get("/api/context")
    async def api_get_context() -> dict[str, Any]:
        return {
            "custom_rules": state.ctx.get_custom_rules(),
            "cache_stats": state.ctx.get_cache_stats(),
            "recent_chat": state.ctx.get_recent_chat(limit=10),
        }

    @api.post("/api/context/rules")
    async def api_set_context_rules(body: dict[str, Any]) -> dict[str, Any]:
        rules = str(body.get("custom_rules", ""))
        state.ctx.set_custom_rules(rules)
        return {"ok": True, "custom_rules": state.ctx.get_custom_rules()}

    @api.post("/api/cache/clear")
    async def api_clear_cache(body: dict[str, Any]) -> dict[str, Any]:
        scope = str(body.get("scope", "chat"))
        return state.ctx.clear_cache(scope=scope)

    @api.post("/api/agent/chat/stream")
    async def api_agent_chat_stream(body: dict[str, Any]) -> StreamingResponse:
        agent = str(body.get("agent", "agy")).strip().lower()
        prompt = str(body.get("prompt", "")).strip()
        active_project = str(
            body.get("project_path", state.active_project or "workspaces/esp32-selftest")
        )
        active_port = str(body.get("port", "")).strip()

        async def event_gen() -> AsyncIterator[str]:
            if agent not in {"agy", "claude", "codex"} or not prompt:
                yield f"data: {json.dumps({'error': 'Invalid agent or empty prompt', 'done': True})}\n\n"
                return
            exe = shutil.which(agent)
            if not exe:
                msg = f"CLI '{agent}' tidak ditemukan di PATH Windows."
                yield f"data: {json.dumps({'error': msg, 'done': True})}\n\n"
                return

            devices = state.mux.list_connected_devices()
            serial_tail: list[str] = []
            if active_port:
                log = state.mux.read_serial_log(active_port, lines=10)
                serial_tail = [str(item["data"]) for item in log.get("lines", [])]

            mcp_url = f"http://127.0.0.1:{state.config.port}/mcp/"
            enriched_prompt = state.ctx.build_zero_setup_prompt(
                user_prompt=prompt,
                active_project=active_project,
                devices=devices,
                serial_tail=serial_tail,
                mcp_url=mcp_url,
            )
            state.ctx.append_chat(agent, "user", prompt)
            await state.broadcast_event(
                {"event": "MCP_TOOL_CALLED", "tool": f"agent_chat:{agent}", "status": "running"}
            )

            args = ["-p", enriched_prompt] if agent in {"agy", "claude"} else ["exec", enriched_prompt]
            child_env = {
                **os.environ,
                "MICRON_MCP_URL": mcp_url,
                "MICRON_SESSION_TOKEN": state.config.token,
                "MICRON_WORKSPACE": str(state.config.workspace_root),
            }

            proc = await asyncio.create_subprocess_exec(
                exe,
                *args,
                cwd=str(state.config.workspace_root),
                env=child_env,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            )

            collected: list[str] = []
            assert proc.stdout is not None
            while True:
                raw_chunk = await proc.stdout.read(256)
                if not raw_chunk:
                    break
                piece = raw_chunk.decode("utf-8", errors="replace")
                collected.append(piece)
                yield f"data: {json.dumps({'chunk': piece})}\n\n"

            rc = await proc.wait()
            full_text = "".join(collected).strip()
            state.ctx.append_chat(agent, "assistant", full_text[:2000])
            await state.broadcast_event(
                {
                    "event": "MCP_TOOL_CALLED",
                    "tool": f"agent_chat:{agent}",
                    "status": "success" if rc == 0 else "error",
                }
            )
            yield f"data: {json.dumps({'done': True, 'exit_code': rc})}\n\n"

        return StreamingResponse(event_gen(), media_type="text/event-stream")

    @api.post("/api/agent/chat")
    async def api_agent_chat(body: dict[str, Any]) -> dict[str, Any]:
        agent = str(body.get("agent", "agy")).strip().lower()
        prompt = str(body.get("prompt", "")).strip()
        active_project = str(body.get("project_path", state.active_project or "workspaces/esp32-selftest"))
        active_port = str(body.get("port", "")).strip()
        if agent not in {"agy", "claude", "codex"}:
            return {"ok": False, "error": f"Unsupported agent: {agent!r}"}
        if not prompt:
            return {"ok": False, "error": "Prompt tidak boleh kosong."}

        exe = shutil.which(agent)
        if not exe:
            return {
                "ok": False,
                "status": "CLI_NOT_INSTALLED",
                "agent": agent,
                "error": (
                    f"CLI '{agent}' tidak ditemukan di PATH Windows. "
                    "Instal terlebih dahulu atau gunakan .mcp.json."
                ),
            }

        devices = state.mux.list_connected_devices()
        serial_tail: list[str] = []
        if active_port:
            log = state.mux.read_serial_log(active_port, lines=10)
            serial_tail = [str(item["data"]) for item in log.get("lines", [])]

        mcp_url = f"http://127.0.0.1:{state.config.port}/mcp/"
        enriched_prompt = state.ctx.build_zero_setup_prompt(
            user_prompt=prompt,
            active_project=active_project,
            devices=devices,
            serial_tail=serial_tail,
            mcp_url=mcp_url,
        )
        state.ctx.append_chat(agent, "user", prompt)

        cmd_map = {
            "agy": [exe, "-p", enriched_prompt],
            "claude": [exe, "-p", enriched_prompt],
            "codex": [exe, "exec", enriched_prompt],
        }
        child_env = {
            **os.environ,
            "MICRON_MCP_URL": mcp_url,
            "MICRON_SESSION_TOKEN": state.config.token,
            "MICRON_WORKSPACE": str(state.config.workspace_root),
        }
        await state.broadcast_event(
            {"event": "MCP_TOOL_CALLED", "tool": f"agent_chat:{agent}", "status": "running"}
        )

        def _exec_agent() -> subprocess.CompletedProcess[str]:
            return subprocess.run(
                cmd_map[agent],
                cwd=str(state.config.workspace_root),
                env=child_env,
                shell=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=120,
                check=False,
            )

        try:
            proc = await asyncio.to_thread(_exec_agent)
            ok = proc.returncode == 0
            output = (proc.stdout or proc.stderr).strip()
            state.ctx.append_chat(agent, "assistant", output[:2000])
            await state.broadcast_event(
                {
                    "event": "MCP_TOOL_CALLED",
                    "tool": f"agent_chat:{agent}",
                    "status": "success" if ok else "error",
                }
            )
            return {
                "ok": ok,
                "agent": agent,
                "exit_code": proc.returncode,
                "output": output,
            }
        except subprocess.TimeoutExpired:
            return {"ok": False, "agent": agent, "error": "Agent command timed out (120s)."}

    @api.post("/api/terminal/run")
    async def api_terminal_run(body: dict[str, Any]) -> dict[str, Any]:
        command = str(body.get("command", "")).strip()
        project_path = str(body.get("project_path", "")).strip()
        if not command:
            return {"ok": False, "exit_code": 1, "output": "Empty command"}

        tokens = shlex.split(command, posix=False)
        if not tokens:
            return {"ok": False, "exit_code": 1, "output": "Empty command"}

        allowed_bins = {"pio", "esptool", "git", "python", "node", "npm", "uv"}
        bin_name = pathlib.Path(tokens[0]).stem.lower()
        if bin_name not in allowed_bins:
            return {
                "ok": False,
                "exit_code": 1,
                "output": (
                    f"Command '{tokens[0]}' ditolak oleh sandbox terminal. "
                    f"Perintah diizinkan: {', '.join(sorted(allowed_bins))}"
                ),
            }

        cwd = (
            resolve_sandboxed_path(state.config.workspace_root, project_path)
            if project_path
            else state.config.workspace_root
        )
        # Resolve pio/python from active venv first
        venv_dir = pathlib.Path(shutil.which("pio") or "").parent
        if bin_name == "pio":
            from mcp_engine.cli_wrapper import resolve_pio_executable

            tokens[0] = resolve_pio_executable()
        elif bin_name == "python":
            import sys

            tokens[0] = sys.executable
        elif not shutil.which(tokens[0]) and venv_dir.is_dir():
            cand = venv_dir / f"{tokens[0]}.exe"
            if cand.is_file():
                tokens[0] = str(cand)

        def _exec_term() -> subprocess.CompletedProcess[str]:
            return subprocess.run(
                tokens,
                cwd=str(cwd),
                shell=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=60,
                check=False,
            )

        try:
            proc = await asyncio.to_thread(_exec_term)
            return {
                "ok": proc.returncode == 0,
                "exit_code": proc.returncode,
                "output": f"{proc.stdout}\n{proc.stderr}".strip(),
            }
        except Exception as exc:
            return {"ok": False, "exit_code": 1, "output": str(exc)}

    @api.get("/api/files")
    async def api_files(project_path: str = "workspaces/esp32-selftest") -> dict[str, Any]:
        proj = resolve_sandboxed_path(state.config.workspace_root, project_path)
        if not proj.is_dir():
            return {"ok": False, "files": [], "error": "Project folder not found"}
        files = [
            str(p.relative_to(proj)).replace("\\", "/")
            for p in sorted(proj.rglob("*"))
            if p.is_file() and ".pio" not in p.parts
        ]
        return {"ok": True, "project_path": project_path, "files": files}

    @api.get("/api/file")
    async def api_read_file(
        project_path: str = "workspaces/esp32-selftest", rel_path: str = "src/main.cpp"
    ) -> dict[str, Any]:
        try:
            proj = resolve_sandboxed_path(state.config.workspace_root, project_path)
            target = resolve_sandboxed_path(proj, rel_path)
            if not target.is_file():
                return {"ok": False, "error": f"File not found: {rel_path}"}
            return {"ok": True, "rel_path": rel_path, "content": target.read_text(encoding="utf-8")}
        except PermissionError as exc:
            return {"ok": False, "error": str(exc)}

    @api.post("/api/file")
    async def api_write_file(body: dict[str, Any]) -> dict[str, Any]:
        project_path = str(body.get("project_path", "workspaces/esp32-selftest"))
        rel_path = str(body.get("rel_path", "src/main.cpp"))
        content = str(body.get("content", ""))
        try:
            proj = resolve_sandboxed_path(state.config.workspace_root, project_path)
            target = resolve_sandboxed_path(proj, rel_path)
        except PermissionError as exc:
            return {"ok": False, "error": str(exc)}
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        await state.broadcast_event(
            {"event": "FILE_CHANGED", "rel_path": rel_path, "triggered_by": "desktop_ui"}
        )
        return {"ok": True, "rel_path": rel_path, "bytes": len(content.encode("utf-8"))}

    @api.post("/api/compile")
    async def api_compile(body: dict[str, Any]) -> dict[str, Any]:
        project_path = str(body.get("project_path", "workspaces/esp32-selftest"))
        env = str(body.get("env", "esp32-devkit-v1"))
        await state.broadcast_event(
            {"event": "MCP_TOOL_CALLED", "tool": "compile_firmware", "status": "running"}
        )
        res = await state.pio.compile_firmware(project_path, env)
        await state.broadcast_event(
            {
                "event": "BUILD_OUTPUT",
                "action": "compile",
                "success": res["success"],
                "raw_log": res["raw_log"],
                "flash_usage_pct": res.get("flash_usage_pct"),
                "ram_usage_pct": res.get("ram_usage_pct"),
            }
        )
        await state.broadcast_event(
            {
                "event": "MCP_TOOL_CALLED",
                "tool": "compile_firmware",
                "status": "success" if res["success"] else "error",
            }
        )
        return res

    @api.post("/api/flash/ota")
    async def api_flash_ota(body: dict[str, Any]) -> dict[str, Any]:
        project_path = str(body.get("project_path", "workspaces/esp32-selftest"))
        env = str(body.get("env", "esp32-devkit-v1"))
        host = str(body.get("host", "")).strip()
        ota_port = int(body.get("ota_port", 3232))
        auth_password = str(body.get("auth_password", ""))
        await state.broadcast_event(
            {"event": "MCP_TOOL_CALLED", "tool": "flash_ota", "status": "running"}
        )
        res = await state.pio.upload_ota(
            project_path, env, host, ota_port=ota_port, auth_password=auth_password
        )
        await state.broadcast_event(
            {
                "event": "BUILD_OUTPUT",
                "action": "flash",
                "success": res["success"],
                "raw_log": res.get("raw_log", ""),
            }
        )
        await state.broadcast_event(
            {
                "event": "MCP_TOOL_CALLED",
                "tool": "flash_ota",
                "status": "success" if res["success"] else "error",
            }
        )
        return res

    @api.get("/api/partitions/presets")
    async def api_partition_presets() -> dict[str, Any]:
        return {"presets": PARTITION_PRESETS}

    @api.post("/api/partitions/apply")
    async def api_partition_apply(body: dict[str, Any]) -> dict[str, Any]:
        project_path = str(body.get("project_path", "workspaces/esp32-selftest"))
        preset_id = str(body.get("preset_id", "default_4mb"))
        res = state.pio.apply_partition_preset(project_path, preset_id)
        await state.broadcast_event(
            {"event": "FILE_CHANGED", "rel_path": "partitions.csv", "triggered_by": "desktop_ui"}
        )
        return res

    @api.post("/api/flash")
    async def api_flash(body: dict[str, Any]) -> dict[str, Any]:
        project_path = str(body.get("project_path", "workspaces/esp32-selftest"))
        env = str(body.get("env", "esp32-devkit-v1"))
        port = str(body.get("port", "COM3"))
        await state.broadcast_event(
            {"event": "MCP_TOOL_CALLED", "tool": "flash_firmware", "status": "running"}
        )

        async def _upload() -> dict[str, Any]:
            return await state.pio.upload_firmware(project_path, env, port)

        res = await state.mux.run_with_auto_release(
            port=port, operation=_upload, allow_bridge_update=False, triggered_by="desktop_ui"
        )
        await state.broadcast_event(
            {
                "event": "BUILD_OUTPUT",
                "action": "flash",
                "success": res["success"],
                "raw_log": res.get("raw_log", ""),
            }
        )
        await state.broadcast_event(
            {
                "event": "MCP_TOOL_CALLED",
                "tool": "flash_firmware",
                "status": "success" if res["success"] else "error",
            }
        )
        return res

    # ---------------- v1.2.0 IoT Stack, Telemetry, Calibration & Experiment Lab APIs ----------------
    @api.post("/api/iot/mqtt/configure")
    async def api_mqtt_configure(body: dict[str, Any]) -> dict[str, Any]:
        return state.iot.configure(
            mqtt_port=int(body.get("mqtt_port", 1883)),
            ws_port=int(body.get("ws_port", 9001)),
            broker_mode=str(body.get("broker_mode", "embedded")),
            enable_sqlite_cache=bool(body.get("enable_sqlite_cache", True)),
        )

    @api.post("/api/iot/mqtt/publish")
    async def api_mqtt_publish(body: dict[str, Any]) -> dict[str, Any]:
        topic = str(body.get("topic", "")).strip()
        if not topic:
            return {"ok": False, "error": "Topic is required."}
        return await state.iot.publish(
            topic=topic,
            payload=body.get("payload", ""),
            qos=int(body.get("qos", 1)),
            retain=bool(body.get("retain", False)),
            broadcast=state.broadcast_event,
        )

    @api.get("/api/iot/mqtt/messages")
    async def api_mqtt_messages(topic_prefix: str = "", limit: int = 50) -> dict[str, Any]:
        return {"ok": True, "messages": state.iot.read_messages(topic_prefix=topic_prefix, limit=limit)}

    @api.post("/api/iot/blynk/generate")
    async def api_blynk_generate(body: dict[str, Any]) -> dict[str, Any]:
        try:
            res = generate_blynk_scaffold(
                template_name=str(body.get("template_name", "MicronAppNode")),
                board_id=str(body.get("board_id", "esp32-devkit-v1")),
                datastreams=list(body.get("datastreams", [])),
                include_wifi_reconnect=bool(body.get("include_wifi_reconnect", True)),
            )
            project_path = str(body.get("project_path", "")).strip()
            if body.get("write_to_project") and project_path:
                proj_dir = resolve_sandboxed_path(state.config.workspace_root, project_path)
                for rel, content in res["files"].items():
                    dest = resolve_sandboxed_path(proj_dir, rel)
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    dest.write_text(content, encoding="utf-8")
                    await state.broadcast_event(
                        {"event": "FILE_CHANGED", "rel_path": rel, "triggered_by": "blynk_generator"}
                    )
                res["written_to_project"] = project_path
            return res
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}

    @api.post("/api/iot/db/schema")
    async def api_db_schema(body: dict[str, Any]) -> dict[str, Any]:
        try:
            return generate_iot_db_schema(
                entities=list(body.get("entities", [])),
                target_db=str(body.get("target_db", "sqlite")),
            )
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}

    @api.get("/api/iot/db/tables")
    async def api_db_tables() -> dict[str, Any]:
        return {"ok": True, "tables": state.lab.list_tables()}

    @api.post("/api/iot/db/query")
    async def api_db_query(body: dict[str, Any]) -> dict[str, Any]:
        return state.lab.query_readonly(
            sql=str(body.get("sql", "")),
            limit=int(body.get("limit", 100)),
        )

    @api.post("/api/iot/db/ingest")
    async def api_db_ingest(body: dict[str, Any]) -> dict[str, Any]:
        return state.lab.ingest_telemetry(
            device_id=str(body.get("device_id", "esp32-node")),
            board_type=str(body.get("board_type", "esp32-devkit-v1")),
            metric_name=str(body.get("metric_name", "value")),
            metric_value=float(body.get("metric_value", 0.0)),
            unit=str(body.get("unit", "")),
        )

    @api.get("/api/iot/db/export")
    async def api_db_export(table: str = "telemetry_logs", limit: int = 500) -> dict[str, Any]:
        return state.lab.export_table_csv(table_name=table, limit=limit)

    @api.get("/api/telemetry/current")
    async def api_telemetry_current(port: str | None = None) -> dict[str, Any]:
        return state.mux.read_electrical_telemetry(port)

    @api.post("/api/telemetry/diagnose")
    async def api_telemetry_diagnose(body: dict[str, Any]) -> dict[str, Any]:
        port = str(body.get("port", "")).strip() or None
        telemetry = state.mux.read_electrical_telemetry(port)
        serial_lines: list[str] = []
        if port:
            log_res = state.mux.read_serial_log(port, lines=60)
            serial_lines = list(log_res.get("lines", []))
        return state.kb.diagnose_circuit(
            serial_lines=serial_lines,
            telemetry=telemetry,
            compiler_log=str(body.get("compiler_log", "")),
        )

    @api.get("/api/calibration/list")
    async def api_calibration_list(limit: int = 20) -> dict[str, Any]:
        return {"ok": True, "profiles": state.lab.list_calibrations(limit=limit)}

    @api.post("/api/calibration/compute")
    async def api_calibration_compute(body: dict[str, Any]) -> dict[str, Any]:
        try:
            project_path = str(body.get("project_path", "")).strip() or None
            write_hdr = bool(body.get("write_to_project", False))
            res = state.lab.compute_and_save_calibration(
                sensor_name=str(body.get("sensor_name", "adc_sensor")),
                unit=str(body.get("unit", "V")),
                board_id=str(body.get("board_id", "esp32-devkit-v1")),
                points=list(body.get("points", [])),
                workspace_root=state.config.workspace_root if write_hdr else None,
                project_path=project_path if write_hdr else None,
            )
            if write_hdr and res.get("written_to_project"):
                await state.broadcast_event(
                    {
                        "event": "FILE_CHANGED",
                        "rel_path": res["written_to_project"],
                        "triggered_by": "calibration_lab",
                    }
                )
            return res
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}

    @api.get("/api/experiments/list")
    async def api_experiments_list(limit: int = 15) -> dict[str, Any]:
        return {"ok": True, "runs": state.lab.list_experiments(limit=limit)}

    @api.post("/api/experiments/create")
    async def api_experiments_create(body: dict[str, Any]) -> dict[str, Any]:
        return state.lab.create_experiment_run(
            project_path=str(body.get("project_path", "workspaces/esp32-selftest")),
            board_id=str(body.get("board_id", "esp32-devkit-v1")),
            port=str(body.get("port", "COM3")),
            goal=str(body.get("goal", "")).strip() or "Firmware tuning run",
            target_metric=str(body.get("target_metric", "accuracy")),
            target_value=str(body.get("target_value", "")),
            max_attempts=int(body.get("max_attempts", 3)),
        )

    @api.post("/api/experiments/iterate")
    async def api_experiments_iterate(body: dict[str, Any]) -> dict[str, Any]:
        return state.lab.record_experiment_iteration(
            run_id=int(body.get("run_id", 0)),
            hypothesis=str(body.get("hypothesis", "")),
            parameter_patch=str(body.get("parameter_patch", "")),
            build_ok=bool(body.get("build_ok", False)),
            flash_ok=bool(body.get("flash_ok", False)),
            observed_value=str(body.get("observed_value", "")),
            serial_excerpt=str(body.get("serial_excerpt", "")),
            passed=bool(body.get("passed", False)),
            notes=str(body.get("notes", "")),
        )

    @api.post("/api/libs/install-micronlink")
    async def api_install_micronlink(body: dict[str, Any]) -> dict[str, Any]:
        project_path = str(body.get("project_path", "workspaces/esp32-selftest")).strip()
        res = install_micronlink_library(state.config.workspace_root, project_path)
        if res.get("ok"):
            await state.broadcast_event(
                {
                    "event": "FILE_CHANGED",
                    "rel_path": "lib/MicronLink/src/MicronLink.h",
                    "triggered_by": "micronlink_installer",
                }
            )
        return res

    @api.get("/api/enterprise/rules")
    async def api_enterprise_rules_list() -> dict[str, Any]:
        return {"ok": True, "rules": state.lab.list_rules()}

    @api.post("/api/enterprise/rules")
    async def api_enterprise_rules_create(body: dict[str, Any]) -> dict[str, Any]:
        try:
            return state.lab.create_rule(
                name=str(body.get("name", "Rule")),
                metric=str(body.get("metric", "V0")),
                operator=str(body.get("operator", ">")),
                threshold=float(body.get("threshold", 0.0)),
                action_type=str(body.get("action_type", "mqtt_publish")),
                action_target=str(body.get("action_target", "iot/micronlink/alert")),
                action_payload=str(body.get("action_payload", "TRIGGERED")),
            )
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}

    @api.post("/api/enterprise/rules/delete")
    async def api_enterprise_rules_delete(body: dict[str, Any]) -> dict[str, Any]:
        return state.lab.delete_rule(int(body.get("id", 0)))

    @api.post("/api/enterprise/rules/evaluate")
    async def api_enterprise_rules_evaluate(body: dict[str, Any]) -> dict[str, Any]:
        metric = str(body.get("metric", "")).strip()
        value = float(body.get("value", 0.0))
        triggered = state.lab.evaluate_rules(metric=metric, value=value)
        for rule in triggered:
            if rule["action_type"] == "mqtt_publish":
                await state.iot.publish(
                    topic=rule["action_target"],
                    payload=rule["action_payload"],
                    broadcast=state.broadcast_event,
                )
            elif rule["action_type"] == "serial_cmd" and rule["action_target"]:
                await state.mux.send_serial_command(rule["action_target"], rule["action_payload"], True)
        return {"ok": True, "metric": metric, "value": value, "triggered": triggered}

    @api.get("/api/enterprise/dashboards")
    async def api_enterprise_dashboards_list() -> dict[str, Any]:
        return {"ok": True, "dashboards": state.lab.list_dashboards()}

    @api.get("/api/enterprise/dashboard")
    async def api_enterprise_dashboard_load(name: str = "default") -> dict[str, Any]:
        return state.lab.load_dashboard(name=name)

    @api.post("/api/enterprise/dashboard")
    async def api_enterprise_dashboard_save(body: dict[str, Any]) -> dict[str, Any]:
        return state.lab.save_dashboard(
            name=str(body.get("name", "default")),
            widgets=list(body.get("widgets", [])),
        )

    @api.post("/api/enterprise/dashboard/delete")
    async def api_enterprise_dashboard_delete(body: dict[str, Any]) -> dict[str, Any]:
        return state.lab.delete_dashboard(name=str(body.get("name", "")).strip())

    @api.post("/api/debug/decode-crash")
    async def api_decode_crash(body: dict[str, Any]) -> dict[str, Any]:
        raw_log = str(body.get("raw_log", ""))
        project_path = str(body.get("project_path", "")).strip() or None
        env = str(body.get("env", "")).strip() or None
        return decode_esp_crash(
            raw_log=raw_log,
            workspace_root=state.config.workspace_root,
            project_path=project_path,
            env=env,
        )

    @api.post("/api/codegen/wiring-sketch")
    async def api_codegen_wiring_sketch(body: dict[str, Any]) -> dict[str, Any]:
        board_id = str(body.get("board_id", "esp32-devkit-v1")).strip()
        allocations = body.get("allocations")
        if not isinstance(allocations, list):
            comp_ids = [str(c) for c in body.get("component_ids", [])]
            rec = state.kb.recommend_components_and_pins(board_id, comp_ids)
            if not rec.get("ok"):
                return rec
            allocations = list(rec.get("allocations", []))
        include_ml = bool(body.get("include_micronlink", True))
        write_flag = bool(body.get("write_to_project", False))
        project_path = str(body.get("project_path", "")).strip() or None
        try:
            res = generate_wiring_sketch(
                board_id=board_id,
                allocations=allocations,
                kb=state.kb,
                include_micronlink=include_ml,
                workspace_root=state.config.workspace_root if write_flag else None,
                project_path=project_path if write_flag else None,
                write_to_project=write_flag,
            )
            if write_flag and res.get("written_to_project"):
                await state.broadcast_event(
                    {
                        "event": "FILE_CHANGED",
                        "rel_path": res["written_to_project"],
                        "triggered_by": "wiring_codegen",
                    }
                )
            return res
        except (ValueError, PermissionError) as exc:
            return {"ok": False, "error": str(exc)}

    @api.get("/api/debug/memory-map")
    async def api_debug_memory_map(
        project_path: str = "workspaces/esp32-selftest",
        env: str | None = None,
        flash_size_mb: int = 4,
    ) -> dict[str, Any]:
        return analyze_firmware_memory(
            workspace_root=state.config.workspace_root,
            project_path=project_path,
            env=env,
            flash_size_mb=flash_size_mb,
        )

    @api.get("/api/partitions/csv-presets")
    async def api_partition_csv_presets() -> dict[str, Any]:
        return {"ok": True, "presets": PARTITION_PRESET_CSVS}

    @api.post("/api/partitions/parse")
    async def api_partitions_parse(body: dict[str, Any]) -> dict[str, Any]:
        csv_text = str(body.get("csv_text", ""))
        flash_mb = int(body.get("flash_size_mb", 4))
        return parse_and_validate_partitions(csv_text=csv_text, flash_size_mb=flash_mb)

    @api.post("/api/partitions/save")
    async def api_partitions_save(body: dict[str, Any]) -> dict[str, Any]:
        project_path = str(body.get("project_path", "workspaces/esp32-selftest")).strip()
        csv_text = str(body.get("csv_text", ""))
        flash_mb = int(body.get("flash_size_mb", 4))
        try:
            res = save_partition_table(
                workspace_root=state.config.workspace_root,
                project_path=project_path,
                csv_text=csv_text,
                flash_size_mb=flash_mb,
            )
            if res.get("ok"):
                await state.broadcast_event(
                    {
                        "event": "FILE_CHANGED",
                        "rel_path": "partitions.csv",
                        "triggered_by": "partition_editor",
                    }
                )
            return res
        except (ValueError, PermissionError) as exc:
            return {"ok": False, "error": str(exc)}

    @api.post("/api/tools/crc")
    async def api_tools_crc(body: dict[str, Any]) -> dict[str, Any]:
        return compute_checksums(
            payload=str(body.get("payload", "")),
            input_format=str(body.get("input_format", "hex")),
        )

    @api.post("/api/tools/modbus-frame")
    async def api_tools_modbus_frame(body: dict[str, Any]) -> dict[str, Any]:
        return build_modbus_rtu_frame(
            slave_id=int(body.get("slave_id", 1)),
            function_code=int(body.get("function_code", 3)),
            start_address=int(body.get("start_address", 0)),
            quantity_or_value=int(body.get("quantity_or_value", 2)),
        )

    @api.post("/api/tools/modbus-verify")
    async def api_tools_modbus_verify(body: dict[str, Any]) -> dict[str, Any]:
        return verify_modbus_rtu_frame(hex_frame=str(body.get("hex_frame", "")))

    @api.get("/api/serial/macros")
    async def api_serial_macros_list() -> dict[str, Any]:
        return {"ok": True, "macros": state.lab.list_serial_macros()}

    @api.post("/api/serial/macros")
    async def api_serial_macros_create(body: dict[str, Any]) -> dict[str, Any]:
        try:
            return state.lab.create_serial_macro(
                name=str(body.get("name", "")),
                payload=str(body.get("payload", "")),
                category=str(body.get("category", "custom")),
                append_newline=bool(body.get("append_newline", True)),
            )
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}

    @api.post("/api/serial/macros/delete")
    async def api_serial_macros_delete(body: dict[str, Any]) -> dict[str, Any]:
        return state.lab.delete_serial_macro(int(body.get("id", 0)))

    @api.get("/api/templates")
    async def api_templates_list() -> dict[str, Any]:
        return {"ok": True, "templates": list_firmware_templates()}

    @api.post("/api/templates/apply")
    async def api_templates_apply(body: dict[str, Any]) -> dict[str, Any]:
        res = apply_firmware_template(
            workspace_root=state.config.workspace_root,
            template_id=str(body.get("template_id", "")).strip(),
            project_name=str(body.get("project_name", "")).strip(),
            board_id=str(body.get("board_id", "esp32-devkit-v1")).strip(),
        )
        if res.get("ok"):
            state.active_project = str(res["project_path"])
            await state.broadcast_event(
                {
                    "event": "FILE_CHANGED",
                    "rel_path": "src/main.cpp",
                    "triggered_by": "template_gallery",
                }
            )
        return res

    @api.post("/api/diagnostics/bundle")
    async def api_diagnostics_bundle(body: dict[str, Any]) -> dict[str, Any]:
        proj = str(body.get("project_path", state.active_project or "workspaces/esp32-selftest")).strip()
        env = str(body.get("env", "")).strip() or None
        board_id = str(body.get("board_id", "esp32-devkit-v1")).strip()
        port = str(body.get("port", "")).strip() or None
        extra_tail = body.get("serial_tail")
        serial_tail: list[str] = (
            [str(x) for x in extra_tail]
            if isinstance(extra_tail, list)
            else (list(state.mux.read_serial_log(port, lines=30).get("lines", [])) if port else [])
        )
        return build_diagnostics_bundle(
            engine_version="2.9.0",
            workspace_root=state.config.workspace_root,
            project_path=proj,
            env=env,
            board_id=board_id,
            kb=state.kb,
            devices=state.mux.list_connected_devices(),
            telemetry=state.mux.read_electrical_telemetry(port),
            tables=state.lab.list_tables(),
            calibrations_count=len(state.lab.list_calibrations(limit=100)),
            rules_count=len(state.lab.list_rules()),
            macros_count=len(state.lab.list_serial_macros()),
            serial_tail=serial_tail,
        )

    @api.websocket("/ws/events")
    async def ws_events(websocket: WebSocket) -> None:
        await websocket.accept()
        state.ws_clients.add(websocket)
        try:
            while True:
                msg = await websocket.receive_json()
                action = msg.get("action")
                if action == "SERIAL_OPEN":
                    res = await state.mux.open_port(
                        str(msg["port"]), int(msg.get("baudrate", 115200))
                    )
                    await websocket.send_json({"event": "ACTION_RESULT", "action": action, "data": res})
                elif action == "SERIAL_CLOSE":
                    res = await state.mux.close_port(str(msg["port"]))
                    await websocket.send_json({"event": "ACTION_RESULT", "action": action, "data": res})
                elif action == "SERIAL_SEND":
                    res = await state.mux.send_serial_command(
                        str(msg["port"]),
                        str(msg.get("payload", "")),
                        bool(msg.get("append_newline", True)),
                    )
                    await websocket.send_json({"event": "ACTION_RESULT", "action": action, "data": res})
                elif action == "BOARD_RESET":
                    res = await state.mux.reset_board(
                        str(msg["port"]), str(msg.get("mode", "normal"))
                    )
                    await websocket.send_json({"event": "ACTION_RESULT", "action": action, "data": res})
        except WebSocketDisconnect:
            state.ws_clients.discard(websocket)

    api.mount("/mcp", mcp_sub_app)
    secured_app: ASGIApp = RawLocalSecurityMiddleware(api, expected_token=config.token)
    return secured_app, state


def main() -> None:
    parser = argparse.ArgumentParser(description="Run micronApp Core MCP Engine")
    parser.add_argument("--workspace", default=".", help="Workspace root directory")
    parser.add_argument("--port", type=int, default=0, help="Port (0 = auto 8765-8799)")
    parser.add_argument("--parent-pid", type=int, default=None, help="Parent Tauri PID for watchdog")
    args = parser.parse_args()

    port = args.port if args.port > 0 else find_available_port()
    cfg = EngineConfig(
        workspace_root=pathlib.Path(args.workspace).resolve(),
        port=port,
        parent_pid=args.parent_pid,
    )
    cfg.write_lockfile()
    app, _state = create_app(cfg)
    try:
        uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
    finally:
        cfg.remove_lockfile()


if __name__ == "__main__":
    main()
