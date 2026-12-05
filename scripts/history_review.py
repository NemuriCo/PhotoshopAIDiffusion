"""Read the CPU pixels and menu states captured by the pinned Qt history widget."""
import base64
import json
import sys
from pathlib import Path


def history_fixture():
    directory=Path(__file__).resolve().parents[1]/".runtime/ui-review/krita-1.53.0"
    data=json.loads((directory/"history.json").read_bytes())
    data["images"]=[base64.b64encode((directory/f"history-sample-{i}.png").read_bytes()).decode() for i in range(2)]
    return data


async def render_export(directory, index):
    """Pass the test PSD's real pixel buffer through the production history endpoint."""
    from aiohttp.test_utils import TestClient, TestServer
    root=Path(__file__).resolve().parents[1]
    sys.path.insert(0,str(root))
    from bridge.engine import Engine, Job
    from bridge.server import application
    from ai_diffusion.image import Image
    engine=Engine("http://127.0.0.1:8188",workflow_folder=directory/"workflows")
    raw=base64.b64decode(history_fixture()["images"][1])
    engine.jobs["history-1"]=Job(96,96,state="done",image=Image.from_bytes(raw,"PNG"))
    query=json.loads((directory/f"history-request-{index}.json").read_bytes())
    async with TestClient(TestServer(application(engine,directory)),headers={"X-Photoshop-AI":"1"}) as client:
        response=await client.post("/jobs/history-1/history-image?"+query,data=(directory/f"canvas-{index}.bin").read_bytes())
        if response.status!=200:raise ValueError(await response.text())
        (directory/f"history-response-{index}.png").write_bytes(await response.read())
