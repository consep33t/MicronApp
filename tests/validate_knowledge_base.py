"""Automated Layer 1 QA validator for micronApp Knowledge Base JSON files.

Validates every board, component, USB-ID, and error-pattern JSON against
knowledge-base/schemas/*.json (Draft 2020-12 subset: required, additionalProperties,
types, enums, regex patterns, minItems/maxItems, exclusiveMinimum/minimum, nested objects).
"""

from __future__ import annotations

import json
import pathlib
import re
import sys
from typing import Any

ROOT = pathlib.Path(__file__).resolve().parent.parent
KB = ROOT / "knowledge-base"
SCHEMAS = KB / "schemas"


def check_type(val: Any, expected: str) -> bool:
    if expected == "object":
        return isinstance(val, dict)
    if expected == "array":
        return isinstance(val, list)
    if expected == "string":
        return isinstance(val, str)
    if expected == "boolean":
        return isinstance(val, bool)
    if expected == "integer":
        return isinstance(val, int) and not isinstance(val, bool)
    if expected == "number":
        return isinstance(val, (int, float)) and not isinstance(val, bool)
    return True


def validate_node(val: Any, schema: dict[str, Any], path: str, errors: list[str]) -> None:
    expected_type = schema.get("type")
    if expected_type and not check_type(val, expected_type):
        errors.append(f"{path}: expected type '{expected_type}', got {type(val).__name__}")
        return

    if "enum" in schema and val not in schema["enum"]:
        errors.append(f"{path}: value {val!r} not in enum {schema['enum']}")

    if isinstance(val, str):
        if "minLength" in schema and len(val) < schema["minLength"]:
            errors.append(f"{path}: string shorter than minLength {schema['minLength']}")
        if "pattern" in schema and not re.search(schema["pattern"], val):
            errors.append(f"{path}: string {val!r} does not match pattern {schema['pattern']!r}")
        if schema.get("format") == "uri" and not re.match(r"^https?://\S+$", val):
            errors.append(f"{path}: invalid URI {val!r}")

    if isinstance(val, (int, float)) and not isinstance(val, bool):
        if "minimum" in schema and val < schema["minimum"]:
            errors.append(f"{path}: {val} < minimum {schema['minimum']}")
        if "exclusiveMinimum" in schema and val <= schema["exclusiveMinimum"]:
            errors.append(f"{path}: {val} <= exclusiveMinimum {schema['exclusiveMinimum']}")

    if isinstance(val, list):
        if "minItems" in schema and len(val) < schema["minItems"]:
            errors.append(f"{path}: len {len(val)} < minItems {schema['minItems']}")
        if "maxItems" in schema and len(val) > schema["maxItems"]:
            errors.append(f"{path}: len {len(val)} > maxItems {schema['maxItems']}")
        item_schema = schema.get("items")
        if isinstance(item_schema, dict):
            for idx, item in enumerate(val):
                validate_node(item, item_schema, f"{path}[{idx}]", errors)

    if isinstance(val, dict):
        if "minProperties" in schema and len(val) < schema["minProperties"]:
            errors.append(f"{path}: len {len(val)} < minProperties {schema['minProperties']}")
        props = schema.get("properties", {})
        for req in schema.get("required", []):
            if req not in val:
                errors.append(f"{path}: missing required field '{req}'")
        add_props = schema.get("additionalProperties", True)
        for k, v in val.items():
            if k in props:
                validate_node(v, props[k], f"{path}.{k}", errors)
            elif add_props is False:
                errors.append(f"{path}: unexpected additional property '{k}'")
            elif isinstance(add_props, dict):
                validate_node(v, add_props, f"{path}.{k}", errors)


def main() -> int:
    targets: list[tuple[pathlib.Path, pathlib.Path]] = []
    for p in sorted((KB / "boards").glob("*.json")):
        targets.append((p, SCHEMAS / "board.schema.json"))
    for p in sorted((KB / "components").glob("*.json")):
        targets.append((p, SCHEMAS / "component.schema.json"))
    targets.append((KB / "diagnostics" / "usb-ids.json", SCHEMAS / "usb-id.schema.json"))
    targets.append((KB / "diagnostics" / "error-patterns.json", SCHEMAS / "error-pattern.schema.json"))

    all_errors: list[str] = []
    for data_path, schema_path in targets:
        if not data_path.exists():
            all_errors.append(f"MISSING FILE: {data_path.relative_to(ROOT)}")
            continue
        data = json.loads(data_path.read_text(encoding="utf-8"))
        schema = json.loads(schema_path.read_text(encoding="utf-8"))
        file_errors: list[str] = []
        validate_node(data, schema, data_path.name, file_errors)
        if file_errors:
            print(f"[FAIL] {data_path.relative_to(ROOT)} ({len(file_errors)} errors)")
            for e in file_errors:
                print(f"       - {e}")
            all_errors.extend(file_errors)
        else:
            print(f"[PASS] {data_path.relative_to(ROOT)} -> {schema_path.name}")

    print(f"\nValidated {len(targets)} knowledge-base files; total errors: {len(all_errors)}")
    return 1 if all_errors else 0


if __name__ == "__main__":
    sys.exit(main())
