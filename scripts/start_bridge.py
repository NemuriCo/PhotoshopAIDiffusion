"""Start the project Bridge independently of the Windows launch console."""

import json
from pathlib import Path
import subprocess
import sys
from tempfile import NamedTemporaryFile
from time import monotonic, sleep
from urllib.request import ProxyHandler, Request, build_opener


ROOT = Path(__file__).resolve().parents[1]
LOGS = ROOT / ".runtime" / "logs"
HEALTH = Request("http://127.0.0.1:7823/health", headers={"X-Photoshop-AI": "1"})
LOCAL_HTTP = build_opener(ProxyHandler({}))


def ready():
    try:
        with LOCAL_HTTP.open(HEALTH, timeout=0.5) as response:
            data = json.load(response)
    except (OSError, ValueError):
        return False
    return (isinstance(data, dict) and isinstance(data.get("bridge"), str)
            and isinstance(data.get("comfy"), str) and data.get("stopping") is not True)


def main():
    if ready():
        return 0
    if LOGS.resolve() != LOGS:
        raise ValueError("Bridge 日志目录必须位于项目内")
    LOGS.mkdir(parents=True, exist_ok=True)
    python = Path(sys.executable).with_name("pythonw.exe")
    with NamedTemporaryFile(dir=LOGS, prefix="bridge-", suffix=".log", delete=False) as log:
        process = subprocess.Popen(
            [python, "-B", "-u", "-m", "bridge.server"], cwd=ROOT,
            stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
            creationflags=subprocess.DETACHED_PROCESS,
        )
    deadline = monotonic() + 20
    while monotonic() < deadline:
        if ready():
            return 0
        if process.poll() is not None:
            break
        sleep(0.2)
    print(f"Bridge 未能启动或未在 20 秒内就绪。日志：{log.name}")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
