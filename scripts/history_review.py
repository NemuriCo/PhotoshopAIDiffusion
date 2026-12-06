"""Read the CPU pixels and menu states captured by the pinned Qt history widget."""
import base64
import json
import sys
from pathlib import Path


def full_image(index):
    from PyQt5.QtGui import QImage
    from bridge.engine import Image
    path=Path(__file__).resolve().parents[1]/".runtime/ui-review/krita-1.53.0"/f"history-sample-{index}.png"
    canvas=QImage(str(path)).scaled(512,512).convertToFormat(QImage.Format_ARGB32)
    canvas.setPixel(511,511,0)
    return Image(canvas)


def history_fixture():
    directory=Path(__file__).resolve().parents[1]/".runtime/ui-review/krita-1.53.0"
    data=json.loads((directory/"history.json").read_bytes())
    data["images"]=[base64.b64encode((directory/f"history-sample-{i}.png").read_bytes()).decode() for i in range(2)]
    sys.path.insert(0,str(directory.parents[2]))
    from bridge.engine import settings
    data["archives"]=[base64.b64encode(bytes(full_image(i).to_bytes(settings.history_format))).decode() for i in range(2)]
    return data


async def render_export(directory, index):
    """Pass the test PSD's real pixel buffer through the production history endpoint."""
    from aiohttp.test_utils import TestClient, TestServer
    root=Path(__file__).resolve().parents[1]
    sys.path.insert(0,str(root))
    from bridge.engine import Engine, Job
    from bridge.server import application
    engine=Engine("http://127.0.0.1:8188",workflow_folder=directory/"workflows")
    for i in range(2):
        engine.jobs[f"history-{i}"] = Job(512,512,state="done",image=full_image(i))
    query=json.loads((directory/f"history-request-{index}.json").read_bytes())
    async with TestClient(TestServer(application(engine,directory)),headers={"X-Photoshop-AI":"1"}) as client:
        if query in ("/jobs/history-0/pixels", "/jobs/history-1/pixels"):
            response = await client.get(query)
        elif query.startswith(("/jobs/history-1/history-image?", "/history/pixels?")):
            response = await client.post(query,data=(directory/f"canvas-{index}.bin").read_bytes())
        else:
            raise ValueError("历史验收路径不符")
        if response.status!=200:raise ValueError(await response.text())
        (directory/f"history-response-{index}.png").write_bytes(await response.read())
