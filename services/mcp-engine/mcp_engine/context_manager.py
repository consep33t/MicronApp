"""Zero-Setup Local Context, Custom Rules, and Chat Memory Cache (SQLite WAL).

Ensures ANY AI agent (agy, Claude Code, Codex) launched inside micronApp
immediately understands active hardware, project files, pinout guardrails,
recent serial/build state, and user custom rules without manual setup.
"""

from __future__ import annotations

import pathlib
from datetime import UTC, datetime
from typing import Any

from mcp_engine.cli_wrapper import LocalSqliteCache


class LocalContextManager:
    """Manages persistent custom rules, project context notes, and chat memory in SQLite WAL."""

    def __init__(self, cache: LocalSqliteCache, workspace_root: pathlib.Path) -> None:
        self.cache = cache
        self.workspace_root = workspace_root.resolve()
        self._init_tables()

    def _init_tables(self) -> None:
        with self.cache._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS agent_context_profile (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS agent_chat_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    agent TEXT NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                """
            )
            existing = conn.execute(
                "SELECT value FROM agent_context_profile WHERE key = 'custom_rules'"
            ).fetchone()
            if existing is None:
                default_rules = (
                    "- Selalu patuhi Zero-Guessing Pinout (baca knowledge-base/boards/ & components/).\n"
                    "- Jangan pernah mem-flash port diagnostic_bridge.\n"
                    "- Validasi kecocokan 3.3V vs 5V, strapping pins, dan ADC2+WiFi sebelum wiring.\n"
                    "- No Proof, No Pass: selalu sertakan bukti kompilasi/tes asli."
                )
                conn.execute(
                    "INSERT INTO agent_context_profile(key, value, updated_at) VALUES (?, ?, ?)",
                    ("custom_rules", default_rules, datetime.now(UTC).isoformat()),
                )

    def get_custom_rules(self) -> str:
        with self.cache._connect() as conn:
            row = conn.execute(
                "SELECT value FROM agent_context_profile WHERE key = 'custom_rules'"
            ).fetchone()
            return str(row[0]) if row else ""

    def set_custom_rules(self, rules_text: str) -> None:
        now = datetime.now(UTC).isoformat()
        with self.cache._connect() as conn:
            conn.execute(
                """
                INSERT INTO agent_context_profile(key, value, updated_at)
                VALUES ('custom_rules', ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                """,
                (rules_text, now),
            )

    def append_chat(self, agent: str, role: str, content: str) -> None:
        with self.cache._connect() as conn:
            conn.execute(
                "INSERT INTO agent_chat_history(agent, role, content, created_at) VALUES (?, ?, ?, ?)",
                (agent, role, content, datetime.now(UTC).isoformat()),
            )

    def get_recent_chat(self, limit: int = 8) -> list[dict[str, str]]:
        with self.cache._connect() as conn:
            rows = conn.execute(
                "SELECT agent, role, content, created_at FROM agent_chat_history "
                "ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [
            {"agent": r[0], "role": r[1], "content": r[2], "created_at": r[3]}
            for r in reversed(rows)
        ]

    def get_cache_stats(self) -> dict[str, int]:
        with self.cache._connect() as conn:
            lib_cnt = int(conn.execute("SELECT COUNT(*) FROM library_cache").fetchone()[0])
            chat_cnt = int(conn.execute("SELECT COUNT(*) FROM agent_chat_history").fetchone()[0])
            mqtt_cnt = int(conn.execute("SELECT COUNT(*) FROM mqtt_outbox").fetchone()[0])
        return {
            "library_cache_entries": lib_cnt,
            "chat_history_entries": chat_cnt,
            "mqtt_outbox_entries": mqtt_cnt,
        }

    def clear_cache(self, scope: str = "chat") -> dict[str, Any]:
        with self.cache._connect() as conn:
            if scope in {"chat", "all"}:
                conn.execute("DELETE FROM agent_chat_history")
            if scope in {"libraries", "all"}:
                conn.execute("DELETE FROM library_cache")
            if scope in {"mqtt", "all"}:
                conn.execute("DELETE FROM mqtt_outbox")
        return {"ok": True, "cleared": scope, "stats": self.get_cache_stats()}

    def build_zero_setup_prompt(
        self,
        user_prompt: str,
        active_project: str,
        devices: list[dict[str, Any]],
        serial_tail: list[str],
        mcp_url: str,
    ) -> str:
        """Assemble compact live hardware + project + custom rules context for any CLI agent."""
        dev_lines = [
            f"- {d['port']}: {d.get('detected_board')} "
            f"({d.get('vid')}:{d.get('pid')}, open={d.get('is_open')})"
            for d in devices
        ] or ["- Tidak ada board terhubung saat ini"]

        recent_chat = self.get_recent_chat(limit=4)
        history_block = "\n".join(f"[{m['role']}] {m['content'][:200]}" for m in recent_chat)
        serial_block = "\n".join(serial_tail[-8:]) if serial_tail else "(belum ada log serial)"
        rules = self.get_custom_rules()

        return (
            "=== micronApp ZERO-SETUP CONTEXT (AUTO-INJECTED) ===\n"
            f"Workspace: {self.workspace_root}\n"
            f"Active Project: {active_project}\n"
            f"Live MCP Endpoint: {mcp_url}\n"
            "Connected Hardware:\n"
            + "\n".join(dev_lines)
            + "\n\nRecent Serial Tail:\n"
            + serial_block
            + "\n\nCustom Project Rules:\n"
            + rules
            + ("\n\nRecent Session Memory:\n" + history_block if history_block else "")
            + "\n=== END CONTEXT ===\n\n"
            f"User Request:\n{user_prompt}"
        )
