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
