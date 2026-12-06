# micronApp — Binary Decomposition Full-App Audit Report (`v2.3.1`)

- **Method**: Binary Decomposition ($2^0 \to 2^5$: 16 Branches / 32 Atomic Verification Checks)
- **Verdict**: **APPROVED** (All 16 branches verified; all discovered edge-case defects auto-fixed & re-tested)

## Findings Discovered & Auto-Fixed During Binary Audit

| Finding ID | Branch | Defect Found | Auto-Fix Applied & Re-Verified |
| :--- | :--- | :--- | :--- |
| **AUD-01** | `L3-10b` | `stdio_server.py` posted to `http://127.0.0.1:{port}/mcp` (without trailing slash) with `follow_redirects=False`, causing FastAPI `307 Temporary Redirect` to drop JSON-RPC responses. | Updated to `f"{base}/mcp/"` and enabled `httpx.Client(timeout=60.0, follow_redirects=True)`. |
| **AUD-02** | `L3-13b` | `LabStorage.query_readonly` opened a read-write SQLite connection, did not block `PRAGMA x = y` write assignments or `--` / `/*` comments, and raised HTTP 500 on `sqlite3.Error`. | Switched to strict SQLite read-only URI (`?mode=ro`) + `PRAGMA query_only = ON`, blocked `=` in `PRAGMA` and SQL comments, and returned clean `{ok: False, error}` on `sqlite3.Error`. Verified in both `pytest` and live `/lab` UI. |
| **AUD-03** | `L3-14a` | `compute_and_save_calibration` did not reject `NaN`/`Infinity` floats, missing keys, or newlines in `sensor_name`/`unit` embedded into generated C++ comments. | Added strict `math.isfinite()` validation, structured dict validation, and newline stripping before generating `include/calibration_*.h`. Verified via `test_binary_audit_edge_cases_security_sql_and_calibration`. |
| **AUD-04** | `L3-9b` | `/api/file` let `PermissionError` (path traversal) escape as HTTP 500, and `SAFE_PORT_RE` rejected lowercase Windows port names (`com3`, `com12`). | Caught `PermissionError` cleanly returning `{ok: False, error}` and updated `SAFE_PORT_RE` to accept case-insensitive `COMx` before normalizing to uppercase/`\\.\COM10+`. |
| **AUD-05** | `L3-4b` | Pin nodes in `TopologyCanvas.tsx` lacked explicit `data-topo-pin` / `data-topo-module` attributes for deterministic DOM/Pin Inspector targeting. | Added explicit attributes and verified clicking `GPIO21` displays `Functions:` and `Send HIGH (1)` / `Send LOW (0)` controls in Pin Inspector. |

## Complete 16-Branch Audit Matrix

| Branch | Scope | Status | Execution Proof |
| :--- | :--- | :--- | :--- |
| **L3-1** | IDE `/` Topbar, Layout & 4 Left Sidebar Tabs | **PASS** | All 4 tabs (`Explorer`, `Libraries`, `Boards`, `Wiring`) `ov: false`; `Ctrl+K` + Escape verified; `34px` collapsed rails verified. |
| **L3-2** | IDE `/` Editor, 4 Console Tabs & Telemetry | **PASS** | `tabsWrap: false`, `hOv: false`, `Run Circuit Diagnosis` PASS, `JetBrains Mono` loaded in Monaco. |
| **L3-3** | `/topology` Left Rail, 6 Boards & Safety Budget | **PASS** | Left rail drag `276px -> 336px`, minimize `34px`; toggling `hc-sr04` triggers `ELECTRICAL_HAZARD` (`hasHazard: true`). |
| **L3-4** | `/topology` SVG Canvas & Pin Inspector | **PASS** | `strayDivInSvg: 0`, `svgTextOv: 0`; clicking `GPIO21` opens Pin Inspector (`hasHighBtn: true, hasPinFn: true`). |
| **L3-5** | `/controller` Drag/Drop Collision & 3-Edge Resize | **PASS** | Drag `w-led` onto `w-pwm` -> `overlaps: 0`; `.ctrl-resize-e` -> `overlaps: 0`; `Live Run: LOCKED` -> `handlesInLive: 0`. |
| **L3-6** | `/controller` Inspector, Rules & Multi-Dashboards | **PASS** | Sidebar drag `276->356` / `316->388`, `34px` collapsed rails; malformed JSON import cleanly handled (`invalidJsonHandled: true`). |
| **L3-7** | `/lab` Splitter, MQTT, Blynk & Read-Only SQLite | **PASS** | Center split `754px -> 905px`, minimize `34px`; `PRAGMA writable_schema = ON` blocked cleanly in UI (`pragmaBlockedInUi: true`). |
| **L3-8** | `/lab` Calibration Plot & Trial-Error Circuit Breaker | **PASS** | Regression plot + axis labels verified; Circuit Breaker trips after 3 failed attempts and blocks attempt #4. |
| **L3-9** | Security Middleware, CORS & Path Traversal Sandbox | **PASS** | 401/403/204 preflight + path traversal `ok: False` verified in `pytest`. |
| **L3-10** | MCP Server (7 Resources, 23 Tools) & `stdio_server` | **PASS** | `stdio_server.py` `/mcp/` redirect bug fixed (`AUD-01`); `ruff` + `mypy` 0 errors. |
| **L3-11** | Serial Multiplexer, Port Normalization & Signal Capture | **PASS** | Auto-release/resume, flash-lock, `com12 -> \\.\COM12`, `HARDWARE_NOT_CONNECTED` / `TOOL_NOT_INSTALLED` verified. |
| **L3-12** | PlatformIO/esptool CLI (`shell=False`) & Context | **PASS** | All subprocess calls `shell=False`; terminal sandbox denies `cmd`/`powershell`. |
| **L3-13** | SQLite WAL, Outbox & Strict Read-Only SQL | **PASS** | Read-only URI + `PRAGMA query_only = ON` (`AUD-02`) verified on 4 injection/syntax edge cases. |
| **L3-14** | Calibration Math, Rules & Experiment Storage | **PASS** | `NaN`/non-numeric/duplicate-X/newline guardrails (`AUD-03`) verified in `pytest`. |
| **L3-15** | Knowledge Base (15 JSON + 7 Safety Rules) | **PASS** | `tests/validate_knowledge_base.py`: `15/15 PASS`, `0 errors`. |
| **L3-16** | Firmware (`MicronLink` C++ Lib & `diagnostic-bridge`) | **PASS** | Real `pio run` with `toolchain-xtensa-esp-elf @ 15.2.0` -> **`[SUCCESS]`** (RAM 8.2%, Flash 22.5%, 0 errors). |
