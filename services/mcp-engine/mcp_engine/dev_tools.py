"""Developer diagnostic tools: ESP32 Crash/Backtrace Decoder and Wiring C++ Sketch Generator."""

from __future__ import annotations

import os
import pathlib
import re
import shutil
import subprocess
from typing import Any

from mcp_engine.config import resolve_sandboxed_path
from mcp_engine.kb import KnowledgeBase

# ---- ESP32 Exception & Reset Reason Reference ----

EXCEPTION_GUIDANCE: dict[str, dict[str, Any]] = {
    "LoadProhibited": {
        "severity": "critical",
        "summary": "CPU tried to read from an invalid or NULL memory address.",
        "actions": [
            "EXCVADDR 0x00000000 (or < 0x100) usually means a NULL pointer or uninitialized object.",
            "Verify pointers returned by malloc/new, sensor.begin(), or array lookups before reading.",
            "Check array indices for out-of-bounds reads in loops or ISR handlers.",
        ],
    },
    "StoreProhibited": {
        "severity": "critical",
        "summary": "CPU tried to write to an invalid, NULL, or read-only flash memory address.",
        "actions": [
            "EXCVADDR indicates writing to NULL, an uninitialized buffer, or const flash memory.",
            "Ensure buffers passed to sprintf/snprintf/memcpy have sufficient size and valid pointers.",
        ],
    },
    "InstrFetchProhibited": {
        "severity": "critical",
        "summary": "CPU tried to execute code from an invalid address (corrupted function pointer or stack).",
        "actions": [
            "Check callbacks, function pointers, and virtual methods on destroyed objects.",
            "Look for stack buffer overflow overwriting the saved return address.",
        ],
    },
    "IllegalInstruction": {
        "severity": "critical",
        "summary": "CPU hit an invalid opcode (corrupted flash, stack overflow, or wrong chip build).",
        "actions": [
            "Confirm platformio.ini board target matches the physical chip (ESP32 vs ESP32-S3 vs ESP32-C3).",
            "Increase task stack size if executing deep call chains or large local arrays.",
        ],
    },
    "IntegerDivideByZero": {
        "severity": "critical",
        "summary": "Firmware executed an integer division or modulo operation with divisor 0.",
        "actions": [
            "Guard all `/` and `%` divisors (for example calibration span or sample count) against zero.",
        ],
    },
    "Load access fault": {
        "severity": "critical",
        "summary": "RISC-V CPU attempted to read from an inaccessible or unmapped memory address.",
        "actions": [
            "Check MTVAL/EXCVADDR for NULL pointer dereference or misaligned peripheral register access.",
            "Confirm peripheral clock is enabled before accessing hardware registers.",
        ],
    },
    "Store access fault": {
        "severity": "critical",
        "summary": "RISC-V CPU attempted to write to an inaccessible or read-only memory address.",
        "actions": [
            "Verify write target buffer is allocated in RAM and within bounds.",
        ],
    },
    "Interrupt wdt timeout": {
        "severity": "critical",
        "summary": "Interrupt Watchdog (IWDT) fired because interrupts were disabled or an ISR ran too long.",
        "actions": [
            "Never call Serial.print(), delay(), Wire/I2C, or heap allocation inside an ISR.",
            "Keep ISR minimal: set a volatile flag or xSemaphoreGiveFromISR and handle work in loop()/task.",
            "Ensure all ISRs and functions called from ISRs are marked with IRAM_ATTR.",
        ],
    },
    "Task watchdog": {
        "severity": "warning",
        "summary": "Task Watchdog (TWDT) triggered because loop() or a FreeRTOS task starved the IDLE task.",
        "actions": [
            "Add delay(1) or vTaskDelay(pdMS_TO_TICKS(1)) inside long-running loops.",
            "Avoid blocking waits without timeouts on I2C, SPI, Serial, or WiFi/HTTP sockets.",
        ],
    },
    "Cache disabled but cached memory region accessed": {
        "severity": "critical",
        "summary": "An ISR executed flash code while flash cache was disabled (e.g. during NVS write).",
        "actions": [
            "Add IRAM_ATTR to the interrupt handler and any helper function it invokes.",
            "Avoid floating-point math or std::string operations inside ISRs.",
        ],
    },
    "Stack canary watchpoint triggered": {
        "severity": "critical",
        "summary": "FreeRTOS stack overflow detected on a task stack.",
        "actions": [
            "Move large local arrays/buffers (e.g. char buf[2048]) to static/global or heap allocation.",
            "Increase stack size in xTaskCreate() or set CONFIG_ARDUINO_LOOP_STACK_SIZE in platformio.ini.",
        ],
    },
    "Brownout": {
        "severity": "critical",
        "summary": "Supply voltage dropped below the ESP32 brownout threshold (~2.43V).",
        "actions": [
            "Use a shorter, thicker USB data cable or a powered USB hub capable of >= 500mA.",
            "Move servos, relays, or motors to an external 5V power supply with common GND.",
            "Add a 100uF-470uF electrolytic + 100nF ceramic decoupling capacitor across the 5V/3.3V rail.",
        ],
    },
}

RESET_REASON_NOTES: dict[str, str] = {
    "POWERON_RST": "Normal power-on reset.",
    "SW_RESET": "Software reset of digital core (ESP.restart()).",
    "SW_CPU_RESET": "Software reset of CPU (often after panic reboot).",
    "OWDT_RESET": "Legacy watch dog reset digital core.",
    "DEEPSLEEP_RESET": "Wakeup from deep sleep.",
    "TG0WDT_SYS_RESET": "Timer Group 0 Watchdog reset (Task WDT).",
    "TG1WDT_SYS_RESET": "Timer Group 1 Watchdog reset (Interrupt WDT).",
    "RTCWDT_SYS_RESET": "RTC Watchdog reset (boot or flash stall).",
    "RTCWDT_CPU_RESET": "RTC Watchdog reset CPU.",
    "RTCWDT_BROWN_OUT_RESET": "Brownout reset due to unstable/insufficient supply voltage.",
    "BROWNOUT_RST": "Brownout reset due to supply voltage sag.",
    "INT_WDT_RST": "Interrupt Watchdog reset.",
    "TASK_WDT_RST": "Task Watchdog reset.",
}

_GURU_RE = re.compile(
    r"Guru Meditation Error:\s*Core\s+(\d+)\s+panic'ed\s*\(([^)]+)\)",
    re.IGNORECASE,
)
_RST_RE = re.compile(r"rst:0x([0-9a-fA-F]+)\s*\(([^)]+)\)", re.IGNORECASE)
_REG_PC_RE = re.compile(r"\b(?:PC|MEPC)\s*:\s*(0x[0-9a-fA-F]{6,8})\b")
_REG_EXCV_RE = re.compile(r"\b(?:EXCVADDR|MTVAL)\s*:\s*(0x[0-9a-fA-F]{6,8})\b")
_REG_A0_RE = re.compile(r"\b(?:A0|RA)\s*:\s*(0x[0-9a-fA-F]{6,8})\b")
_BACKTRACE_LINE_RE = re.compile(r"Backtrace:\s*([^\r\n]+)", re.IGNORECASE)
_PAIR_ADDR_RE = re.compile(r"(0x[0-9a-fA-F]{8})(?::0x[0-9a-fA-F]{8})?")
_CODE_ADDR_RE = re.compile(r"\b(0x4[0-2][0-9a-fA-F]{6})\b")


def _find_firmware_elf(
    workspace_root: pathlib.Path,
    project_path: str | None,
    env: str | None,
) -> pathlib.Path | None:
    """Locate `.pio/build/<env>/firmware.elf` inside sandboxed workspace."""
    if not project_path:
        return None
    try:
        proj_dir = resolve_sandboxed_path(workspace_root, project_path)
    except ValueError:
        return None
    pio_build = proj_dir / ".pio" / "build"
    if not pio_build.is_dir():
        return None
    if env:
        candidate = pio_build / env / "firmware.elf"
        if candidate.is_file():
            return candidate
    elves = sorted(
        pio_build.glob("*/firmware.elf"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    return elves[0] if elves else None


def _find_addr2line_binary(elf_path: pathlib.Path | None, env: str | None) -> pathlib.Path | None:
    """Find matching xtensa or riscv32 addr2line executable in PlatformIO packages or PATH."""
    target_hint = ((env or "") + " " + (elf_path.parent.name if elf_path else "")).lower()
    is_riscv = any(tag in target_hint for tag in ("c3", "c6", "h2", "p4", "riscv"))
    preferred_names = (
        ["riscv32-esp-elf-addr2line", "riscv32-esp-elf-addr2line.exe"]
        if is_riscv
        else [
            "xtensa-esp32-elf-addr2line",
            "xtensa-esp32-elf-addr2line.exe",
            "xtensa-esp32s3-elf-addr2line",
            "xtensa-esp32s3-elf-addr2line.exe",
            "xtensa-esp-elf-addr2line",
            "xtensa-esp-elf-addr2line.exe",
        ]
    )

    for name in preferred_names:
        found = shutil.which(name)
        if found:
            return pathlib.Path(found)

    pio_roots: list[pathlib.Path] = []
    if os.environ.get("PLATFORMIO_CORE_DIR"):
        pio_roots.append(pathlib.Path(os.environ["PLATFORMIO_CORE_DIR"]))
    pio_roots.append(pathlib.Path.home() / ".platformio")

    for root in pio_roots:
        pkg_dir = root / "packages"
        if not pkg_dir.is_dir():
            continue
        for name in preferred_names:
            for match in pkg_dir.glob(f"toolchain-*/bin/{name}"):
                if match.is_file():
                    return match
    return None


def _match_guidance(exception_name: str | None, raw_log: str) -> dict[str, Any]:
    """Match parsed exception or log text to deterministic troubleshooting guidance."""
    if exception_name:
        for key, info in EXCEPTION_GUIDANCE.items():
            if key.lower() in exception_name.lower():
                return info
    low = raw_log.lower()
    if "brownout detector was triggered" in low or "brownout" in low:
        return EXCEPTION_GUIDANCE["Brownout"]
    if "task watchdog got triggered" in low or "task_wdt" in low:
        return EXCEPTION_GUIDANCE["Task watchdog"]
    if "interrupt wdt" in low or "iwdt" in low:
        return EXCEPTION_GUIDANCE["Interrupt wdt timeout"]
    if "stack canary" in low or "stack smashing" in low:
        return EXCEPTION_GUIDANCE["Stack canary watchpoint triggered"]
    return {
        "severity": "info",
        "summary": "No standard ESP32 panic signature detected in the provided log.",
        "actions": [
            "Paste the full serial log including 'Guru Meditation Error', registers, and 'Backtrace:' line.",
        ],
    }


def decode_esp_crash(
    raw_log: str,
    workspace_root: pathlib.Path,
    project_path: str | None = None,
    env: str | None = None,
) -> dict[str, Any]:
    """Parse ESP32/ESP32-C3 crash logs and optionally resolve backtrace symbols via addr2line."""
    text = raw_log.strip()
    if not text:
        return {
            "ok": False,
            "detected": False,
            "error": "Crash log is empty. Paste serial output with a Guru Meditation Error or Backtrace.",
        }

    guru_match = _GURU_RE.search(text)
    core = int(guru_match.group(1)) if guru_match else None
    exception_name = guru_match.group(2).strip() if guru_match else None

    rst_match = _RST_RE.search(text)
    reset_code = f"0x{rst_match.group(1)}" if rst_match else None
    reset_reason = rst_match.group(2).strip() if rst_match else None
    reset_note = RESET_REASON_NOTES.get(reset_reason or "", "")

    pc_match = _REG_PC_RE.search(text)
    excv_match = _REG_EXCV_RE.search(text)
    a0_match = _REG_A0_RE.search(text)
    pc_addr = pc_match.group(1) if pc_match else None
    excv_addr = excv_match.group(1) if excv_match else None
    a0_addr = a0_match.group(1) if a0_match else None

    addresses: list[str] = []
    seen_addrs: set[str] = set()

    def _add_addr(addr: str) -> None:
        norm = addr.lower()
        if norm not in seen_addrs and len(addresses) < 32:
            seen_addrs.add(norm)
            addresses.append(addr)

    for bt_match in _BACKTRACE_LINE_RE.finditer(text):
        for pair in _PAIR_ADDR_RE.finditer(bt_match.group(1)):
            _add_addr(pair.group(1))

    if pc_addr:
        _add_addr(pc_addr)
    if a0_addr:
        _add_addr(a0_addr)

    if not addresses:
        for code_match in _CODE_ADDR_RE.finditer(text):
            _add_addr(code_match.group(1))

    low = text.lower()
    special_panic = any(
        token in low
        for token in (
            "brownout detector was triggered",
            "task watchdog got triggered",
            "interrupt wdt",
            "stack canary watchpoint",
            "abort() was called",
        )
    )
    detected = bool(guru_match or rst_match or addresses or special_panic)

    guidance = _match_guidance(exception_name, text)
    extra_notes: list[str] = []
    if excv_addr:
        try:
            excv_val = int(excv_addr, 16)
            if excv_val == 0:
                extra_notes.append("EXCVADDR is 0x00000000 -> direct NULL pointer dereference.")
            elif excv_val < 0x100:
                extra_notes.append(
                    f"EXCVADDR is {excv_addr} (offset < 0x100) -> likely struct/class member on NULL."
                )
        except ValueError:
            pass

    resolved_frames: list[dict[str, str]] = []
    addr2line_status = "NO_ADDRESSES"
    elf_rel_path: str | None = None
    tool_used: str | None = None

    if addresses:
        elf_path = _find_firmware_elf(workspace_root, project_path, env)
        if elf_path is None:
            addr2line_status = "ELF_NOT_FOUND"
        else:
            try:
                elf_rel_path = str(elf_path.relative_to(workspace_root.resolve())).replace("\\", "/")
            except ValueError:
                elf_rel_path = elf_path.name
            tool_bin = _find_addr2line_binary(elf_path, env)
            if tool_bin is None:
                addr2line_status = "TOOL_NOT_FOUND"
            else:
                tool_used = tool_bin.name
                try:
                    proc = subprocess.run(
                        [str(tool_bin), "-pfiaC", "-e", str(elf_path), *addresses],
                        capture_output=True,
                        text=True,
                        timeout=10,
                        shell=False,
                        check=False,
                    )
                    if proc.returncode == 0 and proc.stdout.strip():
                        addr2line_status = "RESOLVED"
                        for line in proc.stdout.splitlines():
                            stripped = line.strip()
                            if not stripped:
                                continue
                            # Format: 0x400d1234: setup() at src/main.cpp:42
                            m = re.match(r"^(0x[0-9a-fA-F]+):\s*(.+?)\s+at\s+(.+)$", stripped)
                            if m:
                                resolved_frames.append(
                                    {
                                        "address": m.group(1),
                                        "function": m.group(2),
                                        "location": m.group(3),
                                    }
                                )
                            else:
                                resolved_frames.append(
                                    {
                                        "address": "",
                                        "function": stripped,
                                        "location": "",
                                    }
                                )
                    else:
                        addr2line_status = "ADDR2LINE_ERROR"
                except (OSError, subprocess.TimeoutExpired):
                    addr2line_status = "ADDR2LINE_ERROR"

    return {
        "ok": True,
        "detected": detected,
        "core": core,
        "exception": exception_name
        or ("Brownout" if "brownout" in low else "TaskWatchdog" if "task watchdog" in low else None),
        "severity": guidance["severity"] if detected else "info",
        "summary": guidance["summary"] if detected else "No ESP32 crash signature detected.",
        "actions": guidance["actions"],
        "extra_notes": extra_notes,
        "reset_code": reset_code,
        "reset_reason": reset_reason,
        "reset_note": reset_note,
        "registers": {
            "PC": pc_addr,
            "EXCVADDR": excv_addr,
            "A0": a0_addr,
        },
        "backtrace_addresses": addresses,
        "addr2line_status": addr2line_status,
        "elf_path": elf_rel_path,
        "tool_used": tool_used,
        "resolved_frames": resolved_frames,
    }


# ---- C++ Wiring Sketch Generator ----

def _board_pin_to_cpp(pin_label: str) -> str:
    """Convert KB pin label (e.g. GPIO21, D4, A0) to valid Arduino/ESP32 C++ pin expression."""
    cleaned = pin_label.strip().upper()
    m_gpio = re.match(r"^GPIO(\d+)$", cleaned)
    if m_gpio:
        return m_gpio.group(1)
    m_d = re.match(r"^D(\d+)$", cleaned)
    if m_d:
        return m_d.group(1)
    if re.match(r"^A\d+$", cleaned):
        return cleaned
    digits = re.sub(r"[^0-9]", "", cleaned)
    return digits or "0"


def _safe_c_ident(name: str) -> str:
    return re.sub(r"[^A-Z0-9_]", "_", name.upper()).strip("_") or "DEV"


def generate_wiring_sketch(
    board_id: str,
    allocations: list[dict[str, Any]],
    kb: KnowledgeBase,
    include_micronlink: bool = True,
    workspace_root: pathlib.Path | None = None,
    project_path: str | None = None,
    write_to_project: bool = False,
) -> dict[str, Any]:
    """Generate a compile-ready C++ src/main.cpp sketch from verified Topology pin allocations."""
    board = kb.get_board(board_id)
    if board is None:
        return {"ok": False, "error": f"Board {board_id!r} not found in knowledge-base."}

    is_esp32 = "esp32" in board_id.lower()
    board_name = str(board.get("name", board_id))
    logic_v = float(board.get("logic_voltage_v", 3.3))

    has_i2c = any(str(a.get("protocol", "")).upper() == "I2C" for a in allocations)
    i2c_sda = next((str(a["sda"]) for a in allocations if a.get("sda")), None)
    i2c_scl = next((str(a["scl"]) for a in allocations if a.get("scl")), None)

    lib_deps: list[str] = []
    safety_notes: list[str] = []
    pin_map: list[dict[str, str]] = []
    pin_defines: list[str] = []
    setup_lines: list[str] = []
    loop_lines: list[str] = []
    helper_funcs: list[str] = []
    seen_helpers: set[str] = set()

    if has_i2c and i2c_sda and i2c_scl:
        sda_cpp = _board_pin_to_cpp(i2c_sda)
        scl_cpp = _board_pin_to_cpp(i2c_scl)
        pin_defines.append(f"constexpr int PIN_I2C_SDA = {sda_cpp}; // {i2c_sda}")
        pin_defines.append(f"constexpr int PIN_I2C_SCL = {scl_cpp}; // {i2c_scl}")
        if is_esp32:
            setup_lines.append("  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);")
        else:
            setup_lines.append("  Wire.begin();")
        setup_lines.append("  Wire.setClock(100000);")
        helper_funcs.append(
            "static bool probeI2C(uint8_t addr) {\n"
            "  Wire.beginTransmission(addr);\n"
            "  return Wire.endTransmission() == 0;\n"
            "}\n"
        )
        seen_helpers.add("i2c")

    for idx, alloc in enumerate(allocations):
        cid = str(alloc.get("component_id", "")).strip()
        if not cid:
            continue
        comp = kb.get_component(cid)
        ident = _safe_c_ident(cid)
        rec_lib = str(comp.get("recommended_library", "")) if comp else ""
        if rec_lib and rec_lib not in lib_deps:
            lib_deps.append(rec_lib)
        if comp and comp.get("wiring_notes"):
            note = f"{cid}: {comp['wiring_notes']}"
            if note not in safety_notes:
                safety_notes.append(note)

        proto = str(alloc.get("protocol", "")).upper()
        if proto == "I2C":
            addr = str(alloc.get("i2c_address") or (comp.get("default_i2c_address") if comp else "0x00"))
            pin_defines.append(f"constexpr uint8_t ADDR_{ident} = {addr};")
            sda_num = _board_pin_to_cpp(i2c_sda or "21")
            scl_num = _board_pin_to_cpp(i2c_scl or "22")
            pin_map.append(
                {
                    "component_id": cid,
                    "signal": f"I2C ({addr})",
                    "board_pin": f"{i2c_sda}/{i2c_scl}",
                    "arduino_pin": f"{sda_num}/{scl_num}",
                }
            )
            setup_lines.append(
                f'  Serial.printf("[INIT] {cid} @ 0x%02X: %s\\n", ADDR_{ident}, '
                f'probeI2C(ADDR_{ident}) ? "ACK_OK" : "NO_ACK");'
                if is_esp32
                else f'  Serial.print(F("[INIT] {cid}: ")); '
                f'Serial.println(probeI2C(ADDR_{ident}) ? F("ACK_OK") : F("NO_ACK"));'
            )
            if cid == "mpu6050":
                setup_lines.extend(
                    [
                        f"  if (probeI2C(ADDR_{ident})) {{",
                        f"    Wire.beginTransmission(ADDR_{ident});",
                        "    Wire.write(0x6B); // PWR_MGMT_1 wake up",
                        "    Wire.write(0x00);",
                        "    Wire.endTransmission();",
                        "  }",
                    ]
                )
                loop_lines.extend(
                    [
                        f"  if (probeI2C(ADDR_{ident})) {{",
                        f"    Wire.beginTransmission(ADDR_{ident});",
                        "    Wire.write(0x3B); // ACCEL_XOUT_H",
                        "    Wire.endTransmission(false);",
                        f"    if (Wire.requestFrom(static_cast<int>(ADDR_{ident}), 6) == 6) {{",
                        "      int16_t ax = (Wire.read() << 8) | Wire.read();",
                        "      int16_t ay = (Wire.read() << 8) | Wire.read();",
                        "      int16_t az = (Wire.read() << 8) | Wire.read();",
                        '      Serial.print(F("mpu6050_g="));',
                        "      Serial.print(ax / 16384.0f, 3); Serial.print(',');",
                        "      Serial.print(ay / 16384.0f, 3); Serial.print(',');",
                        "      Serial.println(az / 16384.0f, 3);",
                        "    }",
                        "  }",
                    ]
                )
            elif cid in {"ina219", "ina226"}:
                loop_lines.extend(
                    [
                        f"  if (probeI2C(ADDR_{ident})) {{",
                        f"    Wire.beginTransmission(ADDR_{ident});",
                        "    Wire.write(0x02); // Bus Voltage Register",
                        "    Wire.endTransmission(false);",
                        f"    if (Wire.requestFrom(static_cast<int>(ADDR_{ident}), 2) == 2) {{",
                        "      uint16_t rawBus = (Wire.read() << 8) | Wire.read();",
                        "      float busV = "
                        + ("(rawBus >> 3) * 0.004f;" if cid == "ina219" else "rawBus * 0.00125f;"),
                        f'      Serial.print(F("{cid}_bus_v=")); Serial.println(busV, 3);',
                        "    }",
                        "  }",
                    ]
                )
            else:
                loop_lines.append(
                    f'  Serial.print(F("{cid}_i2c_ack=")); '
                    f"Serial.println(probeI2C(ADDR_{ident}) ? 1 : 0);"
                )
        else:
            pins_list = [str(p) for p in alloc.get("pins", [])]
            if cid == "hc-sr04" and len(pins_list) >= 2:
                trig_cpp = _board_pin_to_cpp(pins_list[0])
                echo_cpp = _board_pin_to_cpp(pins_list[1])
                pin_defines.append(f"constexpr int PIN_HCSR04_TRIG = {trig_cpp}; // {pins_list[0]}")
                pin_defines.append(f"constexpr int PIN_HCSR04_ECHO = {echo_cpp}; // {pins_list[1]}")
                pin_map.append(
                    {
                        "component_id": cid,
                        "signal": "TRIG",
                        "board_pin": pins_list[0],
                        "arduino_pin": trig_cpp,
                    }
                )
                pin_map.append(
                    {
                        "component_id": cid,
                        "signal": "ECHO",
                        "board_pin": pins_list[1],
                        "arduino_pin": echo_cpp,
                    }
                )
                setup_lines.extend(
                    [
                        "  pinMode(PIN_HCSR04_TRIG, OUTPUT);",
                        "  pinMode(PIN_HCSR04_ECHO, INPUT);",
                        "  digitalWrite(PIN_HCSR04_TRIG, LOW);",
                    ]
                )
                if "hcsr04" not in seen_helpers:
                    helper_funcs.append(
                        "static float readUltrasonicCm(int trigPin, int echoPin) {\n"
                        "  digitalWrite(trigPin, LOW);\n"
                        "  delayMicroseconds(2);\n"
                        "  digitalWrite(trigPin, HIGH);\n"
                        "  delayMicroseconds(10);\n"
                        "  digitalWrite(trigPin, LOW);\n"
                        "  unsigned long dur = pulseIn(echoPin, HIGH, 25000UL);\n"
                        "  return dur == 0 ? -1.0f : (dur * 0.0343f) * 0.5f;\n"
                        "}\n"
                    )
                    seen_helpers.add("hcsr04")
                loop_lines.extend(
                    [
                        "  float distCm = readUltrasonicCm(PIN_HCSR04_TRIG, PIN_HCSR04_ECHO);",
                        '  Serial.print(F("hcsr04_cm=")); Serial.println(distCm, 1);',
                    ]
                )
            elif cid == "sg90-servo" and pins_list:
                pwm_cpp = _board_pin_to_cpp(pins_list[0])
                pin_defines.append(f"constexpr int PIN_SERVO_PWM = {pwm_cpp}; // {pins_list[0]}")
                pin_map.append(
                    {"component_id": cid, "signal": "PWM", "board_pin": pins_list[0], "arduino_pin": pwm_cpp}
                )
                setup_lines.append("  pinMode(PIN_SERVO_PWM, OUTPUT);")
                if "servo" not in seen_helpers:
                    helper_funcs.append(
                        "static void pulseServoAngle(int pin, int angleDeg) {\n"
                        "  int clamped = constrain(angleDeg, 0, 180);\n"
                        "  int pulseUs = map(clamped, 0, 180, 1000, 2000);\n"
                        "  digitalWrite(pin, HIGH);\n"
                        "  delayMicroseconds(pulseUs);\n"
                        "  digitalWrite(pin, LOW);\n"
                        "  delay(18); // ~50Hz servo frame\n"
                        "}\n"
                    )
                    seen_helpers.add("servo")
                loop_lines.extend(
                    [
                        "  static int servoPos = 90;",
                        "  pulseServoAngle(PIN_SERVO_PWM, servoPos);",
                        '  Serial.print(F("sg90_angle=")); Serial.println(servoPos);',
                    ]
                )
            elif cid == "relay-module-5v" and pins_list:
                rly_cpp = _board_pin_to_cpp(pins_list[0])
                pin_defines.append(f"constexpr int PIN_RELAY_IN = {rly_cpp}; // {pins_list[0]}")
                pin_map.append(
                    {"component_id": cid, "signal": "IN", "board_pin": pins_list[0], "arduino_pin": rly_cpp}
                )
                setup_lines.extend(
                    [
                        "  pinMode(PIN_RELAY_IN, OUTPUT);",
                        "  digitalWrite(PIN_RELAY_IN, HIGH); // Safe OFF state for active-low relay modules",
                    ]
                )
                loop_lines.append(
                    '  Serial.print(F("relay_state=")); Serial.println(digitalRead(PIN_RELAY_IN));'
                )
            elif cid == "ds18b20" and pins_list:
                dq_cpp = _board_pin_to_cpp(pins_list[0])
                pin_defines.append(
                    f"constexpr int PIN_DS18B20_DQ = {dq_cpp}; // {pins_list[0]} (4.7k pull-up)"
                )
                pin_map.append(
                    {
                        "component_id": cid,
                        "signal": "DQ (1-Wire)",
                        "board_pin": pins_list[0],
                        "arduino_pin": dq_cpp,
                    }
                )
                if "onewire_probe" not in seen_helpers:
                    helper_funcs.append(
                        "static bool probeOneWirePresence(int pin) {\n"
                        "  pinMode(pin, OUTPUT);\n"
                        "  digitalWrite(pin, LOW);\n"
                        "  delayMicroseconds(480);\n"
                        "  pinMode(pin, INPUT);\n"
                        "  delayMicroseconds(70);\n"
                        "  bool present = (digitalRead(pin) == LOW);\n"
                        "  delayMicroseconds(410);\n"
                        "  return present;\n"
                        "}\n"
                    )
                    seen_helpers.add("onewire_probe")
                setup_lines.append(
                    '  Serial.print(F("[INIT] ds18b20 1-Wire presence: ")); '
                    'Serial.println(probeOneWirePresence(PIN_DS18B20_DQ) ? F("DETECTED") : F("NOT_FOUND"));'
                )
                loop_lines.append(
                    '  Serial.print(F("ds18b20_present=")); '
                    "Serial.println(probeOneWirePresence(PIN_DS18B20_DQ) ? 1 : 0);"
                )
            elif pins_list:
                p_cpp = _board_pin_to_cpp(pins_list[0])
                const_name = f"PIN_{ident}_{idx}"
                pin_defines.append(f"constexpr int {const_name} = {p_cpp}; // {pins_list[0]}")
                pin_map.append(
                    {
                        "component_id": cid,
                        "signal": proto or "GPIO",
                        "board_pin": pins_list[0],
                        "arduino_pin": p_cpp,
                    }
                )
                setup_lines.append(f"  pinMode({const_name}, INPUT);")
                loop_lines.append(
                    f'  Serial.print(F("{cid}_raw=")); Serial.println(digitalRead({const_name}));'
                )

    lines: list[str] = [
        "// Auto-generated by micronApp Topology Sketch Generator",
        f"// Target Board : {board_name} ({board_id}, {logic_v}V logic)",
        f"// Components   : {', '.join(str(a.get('component_id', '')) for a in allocations) or 'none'}",
    ]
    for note in safety_notes:
        lines.append(f"// SAFETY NOTE  : {note}")
    lines.extend(["", "#include <Arduino.h>"])
    if has_i2c:
        lines.append("#include <Wire.h>")
    if include_micronlink:
        lines.extend(
            [
                "#if __has_include(<MicronLink.h>)",
                "#include <MicronLink.h>",
                "#define MICRONAPP_HAS_LINK 1",
                "#else",
                "#define MICRONAPP_HAS_LINK 0",
                "#endif",
            ]
        )

    lines.append("")
    if pin_defines:
        lines.append("// ---- Verified Pin & Bus Allocations ----")
        lines.extend(pin_defines)
        lines.append("")

    if helper_funcs:
        lines.extend(helper_funcs)

    lines.extend(
        [
            "void setup() {",
            "  Serial.begin(115200);",
            "  delay(250);",
            f'  Serial.println(F("[BOOT] micronApp Wiring Sketch ({board_id})"));',
        ]
    )
    if include_micronlink:
        lines.extend(
            [
                "#if MICRONAPP_HAS_LINK",
                f'  MicronLink.begin("{board_id}-node", Serial);',
                "#endif",
            ]
        )
    lines.extend(setup_lines)
    lines.extend(["}", "", "void loop() {"])
    if include_micronlink:
        lines.extend(
            [
                "#if MICRONAPP_HAS_LINK",
                "  MicronLink.loop();",
                "#endif",
            ]
        )
    if loop_lines:
        lines.extend(loop_lines)
    else:
        lines.append('  Serial.println(F("heartbeat=1"));')
    lines.extend(["  delay(1000);", "}", ""])

    code = "\n".join(lines)
    ini_snippet = (
        "lib_deps =\n" + "\n".join(f"    {dep}" for dep in lib_deps)
        if lib_deps
        else "; No external libraries required for baseline probe sketch."
    )

    written_path: str | None = None
    if write_to_project and workspace_root is not None and project_path:
        proj = resolve_sandboxed_path(workspace_root, project_path)
        target = resolve_sandboxed_path(proj, "src/main.cpp")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(code, encoding="utf-8")
        written_path = "src/main.cpp"

    return {
        "ok": True,
        "board_id": board_id,
        "code": code,
        "lib_deps": lib_deps,
        "platformio_ini_snippet": ini_snippet,
        "pin_map": pin_map,
        "safety_notes": safety_notes,
        "written_to_project": written_path,
    }


# ---- ESP32 Partition Table Parser / Validator & ELF Memory Analyzer ----

PARTITION_PRESET_CSVS: dict[str, str] = {
    "default": (
        "# Name,   Type, SubType, Offset,  Size, Flags\n"
        "nvs,      data, nvs,     0x9000,  0x5000,\n"
        "otadata,  data, ota,     0xe000,  0x2000,\n"
        "app0,     app,  ota_0,   0x10000, 0x140000,\n"
        "app1,     app,  ota_1,   0x150000,0x140000,\n"
        "spiffs,   data, spiffs,  0x290000,0x160000,\n"
        "coredump, data, coredump,0x3F0000,0x10000,\n"
    ),
    "min_spiffs": (
        "# Name,   Type, SubType, Offset,  Size, Flags\n"
        "nvs,      data, nvs,     0x9000,  0x5000,\n"
        "otadata,  data, ota,     0xe000,  0x2000,\n"
        "app0,     app,  ota_0,   0x10000, 0x1E0000,\n"
        "app1,     app,  ota_1,   0x1F0000,0x1E0000,\n"
        "spiffs,   data, spiffs,  0x3D0000,0x20000,\n"
        "coredump, data, coredump,0x3F0000,0x10000,\n"
    ),
    "huge_app": (
        "# Name,   Type, SubType, Offset,  Size, Flags\n"
        "nvs,      data, nvs,     0x9000,  0x5000,\n"
        "otadata,  data, ota,     0xe000,  0x2000,\n"
        "app0,     app,  ota_0,   0x10000, 0x300000,\n"
        "spiffs,   data, spiffs,  0x310000,0xE0000,\n"
        "coredump, data, coredump,0x3F0000,0x10000,\n"
    ),
    "no_ota": (
        "# Name,   Type, SubType, Offset,  Size, Flags\n"
        "nvs,      data, nvs,     0x9000,  0x5000,\n"
        "otadata,  data, ota,     0xe000,  0x2000,\n"
        "app0,     app,  ota_0,   0x10000, 0x200000,\n"
        "spiffs,   data, spiffs,  0x210000,0x1E0000,\n"
        "coredump, data, coredump,0x3F0000,0x10000,\n"
    ),
}


def _parse_part_int(raw: str) -> int:
    s = raw.strip()
    if not s:
        raise ValueError("empty size/offset")
    low = s.lower()
    if low.startswith("0x"):
        return int(low, 16)
    if low.endswith("k"):
        return int(low[:-1], 10) * 1024
    if low.endswith("m"):
        return int(low[:-1], 10) * 1024 * 1024
    return int(low, 10)


def _align_up(val: int, align: int) -> int:
    return ((val + align - 1) // align) * align


def parse_and_validate_partitions(csv_text: str, flash_size_mb: int = 4) -> dict[str, Any]:
    """Parse and validate ESP32 partitions.csv for alignment, overlaps, and flash capacity."""
    flash_mb = max(1, min(32, int(flash_size_mb)))
    flash_bytes = flash_mb * 1024 * 1024
    errors: list[str] = []
    warnings: list[str] = []
    entries: list[dict[str, Any]] = []
    seen_names: set[str] = set()
    cursor = 0x9000

    for lineno, raw_line in enumerate(csv_text.splitlines(), start=1):
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        cols = [c.strip() for c in stripped.split(",")]
        if len(cols) < 5:
            errors.append(f"Line {lineno}: expected at least 5 CSV columns (Name,Type,SubType,Offset,Size).")
            continue
        name, ptype, subtype, off_str, size_str = cols[:5]
        flags = cols[5] if len(cols) > 5 else ""
        if not name:
            errors.append(f"Line {lineno}: partition name is empty.")
            continue
        if name in seen_names:
            errors.append(f"Line {lineno}: duplicate partition name {name!r}.")
        seen_names.add(name)

        try:
            size = _parse_part_int(size_str)
            if size <= 0:
                raise ValueError("size must be > 0")
        except ValueError:
            errors.append(f"Line {lineno}: invalid size {size_str!r} for {name!r}.")
            continue

        is_app = ptype.lower() in {"app", "0x00", "0"}
        align_req = 0x10000 if is_app else 0x1000

        if off_str:
            try:
                offset = _parse_part_int(off_str)
            except ValueError:
                errors.append(f"Line {lineno}: invalid offset {off_str!r} for {name!r}.")
                continue
        else:
            offset = _align_up(cursor, align_req)

        if offset < 0x9000:
            errors.append(f"{name}: offset 0x{offset:X} overlaps bootloader/partition table (< 0x9000).")
        if offset % align_req != 0:
            errors.append(
                f"{name}: offset 0x{offset:X} is not aligned to 0x{align_req:X} "
                f"({'64KB app' if is_app else '4KB data'} requirement)."
            )
        if size % 0x1000 != 0:
            errors.append(f"{name}: size 0x{size:X} must be a multiple of 4KB (0x1000).")

        end = offset + size
        if end > flash_bytes:
            errors.append(
                f"{name}: end 0x{end:X} exceeds {flash_mb}MB flash limit (0x{flash_bytes:X})."
            )

        cursor = max(cursor, end)
        entries.append(
            {
                "name": name,
                "type": ptype,
                "subtype": subtype,
                "offset": offset,
                "offset_hex": f"0x{offset:X}",
                "size": size,
                "size_hex": f"0x{size:X}",
                "size_kb": round(size / 1024.0, 1),
                "end": end,
                "end_hex": f"0x{end:X}",
                "pct_of_flash": round((size / flash_bytes) * 100.0, 2),
                "flags": flags,
            }
        )

    # Check overlaps across sorted offset ranges
    sorted_entries = sorted(entries, key=lambda e: int(e["offset"]))
    for idx in range(1, len(sorted_entries)):
        prev = sorted_entries[idx - 1]
        curr = sorted_entries[idx]
        if int(curr["offset"]) < int(prev["end"]):
            errors.append(
                f"OVERLAP: {curr['name']} (0x{curr['offset']:X}) overlaps "
                f"{prev['name']} (ends 0x{prev['end']:X})."
            )

    subtypes = {str(e["subtype"]).lower() for e in entries}
    if entries and "nvs" not in subtypes:
        warnings.append("No NVS partition defined; WiFi/Preferences storage requires an nvs partition.")
    if ("ota_0" in subtypes or "ota_1" in subtypes) and "ota" not in subtypes:
        warnings.append("OTA app partition found without an otadata (subtype=ota) partition.")

    total_used = sum(int(e["size"]) for e in entries) + 0x9000
    free_bytes = max(0, flash_bytes - total_used)

    return {
        "ok": True,
        "valid": len(errors) == 0 and len(entries) > 0,
        "flash_size_mb": flash_mb,
        "flash_bytes": flash_bytes,
        "reserved_boot_bytes": 0x9000,
        "total_used_bytes": total_used,
        "free_bytes": free_bytes,
        "partitions": sorted_entries,
        "errors": errors,
        "warnings": warnings,
        "presets": list(PARTITION_PRESET_CSVS.keys()),
    }


def save_partition_table(
    workspace_root: pathlib.Path,
    project_path: str,
    csv_text: str,
    flash_size_mb: int = 4,
) -> dict[str, Any]:
    """Validate and save partitions.csv inside a sandboxed PlatformIO project."""
    parsed = parse_and_validate_partitions(csv_text, flash_size_mb=flash_size_mb)
    if not parsed["valid"]:
        return {
            "ok": False,
            "error": "Partition table has validation errors; refusing to write invalid partitions.csv.",
            "validation": parsed,
        }
    proj = resolve_sandboxed_path(workspace_root, project_path)
    target = resolve_sandboxed_path(proj, "partitions.csv")
    target.write_text(csv_text.strip() + "\n", encoding="utf-8")
    return {
        "ok": True,
        "written_path": "partitions.csv",
        "validation": parsed,
    }


def _find_toolchain_tool(
    tool_suffix: str, elf_path: pathlib.Path | None, env: str | None
) -> pathlib.Path | None:
    """Locate xtensa or riscv32 binutils tool (size, nm, addr2line) in PlatformIO packages or PATH."""
    target_hint = ((env or "") + " " + (elf_path.parent.name if elf_path else "")).lower()
    is_riscv = any(tag in target_hint for tag in ("c3", "c6", "h2", "p4", "riscv"))
    prefixes = (
        ["riscv32-esp-elf"]
        if is_riscv
        else ["xtensa-esp32-elf", "xtensa-esp32s3-elf", "xtensa-esp-elf"]
    )
    candidates: list[str] = []
    for pfx in prefixes:
        candidates.append(f"{pfx}-{tool_suffix}")
        candidates.append(f"{pfx}-{tool_suffix}.exe")

    for name in candidates:
        found = shutil.which(name)
        if found:
            return pathlib.Path(found)

    pio_roots: list[pathlib.Path] = []
    if os.environ.get("PLATFORMIO_CORE_DIR"):
        pio_roots.append(pathlib.Path(os.environ["PLATFORMIO_CORE_DIR"]))
    pio_roots.append(pathlib.Path.home() / ".platformio")

    for root in pio_roots:
        pkg_dir = root / "packages"
        if not pkg_dir.is_dir():
            continue
        for name in candidates:
            for match in pkg_dir.glob(f"toolchain-*/bin/{name}"):
                if match.is_file():
                    return match
    return None


def analyze_firmware_memory(
    workspace_root: pathlib.Path,
    project_path: str,
    env: str | None = None,
    flash_size_mb: int = 4,
) -> dict[str, Any]:
    """Inspect real compiled firmware.elf sections & top symbols plus project partitions.csv."""
    try:
        proj_dir = resolve_sandboxed_path(workspace_root, project_path)
    except (ValueError, PermissionError) as exc:
        return {"ok": False, "error": str(exc)}

    part_file = proj_dir / "partitions.csv"
    if part_file.is_file():
        part_csv = part_file.read_text(encoding="utf-8")
        part_source = "project"
    else:
        part_csv = PARTITION_PRESET_CSVS["default"]
        part_source = "default_preset"
    partitions = parse_and_validate_partitions(part_csv, flash_size_mb=flash_size_mb)

    elf_path = _find_firmware_elf(workspace_root, project_path, env)
    if elf_path is None:
        return {
            "ok": True,
            "elf_status": "ELF_NOT_FOUND",
            "elf_path": None,
            "sections": [],
            "top_symbols": [],
            "summary": None,
            "partition_source": part_source,
            "partition_csv": part_csv,
            "partitions": partitions,
        }

    try:
        elf_rel = str(elf_path.relative_to(workspace_root.resolve())).replace("\\", "/")
    except ValueError:
        elf_rel = elf_path.name

    size_bin = _find_toolchain_tool("size", elf_path, env)
    nm_bin = _find_toolchain_tool("nm", elf_path, env)
    if size_bin is None:
        return {
            "ok": True,
            "elf_status": "TOOL_NOT_FOUND",
            "elf_path": elf_rel,
            "sections": [],
            "top_symbols": [],
            "summary": None,
            "partition_source": part_source,
            "partition_csv": part_csv,
            "partitions": partitions,
        }

    sections: list[dict[str, Any]] = []
    flash_total = 0
    ram_total = 0
    try:
        proc_sz = subprocess.run(
            [str(size_bin), "-A", str(elf_path)],
            capture_output=True,
            text=True,
            timeout=10,
            shell=False,
            check=False,
        )
        if proc_sz.returncode == 0:
            for line in proc_sz.stdout.splitlines():
                m = re.match(r"^(\.[A-Za-z0-9_.-]+)\s+(\d+)\s+(\d+)$", line.strip())
                if not m:
                    continue
                sec_name = m.group(1)
                sec_size = int(m.group(2))
                sec_addr = int(m.group(3))
                if sec_size == 0 or sec_name.startswith(".debug") or sec_name in {".comment", ".xt.prop"}:
                    continue
                low = sec_name.lower()
                region = "other"
                if "flash" in low or low in {".text", ".rodata"}:
                    region = "flash"
                    flash_total += sec_size
                elif "dram" in low or "bss" in low or "data" in low:
                    region = "ram"
                    ram_total += sec_size
                elif "iram" in low or "rtc" in low:
                    region = "iram"
                    ram_total += sec_size
                    flash_total += sec_size
                sections.append(
                    {
                        "name": sec_name,
                        "size_bytes": sec_size,
                        "size_kb": round(sec_size / 1024.0, 2),
                        "addr_hex": f"0x{sec_addr:X}",
                        "region": region,
                    }
                )
    except (OSError, subprocess.TimeoutExpired):
        pass

    sections.sort(key=lambda s: int(s["size_bytes"]), reverse=True)

    top_symbols: list[dict[str, Any]] = []
    if nm_bin is not None:
        try:
            proc_nm = subprocess.run(
                [str(nm_bin), "-C", "-S", "--size-sort", "-r", "-t", "d", str(elf_path)],
                capture_output=True,
                text=True,
                timeout=12,
                shell=False,
                check=False,
            )
            if proc_nm.returncode == 0:
                kind_map = {
                    "t": "Flash Code",
                    "T": "Flash Code",
                    "r": "Flash Rodata",
                    "R": "Flash Rodata",
                    "d": "RAM Data",
                    "D": "RAM Data",
                    "b": "RAM BSS",
                    "B": "RAM BSS",
                    "w": "Weak Code",
                    "W": "Weak Code",
                }
                for line in proc_nm.stdout.splitlines():
                    parts = line.strip().split(None, 3)
                    if len(parts) < 4:
                        continue
                    try:
                        sym_size = int(parts[1])
                    except ValueError:
                        continue
                    max_sane = max(flash_total, ram_total, 4 * 1024 * 1024)
                    if sym_size <= 0 or sym_size > max_sane:
                        continue
                    sym_type = parts[2]
                    sym_name = parts[3]
                    if sym_name.endswith("_length") or sym_name.startswith("_heap_"):
                        continue
                    top_symbols.append(
                        {
                            "symbol": sym_name[:120],
                            "type": sym_type,
                            "region": kind_map.get(sym_type, "Other"),
                            "size_bytes": sym_size,
                            "size_kb": round(sym_size / 1024.0, 2),
                        }
                    )
                    if len(top_symbols) >= 25:
                        break
        except (OSError, subprocess.TimeoutExpired):
            pass

    app_part = next(
        (p for p in partitions["partitions"] if str(p["type"]).lower() == "app"),
        None,
    )
    app_limit = int(app_part["size"]) if app_part else 1310720
    return {
        "ok": True,
        "elf_status": "OK",
        "elf_path": elf_rel,
        "tool_used": size_bin.name,
        "summary": {
            "flash_bytes": flash_total,
            "flash_kb": round(flash_total / 1024.0, 1),
            "app_partition_bytes": app_limit,
            "flash_pct": round((flash_total / app_limit) * 100.0, 1) if app_limit > 0 else 0.0,
            "ram_bytes": ram_total,
            "ram_kb": round(ram_total / 1024.0, 1),
        },
        "sections": sections[:16],
        "top_symbols": top_symbols,
        "partition_source": part_source,
        "partition_csv": part_csv,
        "partitions": partitions,
    }


# ---- Secret-Sanitized Diagnostics & Support Bundle Exporter ----

_SECRET_REDACT_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"Bearer\s+[A-Za-z0-9._\-]{8,}", re.IGNORECASE), "Bearer <REDACTED>"),
    (re.compile(r"(token\s*[:=]\s*)[A-Za-z0-9._\-]{12,}", re.IGNORECASE), r"\1<REDACTED>"),
    (re.compile(r"(ghp_|AIza|sk-ant-|sk-)[A-Za-z0-9_\-]{8,}"), "<REDACTED_KEY>"),
    (re.compile(r"[A-Za-z]:\\Users\\[^\\/\s\"']+"), "<USER_HOME>"),
    (re.compile(r"/Users/[^/\s\"']+"), "<USER_HOME>"),
    (re.compile(r"/home/[^/\s\"']+"), "<USER_HOME>"),
]


def sanitize_diagnostic_text(text: str) -> str:
    """Strip tokens, API keys, and local OS usernames from diagnostic exports."""
    out = text
    for pat, repl in _SECRET_REDACT_PATTERNS:
        out = pat.sub(repl, out)
    return out


def build_diagnostics_bundle(
    *,
    engine_version: str,
    workspace_root: pathlib.Path,
    project_path: str,
    env: str | None,
    board_id: str,
    kb: KnowledgeBase,
    devices: list[dict[str, Any]],
    telemetry: dict[str, Any],
    tables: list[dict[str, Any]],
    calibrations_count: int,
    rules_count: int,
    macros_count: int,
    serial_tail: list[str],
) -> dict[str, Any]:
    """Build a secret-sanitized Markdown + JSON engineering diagnostics bundle."""
    import platform
    import sys
    from datetime import UTC, datetime

    mem = analyze_firmware_memory(
        workspace_root=workspace_root,
        project_path=project_path,
        env=env,
    )
    now_iso = datetime.now(UTC).isoformat()
    safe_tail = [sanitize_diagnostic_text(line) for line in serial_tail[-30:]]
    boards_list = kb.list_boards()
    comps_list = kb.list_components()

    md_lines: list[str] = [
        f"# micronApp Diagnostics Bundle (`v{engine_version}`)",
        "",
        f"- **Generated (UTC)**: `{now_iso}`",
        f"- **Runtime**: Python `{sys.version.split()[0]}` on `{platform.system()} {platform.release()}`",
        f"- **Active Project**: `{sanitize_diagnostic_text(project_path)}` (env: `{env or 'auto'}`)",
        f"- **Target Board**: `{board_id}`",
        f"- **Knowledge Base**: `{len(boards_list)}` boards, `{len(comps_list)}` components",
        "",
        "## Connected Devices",
    ]
    if devices:
        for d in devices:
            md_lines.append(
                f"- `{d.get('port')}` — {d.get('detected_board', 'unknown')} "
                f"(role: `{d.get('role', 'unknown')}`, open: `{d.get('is_open', False)}`)"
            )
    else:
        md_lines.append("- None detected (`0` ports)")

    md_lines.extend(
        [
            "",
            "## Electrical Diagnostic Bridge",
            f"- Status: `{telemetry.get('status', 'HARDWARE_NOT_CONNECTED')}`",
        ]
    )
    if telemetry.get("status") == "OK":
        md_lines.append(
            f"- Bus: `{telemetry.get('bus_v')} V` | Current: `{telemetry.get('current_ma')} mA` "
            f"| Power: `{telemetry.get('power_mw')} mW`"
        )

    md_lines.extend(["", "## Firmware ELF & Partition Summary"])
    md_lines.append(f"- ELF Status: `{mem.get('elf_status', 'UNKNOWN')}`")
    if mem.get("summary"):
        s = mem["summary"]
        md_lines.append(
            f"- Flash: `{s['flash_kb']} KB` (`{s['flash_pct']}%` of app0) | Static RAM: `{s['ram_kb']} KB`"
        )
    part_info = mem.get("partitions") or {}
    md_lines.append(
        f"- Partitions (`{mem.get('partition_source', 'unknown')}`): "
        f"valid=`{part_info.get('valid', False)}`, count=`{len(part_info.get('partitions', []))}`"
    )

    md_lines.extend(
        [
            "",
            "## Local SQLite State",
            f"- Calibration Profiles: `{calibrations_count}` | Automation Rules: `{rules_count}` "
            f"| Serial Macros: `{macros_count}`",
        ]
    )
    for t in tables:
        md_lines.append(f"- `{t['table']}`: `{t['rows']}` rows")

    md_lines.extend(["", "## Recent Sanitized Serial Tail (last 30 lines)"])
    if safe_tail:
        md_lines.append("```text")
        md_lines.extend(safe_tail)
        md_lines.append("```")
    else:
        md_lines.append("_No buffered serial lines._")

    markdown = sanitize_diagnostic_text("\n".join(md_lines) + "\n")
    return {
        "ok": True,
        "generated_at": now_iso,
        "engine_version": engine_version,
        "sanitized": True,
        "kb_counts": {"boards": len(boards_list), "components": len(comps_list)},
        "elf_status": mem.get("elf_status"),
        "partitions_valid": bool(part_info.get("valid", False)),
        "markdown": markdown,
    }
