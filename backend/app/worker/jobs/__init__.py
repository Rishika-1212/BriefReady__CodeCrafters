from __future__ import annotations

from datetime import datetime


class Reschedule(Exception):
    """Raised by a handler to run the same job again at `run_at` without consuming a retry attempt."""

    def __init__(self, run_at: datetime) -> None:
        self.run_at = run_at
        super().__init__(f"reschedule at {run_at.isoformat()}")
