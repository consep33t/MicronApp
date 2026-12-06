"""Controlled Layer 1 Virtual Serial / NDJSON Simulator (TESTS ONLY).

NEVER import this module from production code (services/, apps/, firmware/).
"""

from __future__ import annotations

from collections import deque


class VirtualSerialPort:
    """In-memory serial port satisfying SerialPortLike for deterministic CI tests."""

    def __init__(
        self,
        port: str,
        baudrate: int = 115200,
        timeout: float = 0.1,
        identity_response: bytes | None = None,
        initial_lines: list[bytes] | None = None,
    ) -> None:
        self.port = port
        self.baudrate = baudrate
        self.timeout = timeout
        self.is_open = True
        self.dtr = False
        self.rts = False
        self.written: list[bytes] = []
        self._identity_response = identity_response
        self._rx_queue: deque[bytes] = deque(initial_lines or [])

    def read(self, size: int = 1) -> bytes:
        if not self._rx_queue:
            return b""
        return self._rx_queue.popleft()[:size]

    def readline(self) -> bytes:
        if not self.is_open or not self._rx_queue:
            return b""
        return self._rx_queue.popleft()

    def write(self, data: bytes) -> int:
        self.written.append(data)
        if b'"identify"' in data and self._identity_response is not None:
            self._rx_queue.appendleft(self._identity_response)
        return len(data)

    def flush(self) -> None:
        return None

    def close(self) -> None:
        self.is_open = False
