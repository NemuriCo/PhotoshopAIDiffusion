"""Materialize the pinned GPL core. All host adaptations live in the project copy."""
from pathlib import Path
from shutil import copy2, copytree, ignore_patterns
from subprocess import check_output

ROOT = Path(__file__).resolve().parents[1]
REF = ROOT / "reference/krita-ai-diffusion"
PIN = "0217cd2197fcadbd70d7e63af25e29cc21cb7c8b"


def prepare_control_presets(src, dst):
    # The preset reader and mode labels share a module with Krita's QObject layer adapters.
    # Keep the pinned implementation, including its interpolation and user overrides.
    source = (src / "model/control.py").read_text(encoding="utf-8")
    imports = """from __future__ import annotations
import json
from pathlib import Path
from typing import Any, NamedTuple
from .. import util
from ..backend.resources import Arch, ControlMode
from ..localization import translate as _
from ..util import PluginError, client_logger as log
"""
    presets = source[source.index("class ControlParams("):].replace(
        'return json.load(path.open("r"))', 'return json.loads(path.read_text(encoding="utf-8"))')
    (dst / "model/control.py").write_text(imports + "\n" + presets,
                                         encoding="utf-8")

def prepare(runtime=ROOT / ".runtime"):
    if (REF / ".git").exists():
        revision = check_output(["git", "-C", str(REF), "rev-parse", "HEAD"], text=True).strip()
    else:
        revision = (REF / "SOURCE_REVISION").read_text(encoding="ascii").strip()
    if revision != PIN:
        raise RuntimeError(f"Expected v1.53.0 ({PIN}), found {revision}")
    src = REF / "ai_diffusion"
    dst = runtime / "core/ai_diffusion"
    dst.mkdir(parents=True, exist_ok=True)
    for name in ("backend", "presets", "styles", "language", "websockets/src"):
        copytree(src / name, dst / name, dirs_exist_ok=True,
                 ignore=ignore_patterns("__pycache__", "*.pyc"))
    for name in ("platform_tools", "style", "text", "image", "settings", "files", "localization",
                 "model/jobs", "model/properties", "model/__init__"):
        path = dst / f"{name}.py"
        path.parent.mkdir(exist_ok=True)
        copy2(src / f"{name}.py", path)
    # The Krita extension entry point and user-profile logging are host-specific.
    (dst / "__init__.py").write_text('__version__ = "1.53.0"\n', encoding="utf-8")
    util = (src / "util.py").read_text(encoding="utf-8")
    start, end = util.index("def _get_user_data_dir():"), util.index("def create_logger(")
    paths = ('user_data_dir = plugin_dir.parents[1] / "data"\n'
             'log_dir = user_data_dir / "logs"\n'
             'log_dir.mkdir(parents=True, exist_ok=True)\n\n\n')
    util = util[:start] + paths + util[end:]
    (dst / "util.py").write_text(util.replace("log_dir = _get_log_dir()\n", ""), encoding="utf-8")
    copy2(REF / "LICENSE", dst.parent / "LICENSE")
    copy2(ROOT / "NOTICE.md", dst.parent / "NOTICE.md")
    copy2(src / "websockets/LICENSE", dst / "websockets/LICENSE")
    prepare_control_presets(src, dst)
    # Custom parameter discovery is independent of the Krita document and its Qt widgets.
    custom = (src / "model/custom_workflow.py").read_text(encoding="utf-8")
    imports = ("import re\nfrom enum import Enum\nfrom typing import Any, NamedTuple\n"
               "from ..backend.api import InpaintContext\n"
               "from ..backend.comfy_workflow import ComfyNode, ComfyWorkflow\n"
               "from ..util import parse_enum, client_logger as log\n\n")
    (dst / "model/workflow_parameters.py").write_text(
        imports + custom[custom.index("class ParamKind("):custom.index("ImageGenerator =")], encoding="utf-8")
    # Custom graphs can end with a text output. The generic image-only fallback would
    # publish the previous job's images in that case. Keep job-specific output instead.
    client_path = dst / "backend/comfy_client.py"
    client = client_path.read_text(encoding="utf-8")
    terminal = "                    if self._clear_job(job_id):"
    if client.count(terminal) != 1:
        raise ValueError("Unexpected pinned ComfyUI completion handler")
    client_path.write_text(client.replace(terminal, """                    active = self._active_job
                    if active and active.work.kind.name == "custom" and self._clear_job(job_id):
                        await self._report(ClientEvent.finished, job_id, 1, images=images, result=result)
                        continue
""" + terminal), encoding="utf-8")
    graph_path = dst / "backend/comfy_workflow.py"
    graph = graph_path.read_text(encoding="utf-8")
    graph = graph.replace('if not (version and nodes and links):', 'if not (version and nodes and isinstance(links, list)):')
    graph = graph.replace('("INT", "FLOAT", "BOOL", "STRING", "COMBO")', '("INT", "FLOAT", "BOOL", "BOOLEAN", "STRING", "COMBO")')
    graph_path.write_text(graph, encoding="utf-8")
    # The mask calculations are host-independent; their original modules also import Krita.
    document = (src / "document.py").read_text(encoding="utf-8")
    model = (src / "model/model.py").read_text(encoding="utf-8")
    selection = ("from __future__ import annotations\nfrom typing import NamedTuple\nfrom copy import copy\n"
                 "from ..backend import resolution\nfrom ..backend.api import InpaintContext, InpaintMode, InpaintParams\n"
                 "from ..settings import settings\n\n"
                 + document[document.index("class SelectionModifiers("):document.index("class Document(QObject")]
                 + model[model.index("def get_selection_modifiers("):model.index("async def _report_errors(")])
    (dst / "model/selection.py").write_text(selection, encoding="utf-8")
    print(f"Krita AI Diffusion v1.53.0 {revision}")


if __name__ == "__main__":
    prepare()
