"""Knowledge Base loader, Electrical Safety Guardrail, Pin Allocator, and Diagnostic Rule Engine."""

from __future__ import annotations

import json
import pathlib
import re
from typing import Any


class KnowledgeBase:
    """Loads verified JSON specs from knowledge-base/ (Zero-Guessing Pinout)."""

    def __init__(self, kb_root: pathlib.Path) -> None:
        self.kb_root = kb_root.resolve()

    def get_board(self, board_id: str) -> dict[str, Any] | None:
        path = self.kb_root / "boards" / f"{board_id}.json"
        if not path.is_file():
            return None
        return json.loads(path.read_text(encoding="utf-8"))

    def list_boards(self) -> list[str]:
        boards_dir = self.kb_root / "boards"
        if not boards_dir.is_dir():
            return []
        return sorted(p.stem for p in boards_dir.glob("*.json"))

    def get_component(self, component_id: str) -> dict[str, Any] | None:
        path = self.kb_root / "components" / f"{component_id}.json"
        if not path.is_file():
            return None
        return json.loads(path.read_text(encoding="utf-8"))

    def list_components(self) -> list[str]:
        comp_dir = self.kb_root / "components"
        if not comp_dir.is_dir():
            return []
        return sorted(p.stem for p in comp_dir.glob("*.json"))

    def get_usb_ids(self) -> list[dict[str, Any]]:
        path = self.kb_root / "diagnostics" / "usb-ids.json"
        if not path.is_file():
            return []
        data = json.loads(path.read_text(encoding="utf-8"))
        return list(data.get("entries", []))

    def get_error_patterns(self) -> list[dict[str, Any]]:
        path = self.kb_root / "diagnostics" / "error-patterns.json"
        if not path.is_file():
            return []
        data = json.loads(path.read_text(encoding="utf-8"))
        return list(data.get("patterns", []))

    def detect_board_by_vid_pid(self, vid: int | None, pid: int | None) -> list[str]:
        if vid is None or pid is None:
            return []
        vid_hex = f"0x{vid:04x}"
        pid_hex = f"0x{pid:04x}"
        for entry in self.get_usb_ids():
            if entry.get("vid", "").lower() == vid_hex and entry.get("pid", "").lower() == pid_hex:
                return list(entry.get("candidate_boards", []))
        return []

    def validate_wiring_plan(
        self,
        board_id: str,
        connections: list[dict[str, Any]],
        wifi_enabled: bool = True,
    ) -> dict[str, Any]:
        """Run all 7 deterministic Electrical Safety Guardrail checks."""
        board = self.get_board(board_id)
        if board is None:
            return {
                "valid": False,
                "hazards": [
                    f"Board {board_id!r} tidak ditemukan di knowledge-base lokal. "
                    "Verifikasi datasheet resmi diperlukan sebelum merekomendasikan wiring."
                ],
                "warnings": [],
                "total_estimated_ma": 0.0,
                "recommended_alternatives": [],
            }

        hazards: list[str] = []
        warnings: list[str] = []
        alternatives: list[str] = []
        pins_spec: dict[str, dict[str, Any]] = board.get("pins", {})
        board_logic_v = float(board["logic_voltage_v"])
        five_v_tolerant = bool(board.get("five_v_tolerant", board_logic_v >= 5.0))
        adc2_wifi_conflict = bool(board.get("adc2_wifi_conflict", False))
        usb_limit_ma = float(board.get("usb_current_limit_ma", 500.0))

        used_pins: dict[str, str] = {}
        i2c_addresses: dict[str, str] = {}
        total_ma = 80.0  # Baseline MCU idle/active allowance
        seen_components: set[str] = set()
        has_gnd = False

        safe_pins = [
            name
            for name, meta in pins_spec.items()
            if meta.get("safe_general_use") and not meta.get("input_only") and not meta.get("strapping")
        ]

        for conn in connections:
            pin_name = str(conn.get("pin", "")).strip()
            direction = str(conn.get("direction", "io")).lower()
            signal_v = conn.get("signal_voltage_v")
            comp_id = conn.get("component_id")
            function_req = str(conn.get("function", "")).upper()

            if pin_name.upper() == "GND" or bool(conn.get("common_gnd")):
                has_gnd = True
                if pin_name.upper() == "GND":
                    continue

            if pin_name not in pins_spec:
                hazards.append(f"Pin {pin_name!r} tidak ada pada board {board_id!r}.")
                continue

            pin_meta = pins_spec[pin_name]
            pin_funcs = [str(f).upper() for f in pin_meta.get("functions", [])]

            # Check duplicate pin usage (except shared buses like I2C/power)
            is_shared_bus = any(f.startswith(("I2C_", "POWER_", "GROUND")) for f in pin_funcs)
            if pin_name in used_pins and not is_shared_bus:
                hazards.append(
                    f"Konflik pin: {pin_name} dipakai ganda oleh "
                    f"{used_pins[pin_name]!r} dan {comp_id or 'device'!r}."
                )
            else:
                used_pins[pin_name] = str(comp_id or "device")

            # 1. Logic voltage level check (3.3V vs 5V)
            if signal_v is not None and float(signal_v) > board_logic_v + 0.3 and not five_v_tolerant:
                hazards.append(
                    f"ELECTRICAL_HAZARD: Sinyal {signal_v}V ke {pin_name} melebihi batas logika "
                    f"{board_logic_v}V pada {board_id}. Gunakan logic level shifter atau voltage divider."
                )

            # 2. Input-only pin check
            if pin_meta.get("input_only") and direction in {"output", "out", "pwm"}:
                hazards.append(
                    f"ELECTRICAL_HAZARD: {pin_name} adalah pin INPUT_ONLY pada {board_id} "
                    "dan tidak dapat digunakan sebagai OUTPUT."
                )
                if safe_pins:
                    alternatives.append(
                        f"Ganti {pin_name} dengan pin output aman: {', '.join(safe_pins[:4])}"
                    )

            # 3. Strapping pin check
            if pin_meta.get("strapping"):
                warnings.append(
                    f"STRAPPING_PIN: {pin_name} adalah strapping pin boot pada {board_id} "
                    f"({pin_meta.get('note', 'berisiko gagal boot/flash')})."
                )
                if safe_pins:
                    alternatives.append(f"Pertimbangkan memindahkan dari {pin_name} ke {safe_pins[0]}")

            # 4. ADC2 + WiFi conflict
            if wifi_enabled and adc2_wifi_conflict and "ADC2" in pin_funcs and function_req == "ADC":
                hazards.append(
                    f"ADC2_WIFI_CONFLICT: {pin_name} berada di ADC2 dan tidak dapat "
                    "membaca analog saat WiFi aktif."
                )
                adc1_pins = [n for n, m in pins_spec.items() if "ADC1" in m.get("functions", [])]
                if adc1_pins:
                    alternatives.append(
                        f"Gunakan pin ADC1 untuk pembacaan analog: {', '.join(adc1_pins[:4])}"
                    )

            # Component-level checks (5. Current budget, 6. I2C collision, 7. Inductive load / level shifter)
            if comp_id:
                comp = self.get_component(str(comp_id))
                if comp is None:
                    warnings.append(f"Komponen {comp_id!r} belum terdaftar di knowledge-base/components/.")
                else:
                    comp_key = str(conn.get("instance_id") or comp_id)
                    if comp_key not in seen_components:
                        seen_components.add(comp_key)
                        total_ma += float(comp.get("peak_current_ma", comp.get("typical_current_ma", 0.0)))

                        needs_shifter = (
                            comp.get("requires_level_shifter_for_3v3")
                            and board_logic_v <= 3.3
                            and not conn.get("has_level_shifter")
                        )
                        if needs_shifter:
                            hazards.append(
                                f"ELECTRICAL_HAZARD: {comp_id} mengeluarkan sinyal 5V ke board "
                                f"3.3V ({board_id}) tanpa logic level shifter / voltage divider."
                            )

                        if comp.get("inductive_load") and not conn.get("has_driver_and_flyback"):
                            warnings.append(
                                f"INDUCTIVE_LOAD: {comp_id} adalah beban induktif; pastikan ada "
                                "driver transistor/optocoupler, flyback diode, dan suplai eksternal."
                            )

                        i2c_addr = str(conn.get("i2c_address") or comp.get("default_i2c_address") or "")
                        if i2c_addr:
                            if i2c_addr in i2c_addresses and i2c_addresses[i2c_addr] != comp_key:
                                hazards.append(
                                    f"I2C_ADDRESS_CONFLICT: Alamat {i2c_addr} bentrok antara "
                                    f"{i2c_addresses[i2c_addr]!r} dan {comp_key!r}."
                                )
                            else:
                                i2c_addresses[i2c_addr] = comp_key

        # 5. Total current budget check
        if total_ma > usb_limit_ma:
            hazards.append(
                f"OVERCURRENT_BUDGET: Estimasi arus puncak ({total_ma:.1f}mA) melebihi batas suplai USB "
                f"({usb_limit_ma:.1f}mA). Gunakan catu daya eksternal dengan common GND."
            )

        # 7b. Common GND reminder
        if connections and not has_gnd:
            warnings.append("COMMON_GND: Pastikan semua modul berbagi jalur GND yang sama dengan board MCU.")

        return {
            "valid": len(hazards) == 0,
            "hazards": hazards,
            "warnings": warnings,
            "total_estimated_ma": round(total_ma, 2),
            "recommended_alternatives": alternatives,
        }

    def recommend_components_and_pins(self, board_id: str, component_ids: list[str]) -> dict[str, Any]:
        """Deterministically allocate conflict-free pins for components using knowledge-base."""
        board = self.get_board(board_id)
        if board is None:
            return {"ok": False, "error": f"Board {board_id!r} tidak ditemukan di knowledge-base."}

        pins_spec: dict[str, dict[str, Any]] = board.get("pins", {})
        safe_gpio = [
            p
            for p, m in pins_spec.items()
            if m.get("safe_general_use") and not m.get("strapping") and not m.get("input_only")
        ]
        i2c_sda = next((p for p, m in pins_spec.items() if "I2C_SDA" in m.get("functions", [])), None)
        i2c_scl = next((p for p, m in pins_spec.items() if "I2C_SCL" in m.get("functions", [])), None)

        used: set[str] = set()
        allocations: list[dict[str, Any]] = []
        notes: list[str] = []

        for cid in component_ids:
            comp = self.get_component(cid)
            if comp is None:
                notes.append(f"Komponen {cid!r} tidak ditemukan di knowledge-base/components/.")
                continue
            proto = str(comp.get("protocol", "")).upper()
            if "I2C" in proto and i2c_sda and i2c_scl:
                default_addr = comp.get("default_i2c_address")
                alt_addrs = [str(a) for a in comp.get("alternate_i2c_addresses", []) if a]
                avail_addrs: list[str] = []
                if default_addr:
                    avail_addrs.append(str(default_addr))
                for alt in alt_addrs:
                    if alt not in avail_addrs:
                        avail_addrs.append(alt)
                allocations.append(
                    {
                        "component_id": cid,
                        "protocol": "I2C",
                        "sda": i2c_sda,
                        "scl": i2c_scl,
                        "i2c_address": default_addr,
                        "available_i2c_addresses": avail_addrs,
                    }
                )
                used.update({i2c_sda, i2c_scl})
            else:
                free = [p for p in safe_gpio if p not in used]
                needed = 2 if "TRIG" in comp.get("pins", []) else 1
                chosen = free[:needed]
                used.update(chosen)
                allocations.append({"component_id": cid, "protocol": comp.get("protocol"), "pins": chosen})
                if comp.get("requires_level_shifter_for_3v3") and float(board["logic_voltage_v"]) <= 3.3:
                    notes.append(f"{cid}: Wajib logic level shifter / voltage divider untuk board 3.3V.")

        return {"ok": True, "board_id": board_id, "allocations": allocations, "notes": notes}

    def diagnose_circuit(
        self,
        serial_lines: list[str],
        telemetry: dict[str, Any] | None = None,
        compiler_log: str = "",
    ) -> dict[str, Any]:
        """Match real serial/compiler logs and telemetry against error-patterns.json."""
        patterns = self.get_error_patterns()
        findings: list[dict[str, Any]] = []
        combined_serial = "\n".join(serial_lines)

        for pat in patterns:
            src = pat.get("source")
            regex = str(pat.get("match_regex", ""))
            matched = False
            if src == "serial" and regex and re.search(regex, combined_serial, re.IGNORECASE):
                matched = True
            elif src in {"compiler", "esptool"} and regex and re.search(regex, compiler_log, re.IGNORECASE):
                matched = True
            elif src == "telemetry" and telemetry and telemetry.get("status") == "OK":
                pid = pat.get("pattern_id")
                current = telemetry.get("current_ma")
                i2c_scan = telemetry.get("i2c_scan")
                if pid == "OVERCURRENT_USB_LIMIT" and isinstance(current, (int, float)) and current > 500:
                    matched = True
                elif pid == "I2C_DEVICE_NOT_FOUND" and isinstance(i2c_scan, list) and len(i2c_scan) == 0:
                    matched = True

            if matched:
                findings.append(
                    {
                        "pattern_id": pat["pattern_id"],
                        "severity": pat["severity"],
                        "diagnosis": pat["diagnosis"],
                        "recommended_actions": pat["recommended_actions"],
                    }
                )

        return {
            "findings_count": len(findings),
            "findings": findings,
            "telemetry_status": telemetry.get("status") if telemetry else "HARDWARE_NOT_CONNECTED",
        }
