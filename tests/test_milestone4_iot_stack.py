"""Layer 1 Automated QA Test Suite for Milestone 4 (QA-05 Circuit Breaker & QA-08 IoT Stack)."""

from __future__ import annotations

import pathlib
import sqlite3

import pytest

from mcp_engine.cli_wrapper import LocalSqliteCache
from mcp_engine.iot_stack import LocalIotStack, generate_iot_db_schema
from mcp_engine.kb import KnowledgeBase

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
KB_ROOT = REPO_ROOT / "knowledge-base"


# ---- QA-08: Embedded MQTT Stack, SQLite Outbox Cache & Separated SQLite/TimescaleDB DDL ----
@pytest.mark.asyncio
async def test_qa08_iot_stack_mqtt_and_db_schemas(tmp_path: pathlib.Path) -> None:
    cache = LocalSqliteCache(tmp_path / "iot.sqlite3")
    iot = LocalIotStack(cache=cache)

    cfg = iot.configure(mqtt_port=1883, ws_port=9001, broker_mode="embedded", enable_sqlite_cache=True)
    assert cfg["ok"] is True
    assert cfg["running"] is True

    emitted: list[dict[str, object]] = []

    async def capture(ev: dict[str, object]) -> None:
        emitted.append(ev)

    pub = await iot.publish(
        topic="iot/demo/esp32-01/telemetry",
        payload={"temp_c": 27.4, "bus_v": 4.96},
        qos=1,
        retain=False,
        broadcast=capture,
    )
    assert pub["ok"] is True
    assert len(emitted) == 1
    assert emitted[0]["event"] == "MQTT_MESSAGE"

    msgs = iot.read_messages(topic_prefix="iot/demo/")
    assert len(msgs) == 1
    assert msgs[0]["topic"] == "iot/demo/esp32-01/telemetry"

    # Verify SQLite outbox persisted
    with sqlite3.connect(tmp_path / "iot.sqlite3") as conn:
        count = conn.execute("SELECT COUNT(*) FROM mqtt_outbox").fetchone()[0]
        assert count == 1

    # Verify generated SQLite DDL executes cleanly in real SQLite!
    entities = [{"name": "env_readings", "fields": [{"name": "temp_c", "type": "FLOAT"}]}]
    sqlite_res = generate_iot_db_schema(entities, target_db="sqlite")
    assert sqlite_res["ok"] is True
    with sqlite3.connect(tmp_path / "generated_verify.sqlite3") as conn:
        conn.executescript(sqlite_res["sql"])
        tables = {
            r[0]
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        assert {"devices", "telemetry_logs", "env_readings"}.issubset(tables)

    # Verify generated TimescaleDB DDL has hypertable + composite PK (id, recorded_at)
    ts_res = generate_iot_db_schema(entities, target_db="postgresql_timescale")
    assert ts_res["ok"] is True
    assert "CREATE EXTENSION IF NOT EXISTS timescaledb;" in ts_res["sql"]
    assert "PRIMARY KEY (id, recorded_at)" in ts_res["sql"]
    assert "create_hypertable('env_readings'" in ts_res["sql"]


# ---- QA-05: Deterministic Circuit Diagnostic Rule Engine ----
def test_qa05_circuit_diagnostic_rule_engine() -> None:
    kb = KnowledgeBase(KB_ROOT)
    diag = kb.diagnose_circuit(
        serial_lines=["ets Jun  8 2016 00:22:57", "Brownout detector was triggered"],
        telemetry={"status": "OK", "bus_voltage_v": 4.2, "current_ma": 620.0, "i2c_scan": []},
        compiler_log="src/main.cpp:3:10: fatal error: MissingLib.h: No such file or directory",
    )
    ids = {f["pattern_id"] for f in diag["findings"]}
    assert "ESP32_BROWNOUT" in ids
    assert "OVERCURRENT_USB_LIMIT" in ids
    assert "COMPILER_MISSING_HEADER" in ids
    assert "I2C_DEVICE_NOT_FOUND" in ids
