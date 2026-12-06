"""Comprehensive Layer 1 QA tests for full IDE features (Context, Partitions, OTA, Terminal, ESP32-C3)."""

from __future__ import annotations

import pathlib

import httpx
import pytest

from mcp_engine.cli_wrapper import LocalSqliteCache, PlatformIOBridge
from mcp_engine.config import EngineConfig, generate_session_token
from mcp_engine.context_manager import LocalContextManager
from mcp_engine.kb import KnowledgeBase
from mcp_engine.server import create_app

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
KB_ROOT = REPO_ROOT / "knowledge-base"


def test_esp32_c3_supermini_kb_and_guardrails() -> None:
    kb = KnowledgeBase(KB_ROOT)
    c3 = kb.get_board("esp32-c3-supermini")
    assert c3 is not None
    assert c3["mcu"] == "ESP32-C3FN4"

    # 5V signal to 3.3V ESP32-C3 + ADC2 (GPIO5) with WiFi active must be flagged
    res = kb.validate_wiring_plan(
        board_id="esp32-c3-supermini",
        wifi_enabled=True,
        connections=[
            {"pin": "GPIO3", "direction": "input", "signal_voltage_v": 5.0},
            {"pin": "GPIO5", "direction": "input", "function": "ADC", "signal_voltage_v": 3.3},
            {"pin": "GPIO8", "direction": "output", "signal_voltage_v": 3.3},
        ],
    )
    assert res["valid"] is False
    joined_h = "\n".join(res["hazards"])
    assert "ELECTRICAL_HAZARD" in joined_h
    assert "ADC2_WIFI_CONFLICT" in joined_h
    assert any("STRAPPING_PIN" in w for w in res["warnings"])


def test_local_context_manager_and_cache(tmp_path: pathlib.Path) -> None:
    cache = LocalSqliteCache(tmp_path / "ctx.sqlite3")
    ctx = LocalContextManager(cache=cache, workspace_root=tmp_path)

    assert "Zero-Guessing" in ctx.get_custom_rules()
    ctx.set_custom_rules("- Always use 115200 baud.\n- Never touch GPIO8 strapping.")
    assert "115200" in ctx.get_custom_rules()

    ctx.append_chat("agy", "user", "Check COM3")
    ctx.append_chat("agy", "assistant", "COM3 is esp32-devkit-v1")
    stats = ctx.get_cache_stats()
    assert stats["chat_history_entries"] == 2

    prompt = ctx.build_zero_setup_prompt(
        user_prompt="Blink LED",
        active_project="workspaces/demo",
        devices=[{"port": "COM3", "detected_board": "esp32-devkit-v1", "vid": "0x10C4", "pid": "0xEA60"}],
        serial_tail=["[READY]"],
        mcp_url="http://127.0.0.1:8765/mcp/",
    )
    assert "COM3: esp32-devkit-v1" in prompt
    assert "Always use 115200 baud" in prompt
    assert "Blink LED" in prompt

    cleared = ctx.clear_cache("chat")
    assert cleared["ok"] is True
    assert cleared["stats"]["chat_history_entries"] == 0


def test_partition_preset_and_ota_validation(tmp_path: pathlib.Path) -> None:
    kb = KnowledgeBase(KB_ROOT)
    cache = LocalSqliteCache(tmp_path / "pio.sqlite3")
    pio = PlatformIOBridge(tmp_path, kb, cache)

    proj = pio.create_project("ota-demo", "esp32-devkit-v1")
    assert proj["ok"] is True

    part = pio.apply_partition_preset("ota-demo", "huge_app_4mb")
    assert part["ok"] is True
    assert (tmp_path / "ota-demo" / "partitions.csv").is_file()
    ini = (tmp_path / "ota-demo" / "platformio.ini").read_text(encoding="utf-8")
    assert "board_build.partitions = partitions.csv" in ini


@pytest.mark.asyncio
async def test_cors_204_preflight_and_terminal_sandbox(tmp_path: pathlib.Path) -> None:
    tok = generate_session_token()
    cfg = EngineConfig(
        workspace_root=tmp_path,
        kb_path=KB_ROOT,
        db_path=tmp_path / "api.sqlite3",
        lockfile_path=tmp_path / "engine.lock.json",
        token=tok,
    )
    app, _state = create_app(cfg, settle_delay_s=0.01)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        # 1. CORS OPTIONS preflight for allowed local UI origin must return 204 with empty body
        r_opt = await client.options("/api/devices", headers={"Origin": "http://localhost:1420"})
        assert r_opt.status_code == 204
        assert r_opt.content == b""
        assert r_opt.headers.get("access-control-allow-origin") == "http://localhost:1420"

        # 2. Terminal sandbox rejects disallowed command
        r_bad = await client.post(
            "/api/terminal/run",
            json={"command": "powershell -Command Get-Process"},
            headers={"Authorization": f"Bearer {tok}"},
        )
        assert r_bad.status_code == 200
        assert r_bad.json()["ok"] is False
        assert "ditolak" in r_bad.json()["output"]


@pytest.mark.asyncio
async def test_sigrok_adapter_zero_fake_and_new_boards() -> None:
    from mcp_engine.signal_capture import SigrokCliAdapter

    adapter = SigrokCliAdapter(cli_name="nonexistent-sigrok-binary-xyz")
    avail = await adapter.check_available()
    assert avail["status"] == "TOOL_NOT_INSTALLED"
    assert avail["available"] is False

    cap = await adapter.capture_samples()
    assert cap["status"] == "TOOL_NOT_INSTALLED"
    assert cap["samples"] == []

    kb = KnowledgeBase(KB_ROOT)
    assert kb.get_board("arduino-mega-2560") is not None
    assert kb.get_board("esp32-c6-devkitc-1") is not None



@pytest.mark.asyncio
async def test_v120_blynk_db_calibration_and_experiment_circuit_breaker(
    tmp_path: pathlib.Path,
) -> None:
    from mcp_engine.cli_wrapper import LocalSqliteCache
    from mcp_engine.lab_engine import LabStorage, generate_blynk_scaffold

    # 1. Blynk secret-safe generator
    blynk = generate_blynk_scaffold(
        template_name="GreenhouseNode",
        board_id="esp32-devkit-v1",
        datastreams=[{"pin": "V0", "name": "temp_c", "type": "double", "unit": "C"}],
    )
    assert blynk["ok"] is True
    assert "YOUR_BLYNK_AUTH_TOKEN" in blynk["files"]["include/blynk_config.h"]
    assert "BLYNK_WRITE(V0)" in blynk["files"]["include/blynk_module.hpp"]
    with pytest.raises(ValueError, match="Virtual Pin"):
        generate_blynk_scaffold("Bad", "esp32-devkit-v1", [{"pin": "V999", "name": "x"}])

    # 2. Local SQLite Telemetry Explorer (read-only guardrails)
    cache = LocalSqliteCache(tmp_path / "lab.sqlite")
    lab = LabStorage(cache)
    lab.ingest_telemetry("esp32-com3", "esp32-devkit-v1", "bus_voltage", 4.98, "V")
    tables = {t["table"]: t["rows"] for t in lab.list_tables()}
    assert tables["telemetry_logs"] == 1
    q_ok = lab.query_readonly("SELECT device_id, metric_value FROM telemetry_logs")
    assert q_ok["ok"] is True and q_ok["row_count"] == 1
    q_bad = lab.query_readonly("DROP TABLE telemetry_logs")
    assert q_bad["ok"] is False
    csv_res = lab.export_table_csv("telemetry_logs")
    assert csv_res["ok"] is True and "esp32-com3" in csv_res["csv"]

    # 3. Sensor Calibration Lab + C++ Header export
    proj_dir = tmp_path / "demo_proj"
    proj_dir.mkdir()
    cal = lab.compute_and_save_calibration(
        sensor_name="adc_volt",
        unit="V",
        board_id="esp32-devkit-v1",
        points=[{"raw": 0.0, "ref": 0.0}, {"raw": 2000.0, "ref": 1.65}, {"raw": 4000.0, "ref": 3.3}],
        workspace_root=tmp_path,
        project_path="demo_proj",
    )
    assert cal["ok"] is True
    assert cal["r_squared"] == 1.0
    assert (proj_dir / "include" / "calibration_adc_volt.h").is_file()

    # 4. AI Trial & Error Lab Circuit Breaker (max 3 attempts)
    run = lab.create_experiment_run(
        project_path="demo_proj",
        board_id="esp32-devkit-v1",
        port="COM3",
        goal="Tune ADC filter",
        target_metric="noise_mv",
        target_value="<= 5mV",
        max_attempts=3,
    )
    rid = int(run["run_id"])
    for idx in range(1, 4):
        it = lab.record_experiment_iteration(
            run_id=rid,
            hypothesis=f"Try filter {idx}",
            parameter_patch=f"N={idx * 4}",
            build_ok=True,
            flash_ok=True,
            observed_value="12mV",
            serial_excerpt="noise=12mV",
            passed=False,
        )
        assert it["ok"] is True
        if idx == 3:
            assert it["status"] == "CIRCUIT_BREAKER_TRIPPED"
            assert it["circuit_breaker_tripped"] is True

    # 4th attempt must be blocked by Circuit Breaker
    blocked = lab.record_experiment_iteration(
        run_id=rid,
        hypothesis="4th attempt",
        parameter_patch="N=64",
        build_ok=True,
        flash_ok=True,
        observed_value="4mV",
        serial_excerpt="noise=4mV",
        passed=True,
    )
    assert blocked["ok"] is False
    assert blocked["status"] == "CIRCUIT_BREAKER_TRIPPED"



@pytest.mark.asyncio
async def test_v200_micronlink_lib_installer_rules_and_dashboard(tmp_path: pathlib.Path) -> None:
    from mcp_engine.cli_wrapper import LocalSqliteCache
    from mcp_engine.lab_engine import LabStorage, install_micronlink_library

    # 1. Verify MicronLink C++ library installer against real repo library
    repo_root = pathlib.Path(__file__).resolve().parents[1]
    ws_mock = tmp_path / "ws"
    (ws_mock / "firmware" / "libs").mkdir(parents=True)
    import shutil

    shutil.copytree(
        repo_root / "firmware" / "libs" / "MicronLink",
        ws_mock / "firmware" / "libs" / "MicronLink",
    )
    proj_dir = ws_mock / "workspaces" / "demo"
    proj_dir.mkdir(parents=True)

    inst = install_micronlink_library(ws_mock, "workspaces/demo")
    assert inst["ok"] is True
    assert "lib/MicronLink/src/MicronLink.h" in inst["files"]
    assert "lib/MicronLink/library.json" in inst["files"]

    # 2. Automation Rule Engine & Dashboard Persistence
    cache = LocalSqliteCache(tmp_path / "v200.sqlite")
    lab = LabStorage(cache)
    rule = lab.create_rule(
        name="Overheat Guard",
        metric="V2",
        operator=">",
        threshold=40.0,
        action_type="mqtt_publish",
        action_target="iot/micronlink/node/V0",
        action_payload="1",
    )
    assert rule["ok"] is True
    assert lab.evaluate_rules("V2", 30.0) == []
    fired = lab.evaluate_rules("V2", 42.5)
    assert len(fired) == 1
    assert lab.list_rules()[0]["triggered_count"] == 1

    with pytest.raises(ValueError, match="operator"):
        lab.create_rule("Bad", "V2", "!=", 1.0, "alert", "a", "b")

    saved = lab.save_dashboard("default", [{"id": "w1", "kind": "switch", "vpin": "V0"}])
    assert saved["ok"] is True and saved["widget_count"] == 1
    loaded = lab.load_dashboard("default")
    assert loaded["widgets"][0]["vpin"] == "V0"
