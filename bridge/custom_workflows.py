"""Bind the pinned ComfyUI graph and Krita parameter model to Photoshop's local library."""
import hashlib
import json
import os
from collections import Counter
from graphlib import CycleError, TopologicalSorter
from pathlib import Path, PureWindowsPath
from tempfile import NamedTemporaryFile

from ai_diffusion.backend import workflow
from ai_diffusion.backend.api import (ConditioningInput, CustomStyleInput, CustomWorkflowInput, ImageInput,
                                      InpaintContext, InpaintMode, InpaintParams, SamplingInput, WorkflowInput,
                                      WorkflowKind)
from ai_diffusion.backend.client import resolve_arch
from ai_diffusion.backend.comfy_workflow import ComfyWorkflow, _convert_ui_workflow
from ai_diffusion.image import Bounds, Image, ImageCollection, Mask
from ai_diffusion.model.selection import get_selection_modifiers
from ai_diffusion.model.workflow_parameters import get_inpaint_context, workflow_parameters
from ai_diffusion.style import Styles
from ai_diffusion.util import unique


def streaming_prompt(prompt, job_id, definitions):
    """Re-execute the WebSocket output for this request while reusing image and model nodes."""
    if "StringReplace" not in definitions or "name" not in (definitions.inputs("ETN_KritaOutput") or {}):
        return prompt

    result = prompt.copy()
    for node_id, node in prompt.items():
        if node["class_type"] != "ETN_KritaOutput":
            continue
        # Replacing a string with itself preserves both fixed and graph-computed names.
        # The request ID only invalidates this cheap text node and the stream sender.
        # A cached sender otherwise reports success without sending the binary frames.
        identity = f"ps-output-{node_id}"
        while identity in result:
            identity += "_"
        inputs = node["inputs"]
        result[identity] = {
            "class_type": "StringReplace",
            "inputs": {"string": inputs.get("name", ""), "find": job_id, "replace": job_id},
        }
        result[node_id] = node | {"inputs": inputs | {"name": [identity, 0]}}
    return result


def import_graph(source, definitions):
    if not isinstance(source, dict) or not source:
        raise ValueError("工作流必须是非空的 JSON 对象")
    try:
        # Older tooling-nodes exported one PNG/JPEG widget. New servers expose output
        # placement and batching at that position. Never interpret "PNG" as an offset.
        output_fields = definitions.inputs("ETN_KritaOutput")
        if output_fields and "format" not in output_fields and isinstance(source.get("nodes"), list):
            nodes = []
            for node in source["nodes"]:
                if node.get("type") == "ETN_KritaOutput" and node.get("widgets_values") in (["PNG"], ["JPEG"]):
                    defaults = definitions.params("ETN_KritaOutput")
                    values = [defaults[k] for k, v in output_fields.items() if isinstance(v[0], list)
                              or v[0] in ("INT","FLOAT","BOOL","BOOLEAN","STRING","COMBO")]
                    node = node | {"widgets_values":values}
                nodes.append(node)
            source = source | {"nodes":nodes}
        graph = _convert_ui_workflow(source, definitions)
        if output_fields and "format" not in output_fields:
            graph = graph.copy()
            for key, node in graph.items():
                if isinstance(node, dict) and node.get("class_type") == "ETN_KritaOutput":
                    inputs = node.get("inputs")
                    if isinstance(inputs, dict) and "format" in inputs:
                        graph[key] = node | {"inputs": {k:v for k,v in inputs.items() if k != "format"}}
        # The pinned importer returns a partial graph for cycles and missing inputs.
        # Validate those conditions before using its node ordering and ID remapping.
        dependencies = {}
        for key, node in graph.items():
            if not isinstance(node, dict) or not isinstance(node.get("class_type"), str):
                raise ValueError(f"节点 {key} 缺少类型")
            if not isinstance(node.get("inputs"), dict):
                raise ValueError(f"节点 {key} 缺少输入")
            parents = []
            for field, value in node["inputs"].items():
                if isinstance(value, list):
                    if (len(value) != 2 or type(value[0]) not in (str, int) or value[0] not in graph
                            or type(value[1]) is not int or value[1] < 0):
                        raise ValueError(f"节点 {key} 的输入 {field} 连接无效")
                    parents.append(value[0])
            dependencies[key] = parents
        tuple(TopologicalSorter(dependencies).static_order())
        converted = ComfyWorkflow.import_graph(graph, definitions)
        if not converted.root or len(converted.root) != len(graph):
            raise ValueError("未能完整读取工作流")
        return converted
    except CycleError as exc:
        raise ValueError("工作流包含循环连接") from exc
    except (IndexError, KeyError, StopIteration, TypeError, AttributeError) as exc:
        raise ValueError(f"工作流格式无效：{exc}") from exc


def describe(graph):
    params = list(workflow_parameters(graph))
    if any(not isinstance(p.name, str) for p in params):
        raise ValueError("工作流参数名称必须是文本")
    duplicates = sorted(k for k, n in Counter(p.name for p in params).items() if n > 1)
    styles = list(graph.find(type="ETN_KritaStyleAndPrompt"))
    selection = next(graph.find(type="ETN_KritaSelection"), None)
    validation = ""
    if len(styles) > 1:
        validation = "Workflow contains multiple 'Krita Style & Prompt' nodes, but only one is allowed."
    elif duplicates:
        validation = ("Workflow contains duplicate parameter names: {names}. "
                      "Each parameter name must be unique.")
    return {
        "revision": hashlib.sha256(json.dumps(graph.root, sort_keys=True).encode()).hexdigest(),
        "parameters": [p._asdict() | {"kind":p.kind.name, "label":p.display_name, "group":p.group}
                       for p in sorted(params)],
        "style_prompt": bool(styles),
        "selection": {"context": get_inpaint_context(selection).name,
                      "padding": selection.input("padding", 0)} if selection else None,
        "validation": validation, "duplicates": duplicates,
    }


def selection_input(node, image, mask, strength):
    canvas = Bounds.from_extent(image.extent)
    if node is None or mask is None:
        return canvas, None
    context = get_inpaint_context(node)
    original = mask.bounds
    pad = node.input("padding", 0)
    if type(pad) is not int or pad < 0:
        raise ValueError("选区节点的边距无效")
    if context is InpaintContext.entire_image:
        bounds = canvas
    elif context is InpaintContext.mask_bounds:
        bounds = Bounds.pad(original, pad, multiple=1)
    elif context is InpaintContext.automatic:
        mods = get_selection_modifiers(context, InpaintMode.fill, strength)
        diag = original.extent.diagonal
        extra = max(int(mods.feather_rel*diag), mods.feather_min_px) + mods.pad_offset_px + int(mods.pad_rel*diag)
        padded = Bounds.pad(original, extra, multiple=mods.multiple, min_size=mods.size_min_px, square=mods.square)
        bounds = Bounds.pad(Bounds.clamp(padded, image.extent), pad)
    else:
        raise ValueError("选区节点的上下文无效")
    bounds = Bounds.clamp(bounds, image.extent)
    relative = Mask(original.relative_to(bounds), mask.image)
    return bounds, relative.to_image(bounds.extent)


def prepare_graph(graph, spec, meta, image, mask, layers, models, seed):
    description = describe(graph)
    if description["revision"] != spec.get("revision"):
        raise ValueError("工作流已更改，请重新读取参数")
    if description["validation"]:
        raise ValueError(description["validation"].format(names=", ".join(description["duplicates"])))
    values = spec.get("params", {})
    if not isinstance(values, dict):
        raise ValueError("工作流参数无效")
    mode = spec.get("mode", "regular")
    if mode not in ("regular", "live", "animation"):
        raise ValueError("工作流模式无效")
    params = {}
    for p in description["parameters"]:
        name, kind = p["name"], p["kind"]
        value = values.get(name, p["default"])
        if kind in ("image_layer", "mask_layer"):
            frames = layers.pop((name, kind), [])
            if not frames or (len(frames) != 1 and mode != "animation"):
                raise ValueError(f"工作流图层输入无效：{name}")
            value = ImageCollection(frames) if len(frames)>1 else frames[0]
        elif kind == "style":
            style = Styles.list().find(value) if isinstance(value, str) else None
            if not style or style.preferred_checkpoint(models.checkpoints) == "not-found":
                raise ValueError(f"找不到风格：{name}")
            fast = p["default"] == "live" or (p["default"] == "auto" and mode == "live")
            checkpoints = style.get_models(models.checkpoints)
            checkpoints.version = resolve_arch(style, models)
            value = CustomStyleInput(checkpoints, workflow.sampling_from_style(style, 1, fast),
                                     style.style_prompt, style.negative_prompt)
        elif kind in ("number_float", "number_int"):
            allowed = (int, float) if kind == "number_float" else (int,)
            if type(value) not in allowed or not p["min"] <= value <= p["max"]:
                raise ValueError(f"工作流数值超出范围：{name}")
        elif kind == "toggle":
            if type(value) is not bool:
                raise ValueError(f"工作流开关参数无效：{name}")
        elif not isinstance(value, str) or (kind == "choice" and value not in p["choices"]):
            raise ValueError(f"工作流文本或选项无效：{name}")
        params[name] = value
    if layers:
        raise ValueError("图层输入与工作流参数不匹配")
    custom = CustomWorkflowInput(graph.root, params)
    if node := next(graph.find(type="ETN_KritaStyleAndPrompt"), None):
        style = Styles.list().find(meta["style"])
        if not style or style.preferred_checkpoint(models.checkpoints) == "not-found":
            raise ValueError("工作流需要可用的风格")
        custom.models = style.get_models(models.checkpoints)
        custom.sampling = workflow.sampling_from_style(style, 1, node.input("sampler_preset","auto") == "live")
        cond = ConditioningInput(meta["prompt"], meta["negative"])
        prepared = workflow.prepare_prompts(cond, style, seed, resolve_arch(style, models))
        custom.positive_evaluated = prepared.metadata["prompt_final"]
        custom.negative_evaluated = prepared.metadata["negative_prompt_final"]
        custom.models.loras = unique(custom.models.loras + prepared.loras, key=lambda l: l.name)
    selection = next(graph.find(type="ETN_KritaSelection"), None)
    bounds, alpha = selection_input(selection, image, mask, meta["strength"])
    images = ImageInput.from_extent(bounds.extent)
    images.initial_image = image if bounds.extent == image.extent else Image.crop(image, bounds)
    images.hires_mask = alpha
    return WorkflowInput(WorkflowKind.custom, images, sampling=SamplingInput("custom","custom",1,1000,seed=seed),
                         inpaint=InpaintParams(InpaintMode.fill,bounds), custom_workflow=custom)


class WorkflowLibrary:
    def __init__(self, folder: Path, published: dict):
        self.folder = folder
        self.published = published

    def _local(self, name):
        if (not isinstance(name, str) or not name.strip() or name in (".", "..")
                or name.endswith((" ", ".")) or PureWindowsPath(name + ".json").is_reserved()
                or any(ord(c)<32 or c in '<>:"/\\|?*' for c in name)):
            raise ValueError("无效的工作流文件名")
        path = self.folder / (name + ".json")
        if path.resolve() != path:
            raise ValueError("工作流文件指向项目外或链接位置")
        return path

    def list(self):
        if self.folder.resolve() != self.folder:
            raise ValueError("工作流目录不能是链接")
        local = [p.stem for p in self.folder.glob("*.json") if p.is_file() and p.resolve() == p]
        return [{"id": name, "source": source} for source, names in
                (("remote", self.published), ("local", local)) for name in sorted(names, key=str.casefold)]

    def read(self, name, source="local"):
        if source == "remote":
            if name not in self.published:
                raise ValueError("找不到已发布工作流")
            return self.published[name]
        if source != "local":
            raise ValueError("未知的工作流来源")
        path = self._local(name)
        if not path.is_file():
            raise ValueError("找不到本地工作流")
        return json.loads(path.read_text(encoding="utf-8-sig"))

    def save(self, name, graph, overwrite=False):
        path = self._local(name)
        if overwrite and not path.is_file():
            raise ValueError("仅可覆盖现有本地工作流")
        self.folder.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=self.folder, delete=False) as stream:
            temporary = Path(stream.name)
            try:
                json.dump(graph, stream, ensure_ascii=False, indent=2, allow_nan=False)
            except BaseException:
                stream.close()
                temporary.unlink()
                raise
        try:
            if overwrite:
                os.replace(temporary, path)
            else:
                suffix = 0
                while True:
                    try:
                        if path.stem not in self.published:
                            os.link(temporary, path)
                            break
                    except FileExistsError:
                        pass
                    suffix += 1
                    path = self._local(f"{name} ({suffix})")
            return path.stem
        finally:
            temporary.unlink(missing_ok=True)

    def remove(self, name):
        path = self._local(name)
        if not path.is_file():
            raise ValueError("找不到本地工作流")
        path.unlink()
