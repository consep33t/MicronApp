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
