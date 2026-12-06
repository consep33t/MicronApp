"""Milestone 4: Embedded Local MQTT Hub, Offline Outbox, and Separated SQLite/TimescaleDB DDL Generator."""

from __future__ import annotations

import json
import re
import time
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from mcp_engine.cli_wrapper import LocalSqliteCache

SAFE_SQL_IDENT = re.compile(r"^[a-z][a-z0-9_]{0,62}$")
EventBroadcast = Callable[[dict[str, Any]], Awaitable[None]]


def _validate_sql_ident(name: str) -> str:
    cleaned = name.strip().lower()
    if not SAFE_SQL_IDENT.match(cleaned):
        raise ValueError(f"Invalid SQL identifier: {name!r}")
    return cleaned


@dataclass
class LocalIotStack:
    """In-process embedded MQTT topic hub + SQLite WAL outbox (zero external Mosquitto dependency)."""

    cache: LocalSqliteCache
    mqtt_port: int = 1883
    ws_port: int = 9001
    broker_mode: str = "embedded"
    sqlite_cache_enabled: bool = True
    running: bool = False
    messages: deque[dict[str, Any]] = field(default_factory=lambda: deque(maxlen=500))
    retained: dict[str, dict[str, Any]] = field(default_factory=dict)

    def configure(
        self,
        mqtt_port: int = 1883,
        ws_port: int = 9001,
        broker_mode: str = "embedded",
        enable_sqlite_cache: bool = True,
    ) -> dict[str, Any]:
        if broker_mode not in {"embedded", "mosquitto"}:
            raise ValueError(f"Unsupported broker_mode: {broker_mode!r}")
        self.mqtt_port = mqtt_port
        self.ws_port = ws_port
        self.broker_mode = broker_mode
        self.sqlite_cache_enabled = enable_sqlite_cache
        self.running = True
        return {
            "ok": True,
            "running": self.running,
            "broker_mode": self.broker_mode,
            "mqtt_port": self.mqtt_port,
            "ws_port": self.ws_port,
            "sqlite_cache_enabled": self.sqlite_cache_enabled,
            "unified_namespace": {
                "telemetry": "iot/{project_id}/{device_id}/telemetry",
                "status_lwt": "iot/{project_id}/{device_id}/status",
                "command": "iot/{project_id}/{device_id}/cmd/{actuator}",
                "ack": "iot/{project_id}/{device_id}/ack",
            },
        }

    async def publish(
        self,
        topic: str,
        payload: str | dict[str, Any],
        qos: int = 1,
        retain: bool = False,
        broadcast: EventBroadcast | None = None,
    ) -> dict[str, Any]:
        if not self.running:
            self.running = True
        payload_str = payload if isinstance(payload, str) else json.dumps(payload)
        ts = int(time.time())
        record = {"topic": topic, "payload": payload_str, "qos": qos, "retain": retain, "ts": ts}
        self.messages.append(record)
        if retain:
            self.retained[topic] = record

        if self.sqlite_cache_enabled:
            with self.cache._connect() as conn:
                conn.execute(
                    """
                    INSERT INTO mqtt_outbox(topic, payload, qos, synced, created_at)
                    VALUES (?, ?, ?, 0, ?)
                    """,
                    (topic, payload_str, qos, datetime.now(UTC).isoformat()),
                )

        if broadcast is not None:
            await broadcast({"event": "MQTT_MESSAGE", "topic": topic, "payload": payload_str, "ts": ts})

        return {"ok": True, "topic": topic, "bytes": len(payload_str.encode("utf-8")), "ts": ts}

    def read_messages(self, topic_prefix: str = "", limit: int = 50) -> list[dict[str, Any]]:
        items = list(self.messages)
        if topic_prefix:
            items = [m for m in items if str(m["topic"]).startswith(topic_prefix)]
        return items[-limit:]


def generate_iot_db_schema(entities: list[dict[str, Any]], target_db: str = "sqlite") -> dict[str, Any]:
    """Generate clean, dialect-valid DDL for SQLite or PostgreSQL/TimescaleDB."""
    if target_db not in {"sqlite", "postgresql_timescale"}:
        raise ValueError(f"Unsupported target_db: {target_db!r}")

    if target_db == "sqlite":
        ddl_parts = [
            "PRAGMA journal_mode = WAL;",
            "PRAGMA foreign_keys = ON;",
            """CREATE TABLE IF NOT EXISTS devices (
    device_id TEXT PRIMARY KEY,
    board_type TEXT NOT NULL,
    firmware_version TEXT,
    last_seen TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);""",
            """CREATE TABLE IF NOT EXISTS telemetry_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    metric_name TEXT NOT NULL,
    metric_value REAL NOT NULL,
    unit TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    FOREIGN KEY (device_id) REFERENCES devices(device_id)
);""",
            "CREATE INDEX IF NOT EXISTS idx_telemetry_device_time "
            "ON telemetry_logs(device_id, recorded_at DESC);",
        ]
        for ent in entities:
            tname = _validate_sql_ident(str(ent.get("name", "sensor_data")))
            cols = [
                "    id INTEGER PRIMARY KEY AUTOINCREMENT",
                "    device_id TEXT NOT NULL REFERENCES devices(device_id)",
            ]
            for f in ent.get("fields", []):
                fname = _validate_sql_ident(str(f.get("name", "val")))
                ftype = str(f.get("type", "REAL")).upper()
                sql_type = {"FLOAT": "REAL", "DOUBLE": "REAL", "INT": "INTEGER", "TEXT": "TEXT"}.get(
                    ftype, "REAL"
                )
                cols.append(f"    {fname} {sql_type} NOT NULL")
            cols.append("    recorded_at TEXT NOT NULL")
            ddl_parts.append(f"CREATE TABLE IF NOT EXISTS {tname} (\n" + ",\n".join(cols) + "\n);")
            ddl_parts.append(
                f"CREATE INDEX IF NOT EXISTS idx_{tname}_device_time ON {tname}(device_id, recorded_at DESC);"
            )
    else:
        ddl_parts = [
            "CREATE EXTENSION IF NOT EXISTS timescaledb;",
            """CREATE TABLE IF NOT EXISTS devices (
    device_id TEXT PRIMARY KEY,
    board_type TEXT NOT NULL,
    firmware_version TEXT,
    last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW()
);""",
            """CREATE TABLE IF NOT EXISTS telemetry_logs (
    id BIGSERIAL NOT NULL,
    device_id TEXT NOT NULL REFERENCES devices(device_id),
    metric_name TEXT NOT NULL,
    metric_value DOUBLE PRECISION NOT NULL,
    unit TEXT NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (id, recorded_at)
);""",
            "SELECT create_hypertable('telemetry_logs', 'recorded_at', if_not_exists => TRUE);",
            "CREATE INDEX IF NOT EXISTS idx_ts_telemetry_device_time "
            "ON telemetry_logs(device_id, recorded_at DESC);",
        ]
        for ent in entities:
            tname = _validate_sql_ident(str(ent.get("name", "sensor_data")))
            cols = [
                "    id BIGSERIAL NOT NULL",
                "    device_id TEXT NOT NULL REFERENCES devices(device_id)",
            ]
            for f in ent.get("fields", []):
                fname = _validate_sql_ident(str(f.get("name", "val")))
                ftype = str(f.get("type", "DOUBLE PRECISION")).upper()
                sql_type = {
                    "FLOAT": "DOUBLE PRECISION",
                    "REAL": "DOUBLE PRECISION",
                    "INT": "BIGINT",
                    "TEXT": "TEXT",
                }.get(ftype, "DOUBLE PRECISION")
                cols.append(f"    {fname} {sql_type} NOT NULL")
            cols.append("    recorded_at TIMESTAMPTZ NOT NULL")
            cols.append("    PRIMARY KEY (id, recorded_at)")
            ddl_parts.append(f"CREATE TABLE IF NOT EXISTS {tname} (\n" + ",\n".join(cols) + "\n);")
            ddl_parts.append(
                f"SELECT create_hypertable('{tname}', 'recorded_at', if_not_exists => TRUE);"
            )

    return {
        "ok": True,
        "target_db": target_db,
        "sql": "\n\n".join(ddl_parts),
        "offline_cache_strategy": "MCU RAM Ring Buffer + LittleFS FIFO spillover -> Desktop SQLite WAL",
    }
