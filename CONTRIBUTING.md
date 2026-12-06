# Contributing to micronApp

Contributions are welcome! Please follow these guidelines to keep hardware safety and code quality high:

1. **Knowledge Base Provenance**: Any new board (`knowledge-base/boards/*.json`) or component (`knowledge-base/components/*.json`) must pass `python tests/validate_knowledge_base.py` and include official datasheet provenance (`source_url`, `datasheet_rev`, `verified_date`).
2. **Zero-Fake Telemetry**: Production code (`services/`, `apps/`, `firmware/`) must never emit mock or fabricated voltage/current/pin telemetry. Always return `HARDWARE_NOT_CONNECTED` or `SENSOR_DISCONNECTED` when hardware is absent.
3. **Security First**: All external CLI invocations must use `subprocess` with `shell=False` and list arguments. Never commit `.env`, `.mcp.json`, tokens, or personal paths.
4. **Verification Before PR**:
   - Python: `ruff check mcp_engine ../../tests`, `mypy mcp_engine`, `pytest ../../tests`
   - Desktop UI: `npm run typecheck`, `npm run lint`, `npm run build`
   - Knowledge Base: `python tests/validate_knowledge_base.py`
