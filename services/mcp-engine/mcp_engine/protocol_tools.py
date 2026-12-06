"""Embedded protocol utilities: CRC-8/16/32, Modbus-RTU frame builder/checker, IEEE-754 Float32."""

from __future__ import annotations

import re
import struct
import zlib
from typing import Any


def parse_payload_bytes(payload: str, input_format: str = "hex") -> bytes:
    """Parse hex string (e.g. '01 03 00 00 00 02' or '0x01,0x03') or ASCII text into raw bytes."""
    fmt = input_format.strip().lower()
    if fmt == "ascii":
        return payload.encode("utf-8")
    cleaned = re.sub(r"0x", "", payload, flags=re.IGNORECASE)
    cleaned = re.sub(r"[\s,;:\-]+", "", cleaned)
    if not cleaned:
        return b""
    if len(cleaned) % 2 != 0:
        raise ValueError("Hex input must have an even number of hex digits.")
    try:
        return bytes.fromhex(cleaned)
    except ValueError as exc:
        raise ValueError("Invalid hex characters in payload.") from exc


def crc8_maxim(data: bytes) -> int:
    """Dallas/Maxim 1-Wire CRC-8 (poly 0x31 reflected 0x8C, init 0x00)."""
    crc = 0x00
    for byte in data:
        crc ^= byte
        for _ in range(8):
            if crc & 0x01:
                crc = (crc >> 1) ^ 0x8C
            else:
                crc >>= 1
    return crc & 0xFF


def crc16_modbus(data: bytes) -> int:
    """Modbus-RTU CRC-16 (poly 0x8005 reflected 0xA001, init 0xFFFF)."""
    crc = 0xFFFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            if crc & 0x0001:
                crc = (crc >> 1) ^ 0xA001
            else:
                crc >>= 1
    return crc & 0xFFFF


def crc16_ccitt_false(data: bytes) -> int:
    """CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF, no final XOR)."""
    crc = 0xFFFF
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            if crc & 0x8000:
                crc = ((crc << 1) ^ 0x1021) & 0xFFFF
            else:
                crc = (crc << 1) & 0xFFFF
    return crc & 0xFFFF


def compute_checksums(payload: str, input_format: str = "hex") -> dict[str, Any]:
    """Compute common embedded CRCs and checksums over hex or ASCII payload."""
    try:
        raw = parse_payload_bytes(payload, input_format=input_format)
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}

    c8 = crc8_maxim(raw)
    c16_mb = crc16_modbus(raw)
    c16_ccitt = crc16_ccitt_false(raw)
    c32 = zlib.crc32(raw) & 0xFFFFFFFF
    xor8 = 0
    sum8 = 0
    for b in raw:
        xor8 ^= b
        sum8 = (sum8 + b) & 0xFF

    mb_lo = c16_mb & 0xFF
    mb_hi = (c16_mb >> 8) & 0xFF
    with_mb = raw + bytes([mb_lo, mb_hi])

    return {
        "ok": True,
        "byte_count": len(raw),
        "hex_bytes": " ".join(f"{b:02X}" for b in raw),
        "crc8_maxim": f"0x{c8:02X}",
        "crc16_modbus": f"0x{c16_mb:04X}",
        "crc16_modbus_le_bytes": f"{mb_lo:02X} {mb_hi:02X}",
        "frame_with_modbus_crc": " ".join(f"{b:02X}" for b in with_mb),
        "crc16_ccitt_false": f"0x{c16_ccitt:04X}",
        "crc32_ieee": f"0x{c32:08X}",
        "xor8": f"0x{xor8:02X}",
        "sum8": f"0x{sum8:02X}",
    }


def build_modbus_rtu_frame(
    slave_id: int,
    function_code: int,
    start_address: int,
    quantity_or_value: int,
) -> dict[str, Any]:
    """Build a standard 8-byte Modbus-RTU request frame (FC 0x01..0x06) with CRC-16 appended."""
    if not (0 <= slave_id <= 247):
        return {"ok": False, "error": "slave_id must be in 0..247."}
    if function_code not in {1, 2, 3, 4, 5, 6}:
        return {"ok": False, "error": "Supported function codes: 0x01, 0x02, 0x03, 0x04, 0x05, 0x06."}
    if not (0 <= start_address <= 0xFFFF) or not (0 <= quantity_or_value <= 0xFFFF):
        return {"ok": False, "error": "start_address and quantity_or_value must be 0..65535."}

    pdu = struct.pack(">BBHH", slave_id, function_code, start_address, quantity_or_value)
    crc = crc16_modbus(pdu)
    frame = pdu + struct.pack("<H", crc)
    hex_list = [f"{b:02X}" for b in frame]
    c_array = ", ".join(f"0x{b:02X}" for b in frame)
    return {
        "ok": True,
        "hex_frame": " ".join(hex_list),
        "c_array": f"const uint8_t modbus_tx[{len(frame)}] = {{ {c_array} }};",
        "crc16_hex": f"0x{crc:04X}",
        "byte_count": len(frame),
    }


def verify_modbus_rtu_frame(hex_frame: str) -> dict[str, Any]:
    """Verify CRC-16 of a raw Modbus-RTU hex frame and parse header fields."""
    try:
        raw = parse_payload_bytes(hex_frame, input_format="hex")
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}
    if len(raw) < 4:
        return {"ok": False, "error": "Modbus-RTU frame must be at least 4 bytes."}

    body = raw[:-2]
    rx_crc = struct.unpack("<H", raw[-2:])[0]
    calc_crc = crc16_modbus(body)
    valid = rx_crc == calc_crc
    fc = raw[1]
    is_exception = bool(fc & 0x80)
    registers: list[int] = []
    if not is_exception and fc in {3, 4} and len(body) >= 3:
        byte_cnt = body[2]
        reg_bytes = body[3 : 3 + byte_cnt]
        for i in range(0, len(reg_bytes) - 1, 2):
            registers.append(struct.unpack(">H", reg_bytes[i : i + 2])[0])

    return {
        "ok": True,
        "crc_valid": valid,
        "slave_id": raw[0],
        "function_code": f"0x{fc:02X}",
        "is_exception": is_exception,
        "received_crc": f"0x{rx_crc:04X}",
        "computed_crc": f"0x{calc_crc:04X}",
        "registers_u16": registers,
    }
