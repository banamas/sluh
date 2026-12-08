"""Download the on-premise vision model (YOLOX-nano, Apache-2.0, ~3.6 MB).

python -m app.scripts.download_models
"""

import hashlib
import sys
import urllib.request
from pathlib import Path

from app.core.config import get_settings

URL = "https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_nano.onnx"
SHA256 = "c789161ed43c8269fcd4e67c67eeeb4e80c622da2eb296a20bc6007bd18a0b7d"


def main() -> int:
    target = get_settings().yolo_model_path or (get_settings().data_dir / "models" / "yolox_nano.onnx")
    target = Path(target)
    if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest() == SHA256:
        print(f"Model already present: {target}")
        return 0
    target.parent.mkdir(parents=True, exist_ok=True)
    print(f"Downloading {URL} ...")
    data = urllib.request.urlopen(URL, timeout=120).read()  # noqa: S310 - fixed trusted URL
    digest = hashlib.sha256(data).hexdigest()
    if digest != SHA256:
        print(f"Checksum mismatch: {digest}", file=sys.stderr)
        return 1
    target.write_bytes(data)
    print(f"Saved {target} ({len(data) // 1024} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
