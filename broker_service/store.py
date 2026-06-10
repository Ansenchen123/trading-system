from __future__ import annotations

import json
from pathlib import Path
from typing import Any


class FileStore:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)

    def read_json(self, relative_path: str, fallback: Any = None) -> Any:
        path = self.root / relative_path
        if not path.exists():
            return fallback
        return json.loads(path.read_text(encoding="utf-8"))

    def write_json(self, relative_path: str, payload: Any) -> Path:
        path = self.root / relative_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(f"{json.dumps(payload, indent=2, ensure_ascii=False)}\n", encoding="utf-8")
        return path
