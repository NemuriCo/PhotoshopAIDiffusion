"""Describe the upstream example using the same node definitions as the connected Bridge."""
import json
from pathlib import Path
import sys
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]


def graph_responses(comfy):
    sys.path.insert(0, str(ROOT))
    from bridge.custom_workflows import describe, import_graph
    from ai_diffusion.backend.comfy_workflow import ComfyObjectInfo

    sample = ROOT / "reference/krita-ai-diffusion/tests/data/workflow-custom.json"
    with urlopen(comfy.rstrip("/") + "/object_info", timeout=30) as response:
        definitions = ComfyObjectInfo(json.load(response))
    graph = import_graph(json.loads(sample.read_bytes()), definitions)
    expected = describe(graph) | {"id": sample.stem, "graph": graph.root}
    request = Request("http://127.0.0.1:7823/workflows/describe",
                      data=json.dumps({"id":sample.stem,"source":"document","graph":graph.root}).encode(),
                      headers={"X-Photoshop-AI":"1","Content-Type":"application/json"})
    with urlopen(request, timeout=30) as response:
        actual=json.load(response)
    if actual != expected:
        raise ValueError("文档内工作流与当前节点清单中的原始参数不一致")
    return {"GET /workflows": [{"id": sample.stem, "source":"local"}], "POST /workflows/describe": actual}
