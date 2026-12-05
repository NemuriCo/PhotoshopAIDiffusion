"""Describe the upstream example using the same node definitions as the connected Bridge."""
import json
from pathlib import Path
import sys
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]


def graph_responses(comfy):
    sys.path.insert(0, str(ROOT))
    from bridge.custom_workflows import describe, import_graph
    from ai_diffusion.backend.comfy_workflow import ComfyObjectInfo

    sample = ROOT / "reference/krita-ai-diffusion/tests/data/workflow-custom.json"
    with urlopen(comfy.rstrip("/") + "/object_info", timeout=30) as response:
        definitions = ComfyObjectInfo(json.load(response))
    graph = import_graph(json.loads(sample.read_bytes()), definitions)
    return {"GET /workflows": [{"id": sample.stem, "source": "local"}],
            "POST /workflows/describe": describe(graph) | {"id": sample.stem, "graph": graph.root}}
