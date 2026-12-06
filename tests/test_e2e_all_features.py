"""End-to-end HTTP API integration test covering every micronApp v2.1.0 feature."""

from __future__ import annotations

import pathlib
import secrets
import shutil

import httpx
import pytest

from mcp_engine.config import EngineConfig
from mcp_engine.server import create_app

REPO_ROOT = pathlib.Path(__file__).resolve().parents[1]
KB_ROOT = REPO_ROOT / "knowledge-base"


@pytest.mark.asyncio
async def test_e2e_all_routes_and_features(tmp_path: pathlib.Path) -> None:
    # Prepare isolated workspace with bundled MicronLink library and a demo project
    shutil.copytree(
        REPO_ROOT / "firmware" / "libs" / "MicronLink",
        tmp_path / "firmware" / "libs" / "MicronLink",
    )
    proj = tmp_path / "workspaces" / "demo-esp32"
    (proj / "src").mkdir(parents=True)
    (proj / "platformio.ini").write_text(
        "[env:esp32-devkit-v1]\nplatform = espressif32\nboard = esp32doit-devkit-v1\nframework = arduino\n",
        encoding="utf-8",
    )
    (proj / "src" / "main.cpp").write_text("void setup(){}\nvoid loop(){}\n", encoding="utf-8")

    cfg = EngineConfig(
        workspace_root=tmp_path,
        kb_path=KB_ROOT,
        db_path=tmp_path / "e2e.sqlite",
        port=8791,
        token=secrets.token_hex(16),
    )
    app, _state = create_app(cfg)
    headers = {"Authorization": f"Bearer {cfg.token}"}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8791"
    ) as client:
        # 1. Health & Security (401 without token)
        assert (await client.get("/health")).status_code == 200
        assert (await client.get("/api/devices")).status_code == 401
        assert (await client.get("/api/devices", headers=headers)).status_code == 200

        # 2. Knowledge Base catalog & board pinout
        cat = (await client.get("/api/kb/catalog", headers=headers)).json()
        assert len(cat["boards"]) >= 6
        assert len(cat["components"]) >= 7
        brd = (await client.get("/api/kb/board/esp32-devkit-v1", headers=headers)).json()
        assert brd["ok"] is True and "GPIO21" in brd["board"]["pins"]

        # 3. Project, Env & File APIs
        envs = (
            await client.get(
                "/api/project/envs?project_path=workspaces/demo-esp32", headers=headers
            )
        ).json()
        assert envs["envs"] == ["esp32-devkit-v1"]
        files = (
            await client.get("/api/files?project_path=workspaces/demo-esp32", headers=headers)
        ).json()
        assert "src/main.cpp" in files["files"]

        # 4. Wiring Recommend & Electrical Safety Validate
        rec = (
            await client.post(
                "/api/wiring/recommend",
                json={
                    "board_id": "esp32-devkit-v1",
                    "component_ids": ["bme280", "ssd1306-oled", "ina219"],
                },
                headers=headers,
            )
        ).json()
        assert rec["ok"] is True and len(rec["allocations"]) == 3
        val_haz = (
            await client.post(
                "/api/wiring/validate",
                json={
                    "board_id": "esp32-devkit-v1",
                    "connections": [
                        {"pin": "GPIO4", "component_id": "hc-sr04", "signal_voltage_v": 5.0}
                    ],
                    "wifi_enabled": True,
                },
                headers=headers,
            )
        ).json()
        assert val_haz["valid"] is False
        assert len(val_haz["hazards"]) >= 1

        # 5. MQTT Hub + Blynk Generator + SQLite Explorer
        assert (
            await client.post("/api/iot/mqtt/configure", json={"mqtt_port": 1883}, headers=headers)
        ).json()["ok"] is True
        assert (
            await client.post(
                "/api/iot/mqtt/publish",
                json={"topic": "iot/demo/node1/telemetry", "payload": '{"t":26.5}'},
                headers=headers,
            )
        ).json()["ok"] is True
        msgs = (await client.get("/api/iot/mqtt/messages", headers=headers)).json()
        assert len(msgs["messages"]) == 1

        blynk = (
            await client.post(
                "/api/iot/blynk/generate",
                json={
                    "template_name": "E2ENode",
                    "board_id": "esp32-devkit-v1",
                    "datastreams": [{"pin": "V0", "name": "temp", "type": "double"}],
                    "project_path": "workspaces/demo-esp32",
                    "write_to_project": True,
                },
                headers=headers,
            )
        ).json()
        assert blynk["ok"] is True
        assert (proj / "include" / "blynk_config.h").is_file()

        ddl = (
            await client.post(
                "/api/iot/db/schema",
                json={"target_db": "postgresql_timescale", "entities": [{"name": "env_data", "fields": []}]},
                headers=headers,
            )
        ).json()
        assert ddl["ok"] is True and "create_hypertable" in ddl["sql"]

        assert (
            await client.post(
                "/api/iot/db/ingest",
                json={
                    "device_id": "esp32-com3",
                    "board_type": "esp32-devkit-v1",
                    "metric_name": "bus_voltage",
                    "metric_value": 5.01,
                    "unit": "V",
                },
                headers=headers,
            )
        ).json()["ok"] is True
        q_ok = (
            await client.post(
                "/api/iot/db/query",
                json={"sql": "SELECT device_id, metric_value FROM telemetry_logs"},
                headers=headers,
            )
        ).json()
        assert q_ok["ok"] is True and q_ok["row_count"] == 1
        q_bad = (
            await client.post(
                "/api/iot/db/query",
                json={"sql": "DELETE FROM telemetry_logs"},
                headers=headers,
            )
        ).json()
        assert q_bad["ok"] is False
        exp = (
            await client.get("/api/iot/db/export?table=telemetry_logs", headers=headers)
        ).json()
        assert exp["ok"] is True and "esp32-com3" in exp["csv"]

        # 6. Electrical Telemetry & Circuit Diagnosis (no fake values)
        tel = (await client.get("/api/telemetry/current", headers=headers)).json()
        assert tel["status"] == "HARDWARE_NOT_CONNECTED"
        diag = (await client.post("/api/telemetry/diagnose", json={}, headers=headers)).json()
        assert "findings" in diag

        # 7. Sensor Calibration Lab -> C++ Header export
        cal = (
            await client.post(
                "/api/calibration/compute",
                json={
                    "sensor_name": "bme280_temp",
                    "unit": "C",
                    "board_id": "esp32-devkit-v1",
                    "points": [{"raw": 0, "ref": 0}, {"raw": 100, "ref": 50}],
                    "project_path": "workspaces/demo-esp32",
                    "write_to_project": True,
                },
                headers=headers,
            )
        ).json()
        assert cal["ok"] is True and cal["slope"] == 0.5 and cal["r_squared"] == 1.0
        assert (proj / "include" / "calibration_bme280_temp.h").is_file()

        # 8. AI Trial & Error Lab Circuit Breaker (3 failures -> tripped, 4th blocked)
        run = (
            await client.post(
                "/api/experiments/create",
                json={
                    "project_path": "workspaces/demo-esp32",
                    "board_id": "esp32-devkit-v1",
                    "port": "COM3",
                    "goal": "Reduce ADC noise",
                    "target_metric": "noise_mv",
                    "target_value": "<=3mV",
                    "max_attempts": 3,
                },
                headers=headers,
            )
        ).json()
        rid = run["run_id"]
        for i in range(1, 4):
            res_it = (
                await client.post(
                    "/api/experiments/iterate",
                    json={
                        "run_id": rid,
                        "hypothesis": f"Attempt {i}",
                        "parameter_patch": f"SAMPLES={i * 8}",
                        "build_ok": True,
                        "flash_ok": True,
                        "observed_value": "9mV",
                        "serial_excerpt": "noise=9mV",
                        "passed": False,
                    },
                    headers=headers,
                )
            ).json()
            assert res_it["ok"] is True
        res_4 = (
            await client.post(
                "/api/experiments/iterate",
                json={
                    "run_id": rid,
                    "hypothesis": "Blocked attempt",
                    "parameter_patch": "SAMPLES=64",
                    "build_ok": True,
                    "flash_ok": True,
                    "observed_value": "2mV",
                    "serial_excerpt": "noise=2mV",
                    "passed": True,
                },
                headers=headers,
            )
        ).json()
        assert res_4["ok"] is False and res_4["status"] == "CIRCUIT_BREAKER_TRIPPED"

        # 9. Installable MicronLink C++ Library + Controller Dashboard + Automation Rules
        lib = (
            await client.post(
                "/api/libs/install-micronlink",
                json={"project_path": "workspaces/demo-esp32"},
                headers=headers,
            )
        ).json()
        assert lib["ok"] is True and (proj / "lib" / "MicronLink" / "src" / "MicronLink.h").is_file()

        dash_save = (
            await client.post(
                "/api/enterprise/dashboard",
                json={"name": "default", "widgets": [{"id": "w1", "kind": "switch", "vpin": "V0"}]},
                headers=headers,
            )
        ).json()
        assert dash_save["ok"] is True
        dash_load = (
            await client.get("/api/enterprise/dashboard?name=default", headers=headers)
        ).json()
        assert dash_load["widgets"][0]["vpin"] == "V0"
        dash_list = (await client.get("/api/enterprise/dashboards", headers=headers)).json()
        assert dash_list["ok"] is True and any(d["name"] == "default" for d in dash_list["dashboards"])
        assert (
            await client.post(
                "/api/enterprise/dashboard/delete", json={"name": "nonexistent"}, headers=headers
            )
        ).json()["ok"] is True

        rule_new = (
            await client.post(
                "/api/enterprise/rules",
                json={
                    "name": "Temp Fan",
                    "metric": "V2",
                    "operator": ">",
                    "threshold": 30,
                    "action_type": "mqtt_publish",
                    "action_target": "iot/demo/fan",
                    "action_payload": "ON",
                },
                headers=headers,
            )
        ).json()
        assert rule_new["ok"] is True
        ev = (
            await client.post(
                "/api/enterprise/rules/evaluate",
                json={"metric": "V2", "value": 36.2},
                headers=headers,
            )
        ).json()
        assert ev["ok"] is True and len(ev["triggered"]) == 1
        assert (
            await client.post(
                "/api/enterprise/rules/delete", json={"id": rule_new["id"]}, headers=headers
            )
        ).json()["ok"] is True

        # 10. Local Context & Terminal Sandbox
        assert (await client.get("/api/context", headers=headers)).status_code == 200
        assert (await client.get("/api/agents/status", headers=headers)).status_code == 200
        term_deny = (
            await client.post(
                "/api/terminal/run", json={"command": "cmd /c dir"}, headers=headers
            )
        ).json()
        assert term_deny["ok"] is False



@pytest.mark.asyncio
async def test_binary_audit_edge_cases_security_sql_and_calibration(tmp_path: pathlib.Path) -> None:
    from mcp_engine.config import normalize_windows_port

    # Case-insensitive Windows COM port normalization (L3-9b / L3-11a)
    assert normalize_windows_port("com3") == "COM3"
    assert normalize_windows_port("com12") == r"\\.\COM12"

    proj = tmp_path / "workspaces" / "edge"
    (proj / "src").mkdir(parents=True)
    (proj / "src" / "main.cpp").write_text("void setup(){}\n", encoding="utf-8")

    cfg = EngineConfig(
        workspace_root=tmp_path,
        kb_path=KB_ROOT,
        db_path=tmp_path / "edge.sqlite",
        port=8792,
        token=secrets.token_hex(16),
    )
    app, _state = create_app(cfg)
    headers = {"Authorization": f"Bearer {cfg.token}"}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8792"
    ) as client:
        # Path traversal on /api/file must return ok=False without HTTP 500 (L3-9b)
        trav = await client.get(
            "/api/file?project_path=workspaces/edge&rel_path=../../../windows/win.ini",
            headers=headers,
        )
        assert trav.status_code == 200 and trav.json()["ok"] is False

        # SQLite strict read-only edge cases (L3-13b)
        for bad_sql in [
            "PRAGMA writable_schema = ON",
            "SELECT 1 -- comment",
            "SELECT /* block */ 1",
            "SELECT * FROM nonexistent_table_xyz",
        ]:
            r = await client.post("/api/iot/db/query", json={"sql": bad_sql}, headers=headers)
            assert r.status_code == 200
            assert r.json()["ok"] is False

        # Calibration malformed / identical / NaN guardrails (L3-14a)
        for bad_pts in [
            [{"raw": 10}],
            [{"raw": 10, "ref": 5}, {"raw": 10, "ref": 9}],
            [{"raw": "abc", "ref": 1}, {"raw": 2, "ref": 3}],
        ]:
            r = await client.post(
                "/api/calibration/compute",
                json={
                    "sensor_name": "99 bad\nname!",
                    "unit": "V",
                    "board_id": "esp32-devkit-v1",
                    "points": bad_pts,
                },
                headers=headers,
            )
            assert r.status_code == 200 and r.json()["ok"] is False


@pytest.mark.asyncio
async def test_v240_kb_crash_decoder_and_wiring_codegen(tmp_path: pathlib.Path) -> None:
    proj = tmp_path / "workspaces" / "codegen-test"
    (proj / "src").mkdir(parents=True)
    (proj / "src" / "main.cpp").write_text("void setup(){}\nvoid loop(){}\n", encoding="utf-8")

    cfg = EngineConfig(
        workspace_root=tmp_path,
        kb_path=KB_ROOT,
        db_path=tmp_path / "v240.sqlite",
        port=8793,
        token=secrets.token_hex(16),
    )
    app, _state = create_app(cfg)
    headers = {"Authorization": f"Bearer {cfg.token}"}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8793"
    ) as client:
        # 1. Verify all 10 components exist and sg90-servo triggers OVERCURRENT_BUDGET + INDUCTIVE_LOAD
        cat = (await client.get("/api/kb/catalog", headers=headers)).json()
        for cid in ("ds18b20", "mpu6050", "sg90-servo"):
            assert cid in cat["components"]
        assert len(cat["components"]) >= 10

        val_servo = (
            await client.post(
                "/api/wiring/validate",
                json={
                    "board_id": "esp32-devkit-v1",
                    "connections": [
                        {"pin": "GPIO18", "component_id": "sg90-servo", "signal_voltage_v": 3.3}
                    ],
                    "wifi_enabled": True,
                },
                headers=headers,
            )
        ).json()
        assert val_servo["valid"] is False
        assert val_servo["total_estimated_ma"] >= 700.0
        assert any("OVERCURRENT_BUDGET" in h for h in val_servo["hazards"])
        assert any("INDUCTIVE_LOAD" in w for w in val_servo["warnings"])

        # 2. ESP32 Crash & Backtrace Decoder
        empty_res = (
            await client.post("/api/debug/decode-crash", json={"raw_log": "   "}, headers=headers)
        ).json()
        assert empty_res["ok"] is False

        panic_log = (
            "rst:0x1 (POWERON_RST),boot:0x13\n"
            "Guru Meditation Error: Core  1 panic'ed (LoadProhibited). Exception was unhandled.\n"
            "PC      : 0x400d1428  EXCVADDR: 0x00000000  A0      : 0x800d151c\n"
            "Backtrace: 0x400d1425:0x3ffb2240 0x400d1519:0x3ffb2260\n"
        )
        dec = (
            await client.post(
                "/api/debug/decode-crash",
                json={
                    "raw_log": panic_log,
                    "project_path": "workspaces/codegen-test",
                    "env": "esp32-devkit-v1",
                },
                headers=headers,
            )
        ).json()
        assert dec["ok"] is True and dec["detected"] is True
        assert dec["core"] == 1
        assert dec["exception"] == "LoadProhibited"
        assert dec["reset_reason"] == "POWERON_RST"
        assert "0x400d1425" in dec["backtrace_addresses"]
        assert any("NULL" in note for note in dec["extra_notes"])
        assert dec["addr2line_status"] == "ELF_NOT_FOUND"
        assert dec["resolved_frames"] == []

        brownout = (
            await client.post(
                "/api/debug/decode-crash",
                json={"raw_log": "rst:0xf (BROWNOUT_RST)\nBrownout detector was triggered"},
                headers=headers,
            )
        ).json()
        assert brownout["ok"] is True and brownout["detected"] is True
        assert brownout["exception"] == "Brownout"
        assert brownout["reset_reason"] == "BROWNOUT_RST"

        normal = (
            await client.post(
                "/api/debug/decode-crash",
                json={"raw_log": "WiFi connected, IP=192.168.1.42"},
                headers=headers,
            )
        ).json()
        assert normal["ok"] is True and normal["detected"] is False

        # 3. C++ Wiring Sketch Generator + write_to_project + path traversal guard
        sk = (
            await client.post(
                "/api/codegen/wiring-sketch",
                json={
                    "board_id": "esp32-devkit-v1",
                    "component_ids": [
                        "bme280",
                        "mpu6050",
                        "ds18b20",
                        "hc-sr04",
                        "sg90-servo",
                        "relay-module-5v",
                    ],
                    "include_micronlink": True,
                    "project_path": "workspaces/codegen-test",
                    "write_to_project": True,
                },
                headers=headers,
            )
        ).json()
        assert sk["ok"] is True
        assert sk["written_to_project"] == "src/main.cpp"
        assert "PIN_I2C_SDA" in sk["code"]
        assert "ADDR_MPU6050 = 0x68" in sk["code"]
        assert "PIN_DS18B20_DQ" in sk["code"]
        assert "PIN_HCSR04_TRIG" in sk["code"]
        assert "PIN_SERVO_PWM" in sk["code"]
        assert "PIN_RELAY_IN" in sk["code"]
        assert "MicronLink.begin" in sk["code"]
        assert "milesburton/DallasTemperature" in sk["lib_deps"]
        assert (proj / "src" / "main.cpp").read_text(encoding="utf-8") == sk["code"]

        bad_path = (
            await client.post(
                "/api/codegen/wiring-sketch",
                json={
                    "board_id": "esp32-devkit-v1",
                    "component_ids": ["bme280"],
                    "project_path": "../../../outside",
                    "write_to_project": True,
                },
                headers=headers,
            )
        ).json()
        assert bad_path["ok"] is False


@pytest.mark.asyncio
async def test_v250_memory_partition_analyzer_and_kb_components(tmp_path: pathlib.Path) -> None:
    proj = tmp_path / "workspaces" / "part-test"
    (proj / "src").mkdir(parents=True)
    (proj / "src" / "main.cpp").write_text("void setup(){}\nvoid loop(){}\n", encoding="utf-8")

    cfg = EngineConfig(
        workspace_root=tmp_path,
        kb_path=KB_ROOT,
        db_path=tmp_path / "v250.sqlite",
        port=8794,
        token=secrets.token_hex(16),
    )
    app, _state = create_app(cfg)
    headers = {"Authorization": f"Bearer {cfg.token}"}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8794"
    ) as client:
        # 1. Verify new v2.5.0 KB components & WS2812B 8-LED overcurrent guardrail
        cat = (await client.get("/api/kb/catalog", headers=headers)).json()
        for cid in ("ads1115", "bh1750", "ws2812b-strip"):
            assert cid in cat["components"]
        assert len(cat["components"]) >= 13

        val_led = (
            await client.post(
                "/api/wiring/validate",
                json={
                    "board_id": "esp32-devkit-v1",
                    "connections": [
                        {"pin": "GPIO18", "component_id": "ws2812b-strip", "signal_voltage_v": 3.3}
                    ],
                },
                headers=headers,
            )
        ).json()
        assert val_led["valid"] is False
        assert any("OVERCURRENT_BUDGET" in h for h in val_led["hazards"])

        # 2. Partition CSV presets & validation (valid, overlap, misaligned, overflow)
        presets = (await client.get("/api/partitions/csv-presets", headers=headers)).json()
        assert presets["ok"] is True and "huge_app" in presets["presets"]

        good = (
            await client.post(
                "/api/partitions/parse",
                json={"csv_text": presets["presets"]["huge_app"], "flash_size_mb": 4},
                headers=headers,
            )
        ).json()
        assert good["valid"] is True and len(good["partitions"]) == 5

        overlap_csv = (
            "nvs,data,nvs,0x9000,0x5000,\n"
            "app0,app,ota_0,0x10000,0x200000,\n"
            "app1,app,ota_1,0x100000,0x100000,\n"
        )
        bad_ov = (
            await client.post(
                "/api/partitions/parse",
                json={"csv_text": overlap_csv, "flash_size_mb": 4},
                headers=headers,
            )
        ).json()
        assert bad_ov["valid"] is False
        assert any("OVERLAP" in e for e in bad_ov["errors"])

        misaligned_csv = "app0,app,ota_0,0x11000,0x100000,\n"
        bad_al = (
            await client.post(
                "/api/partitions/parse",
                json={"csv_text": misaligned_csv, "flash_size_mb": 4},
                headers=headers,
            )
        ).json()
        assert bad_al["valid"] is False
        assert any("aligned" in e for e in bad_al["errors"])

        # 3. Refuse saving invalid partition table; accept saving valid huge_app
        refuse = (
            await client.post(
                "/api/partitions/save",
                json={
                    "project_path": "workspaces/part-test",
                    "csv_text": overlap_csv,
                    "flash_size_mb": 4,
                },
                headers=headers,
            )
        ).json()
        assert refuse["ok"] is False

        saved = (
            await client.post(
                "/api/partitions/save",
                json={
                    "project_path": "workspaces/part-test",
                    "csv_text": presets["presets"]["huge_app"],
                    "flash_size_mb": 4,
                },
                headers=headers,
            )
        ).json()
        assert saved["ok"] is True and (proj / "partitions.csv").is_file()

        # 4. ELF Memory Map reports ELF_NOT_FOUND honestly on unbuilt project
        mem = (
            await client.get(
                "/api/debug/memory-map?project_path=workspaces/part-test&env=esp32-devkit-v1",
                headers=headers,
            )
        ).json()
        assert mem["ok"] is True
        assert mem["elf_status"] == "ELF_NOT_FOUND"
        assert mem["partition_source"] == "project"
        assert mem["partitions"]["valid"] is True


@pytest.mark.asyncio
async def test_v260_protocol_crc_and_modbus_rtu(tmp_path: pathlib.Path) -> None:
    cfg = EngineConfig(
        workspace_root=tmp_path,
        kb_path=KB_ROOT,
        db_path=tmp_path / "v260.sqlite",
        port=8795,
        token=secrets.token_hex(16),
    )
    app, _state = create_app(cfg)
    headers = {"Authorization": f"Bearer {cfg.token}"}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8795"
    ) as client:
        # Known standard ASCII test vector "123456789"
        crc_ascii = (
            await client.post(
                "/api/tools/crc",
                json={"payload": "123456789", "input_format": "ascii"},
                headers=headers,
            )
        ).json()
        assert crc_ascii["ok"] is True
        assert crc_ascii["crc16_ccitt_false"] == "0x29B1"
        assert crc_ascii["crc32_ieee"] == "0xCBF43926"
        assert crc_ascii["crc16_modbus"] == "0x4B37"

        # Known Dallas/Maxim 1-Wire ROM vector
        crc_1w = (
            await client.post(
                "/api/tools/crc",
                json={"payload": "02 1C B8 01 00 00 00", "input_format": "hex"},
                headers=headers,
            )
        ).json()
        assert crc_1w["ok"] is True and crc_1w["crc8_maxim"] == "0xA2"

        # Invalid odd-length hex rejected cleanly
        bad_hex = (
            await client.post(
                "/api/tools/crc",
                json={"payload": "01 03 F", "input_format": "hex"},
                headers=headers,
            )
        ).json()
        assert bad_hex["ok"] is False

        # Modbus-RTU build -> verify round-trip
        built = (
            await client.post(
                "/api/tools/modbus-frame",
                json={"slave_id": 1, "function_code": 3, "start_address": 0, "quantity_or_value": 2},
                headers=headers,
            )
        ).json()
        assert built["ok"] is True
        assert built["hex_frame"] == "01 03 00 00 00 02 C4 0B"

        ver_ok = (
            await client.post(
                "/api/tools/modbus-verify",
                json={"hex_frame": built["hex_frame"]},
                headers=headers,
            )
        ).json()
        assert ver_ok["ok"] is True and ver_ok["crc_valid"] is True and ver_ok["slave_id"] == 1

        ver_bad = (
            await client.post(
                "/api/tools/modbus-verify",
                json={"hex_frame": "01 03 00 00 00 02 FF FF"},
                headers=headers,
            )
        ).json()
        assert ver_bad["ok"] is True and ver_bad["crc_valid"] is False


@pytest.mark.asyncio
async def test_v270_serial_macros_i2c_remapper_and_kb_components(tmp_path: pathlib.Path) -> None:
    cfg = EngineConfig(
        workspace_root=tmp_path,
        kb_path=KB_ROOT,
        db_path=tmp_path / "v270.sqlite",
        port=8796,
        token=secrets.token_hex(16),
    )
    app, _state = create_app(cfg)
    headers = {"Authorization": f"Bearer {cfg.token}"}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8796"
    ) as client:
        # 1. Verify 2 new KB components (total >= 15 components)
        cat = (await client.get("/api/kb/catalog", headers=headers)).json()
        for cid in ("aht20", "vl53l0x"):
            assert cid in cat["components"]
        assert len(cat["components"]) >= 15

        # 2. Serial Command Macros CRUD (seeded defaults + add + delete)
        m_list = (await client.get("/api/serial/macros", headers=headers)).json()
        assert m_list["ok"] is True and len(m_list["macros"]) >= 5

        m_add = (
            await client.post(
                "/api/serial/macros",
                json={"name": "Read Status", "payload": "STATUS?", "category": "custom"},
                headers=headers,
            )
        ).json()
        assert m_add["ok"] is True and m_add["id"] > 0

        m_del = (
            await client.post(
                "/api/serial/macros/delete",
                json={"id": m_add["id"]},
                headers=headers,
            )
        ).json()
        assert m_del["ok"] is True

        # 3. I2C Address Conflict detection & Remapper resolution (ina219 0x40 vs ina226 0x40 -> 0x41)
        rec = (
            await client.post(
                "/api/wiring/recommend",
                json={"board_id": "esp32-devkit-v1", "component_ids": ["ina219", "ina226"]},
                headers=headers,
            )
        ).json()
        assert rec["ok"] is True
        ina226_alloc = next(a for a in rec["allocations"] if a["component_id"] == "ina226")
        assert "0x40" in ina226_alloc["available_i2c_addresses"]
        assert "0x41" in ina226_alloc["available_i2c_addresses"]

        # Default 0x40 + 0x40 -> I2C_ADDRESS_CONFLICT hazard
        c_ina219 = {
            "pin": "GPIO21",
            "component_id": "ina219",
            "signal_voltage_v": 3.3,
            "i2c_address": "0x40",
        }
        c_ina226_dup = {
            "pin": "GPIO21",
            "component_id": "ina226",
            "signal_voltage_v": 3.3,
            "i2c_address": "0x40",
        }
        c_ina226_ok = {
            "pin": "GPIO21",
            "component_id": "ina226",
            "signal_voltage_v": 3.3,
            "i2c_address": "0x41",
        }
        conflict = (
            await client.post(
                "/api/wiring/validate",
                json={
                    "board_id": "esp32-devkit-v1",
                    "connections": [c_ina219, c_ina226_dup],
                },
                headers=headers,
            )
        ).json()
        assert conflict["valid"] is False
        assert any("I2C_ADDRESS_CONFLICT" in h for h in conflict["hazards"])

        # Remap ina226 -> 0x41 -> valid=True and codegen uses 0x41!
        resolved = (
            await client.post(
                "/api/wiring/validate",
                json={
                    "board_id": "esp32-devkit-v1",
                    "connections": [c_ina219, c_ina226_ok],
                },
                headers=headers,
            )
        ).json()
        assert resolved["valid"] is True

        ina226_alloc["i2c_address"] = "0x41"
        sk = (
            await client.post(
                "/api/codegen/wiring-sketch",
                json={"board_id": "esp32-devkit-v1", "allocations": rec["allocations"]},
                headers=headers,
            )
        ).json()
        assert sk["ok"] is True and "ADDR_INA226 = 0x41" in sk["code"]


@pytest.mark.asyncio
async def test_v280_firmware_template_gallery(tmp_path: pathlib.Path) -> None:
    shutil.copytree(
        REPO_ROOT / "firmware" / "libs" / "MicronLink",
        tmp_path / "firmware" / "libs" / "MicronLink",
    )
    cfg = EngineConfig(
        workspace_root=tmp_path,
        kb_path=KB_ROOT,
        db_path=tmp_path / "v280.sqlite",
        port=8797,
        token=secrets.token_hex(16),
    )
    app, _state = create_app(cfg)
    headers = {"Authorization": f"Bearer {cfg.token}"}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8797"
    ) as client:
        tpls = (await client.get("/api/templates", headers=headers)).json()
        assert tpls["ok"] is True and len(tpls["templates"]) >= 5

        applied = (
            await client.post(
                "/api/templates/apply",
                json={
                    "template_id": "micronlink-telemetry",
                    "project_name": "starter-ml-node",
                    "board_id": "esp32-devkit-v1",
                },
                headers=headers,
            )
        ).json()
        assert applied["ok"] is True
        assert applied["project_path"] == "workspaces/starter-ml-node"
        assert applied["micronlink_installed"] is True
        assert (tmp_path / "workspaces" / "starter-ml-node" / "src" / "main.cpp").is_file()
        assert (
            tmp_path / "workspaces" / "starter-ml-node" / "lib" / "MicronLink" / "src" / "MicronLink.h"
        ).is_file()

        bad = (
            await client.post(
                "/api/templates/apply",
                json={
                    "template_id": "nonexistent-tpl",
                    "project_name": "x",
                    "board_id": "esp32-devkit-v1",
                },
                headers=headers,
            )
        ).json()
        assert bad["ok"] is False


@pytest.mark.asyncio
async def test_v290_diagnostics_bundle_sanitization(tmp_path: pathlib.Path) -> None:
    proj = tmp_path / "workspaces" / "diag-test"
    (proj / "src").mkdir(parents=True)
    (proj / "src" / "main.cpp").write_text("void setup(){}\nvoid loop(){}\n", encoding="utf-8")

    cfg = EngineConfig(
        workspace_root=tmp_path,
        kb_path=KB_ROOT,
        db_path=tmp_path / "v290.sqlite",
        port=8798,
        token=secrets.token_hex(16),
    )
    app, _state = create_app(cfg)
    headers = {"Authorization": f"Bearer {cfg.token}"}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8798"
    ) as client:
        fake_bearer = f"Bearer {secrets.token_hex(16)}"
        res = (
            await client.post(
                "/api/diagnostics/bundle",
                json={
                    "project_path": "workspaces/diag-test",
                    "env": "esp32-devkit-v1",
                    "board_id": "esp32-devkit-v1",
                    "serial_tail": [
                        f"Auth header: {fake_bearer}",
                        "Path leak: /home/devuser/secret.txt",
                        "Normal line: boot_ok=1",
                    ],
                },
                headers=headers,
            )
        ).json()
        assert res["ok"] is True and res["sanitized"] is True
        assert res["kb_counts"]["boards"] >= 6
        assert res["kb_counts"]["components"] >= 15
        md = res["markdown"]
        assert fake_bearer not in md
        assert "Bearer <REDACTED>" in md
        assert "/home/devuser" not in md
        assert "<USER_HOME>" in md
        assert "boot_ok=1" in md
