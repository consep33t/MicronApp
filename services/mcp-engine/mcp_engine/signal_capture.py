"""Logic Analyzer extension interface (SignalCaptureProvider + SigrokCliAdapter).

Returns explicit HARDWARE_NOT_CONNECTED or TOOL_NOT_INSTALLED when hardware/CLI is absent.
or TOOL_NOT_INSTALLED if sigrok-cli / FX2LP hardware is absent.
"""

from __future__ import annotations

import asyncio
import shutil
import subprocess
from abc import ABC, abstractmethod
from typing import Any


class SignalCaptureProvider(ABC):
    """Abstract interface for digital logic analyzer providers."""

    @abstractmethod
    async def check_available(self) -> dict[str, Any]:
        """Return availability and detected capture devices."""

    @abstractmethod
    async def capture_samples(
        self, driver: str, sample_rate_hz: int = 1_000_000, samples: int = 1000
    ) -> dict[str, Any]:
        """Capture digital signal samples from physical logic analyzer."""


class SigrokCliAdapter(SignalCaptureProvider):
    """Safe shell=False adapter around sigrok-cli (FX2LP / compatible analyzers)."""

    def __init__(self, cli_name: str = "sigrok-cli") -> None:
        self.cli_name = cli_name

    async def check_available(self) -> dict[str, Any]:
        exe = shutil.which(self.cli_name)
        if not exe:
            return {
                "status": "TOOL_NOT_INSTALLED",
                "available": False,
                "devices": [],
                "message": "sigrok-cli tidak ditemukan di PATH. Instal Sigrok untuk fitur Logic Analyzer.",
            }

        def _scan() -> subprocess.CompletedProcess[str]:
            return subprocess.run(
                [exe, "--scan"],
                shell=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=10,
                check=False,
            )

        proc = await asyncio.to_thread(_scan)
        lines = [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()]
        if proc.returncode != 0 or not lines:
            return {
                "status": "HARDWARE_NOT_CONNECTED",
                "available": True,
                "devices": [],
                "message": "sigrok-cli tersedia, namun belum ada USB Logic Analyzer yang terdeteksi.",
            }
        return {"status": "OK", "available": True, "devices": lines}

    async def capture_samples(
        self, driver: str = "fx2lafw", sample_rate_hz: int = 1_000_000, samples: int = 1000
    ) -> dict[str, Any]:
        status = await self.check_available()
        if status["status"] != "OK":
            return {
                "status": status["status"],
                "samples": [],
                "message": status.get("message", "Logic analyzer unavailable."),
            }
        exe = shutil.which(self.cli_name)
        assert exe is not None

        def _run() -> subprocess.CompletedProcess[str]:
            return subprocess.run(
                [
                    exe,
                    "--driver",
                    driver,
                    "--config",
                    f"samplerate={sample_rate_hz}",
                    "--samples",
                    str(samples),
                    "-O",
                    "csv",
                ],
                shell=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=15,
                check=False,
            )

        proc = await asyncio.to_thread(_run)
        if proc.returncode != 0:
            return {"status": "CAPTURE_FAILED", "samples": [], "error": proc.stderr.strip()}
        return {
            "status": "OK",
            "driver": driver,
            "sample_rate_hz": sample_rate_hz,
            "samples": proc.stdout.splitlines()[:200],
        }
