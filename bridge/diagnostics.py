"""Model and node availability derived from the current ComfyUI catalog."""

from ai_diffusion.backend.client import resolve_arch
from ai_diffusion.backend.resources import Arch, ControlMode, ResourceId, ResourceKind, find_resource, required_custom_nodes, search_path
from ai_diffusion.style import Styles


def describe_resource(resource):
    model = find_resource(resource)
    identifier = resource.identifier if isinstance(resource.identifier, str) else resource.identifier.value
    return {
        "id": resource.string,
        "name": model.name if model else resource.name,
        "label": model.name if model else f"{resource.kind.value} {identifier}",
        "files": [str(file.path).replace("\\", "/") for file in model.files] if model else [],
        "aliases": search_path(resource.kind, resource.arch, resource.identifier) or [],
    }


def describe_models(engine):
    client = engine.client
    models = client.models
    nodes = models.node_inputs
    missing = client.missing_resources
    upscale = bool(models.upscalers)
    fooocus = "INPAINT_LoadFooocusInpaint" in nodes and all(
        models.find(ResourceId(ResourceKind.inpaint, Arch.sdxl, component))
        for component in ("fooocus_head", "fooocus_patch"))
    translation = client.translation.status(client)
    styles = []
    for style in Styles.list():
        checkpoint = style.preferred_checkpoint(models.checkpoints)
        if checkpoint == "not-found":
            styles.append({"id": style.filename, "name": style.name, "checkpoint": None, "candidates": style.checkpoints})
            continue
        arch = resolve_arch(style, models)
        resources = models.for_arch(arch)
        required = [item for item in missing.get(arch)
                    if item.kind in (ResourceKind.checkpoint,ResourceKind.text_encoder,ResourceKind.vae)]
        core_ready = not required and "ETN_SaveImageCache" in nodes
        missing_loras = [lora["name"] for lora in style.loras
                         if lora.get("enabled", True) and lora["name"] not in models.loras]
        ready = core_ready and not missing_loras
        styles.append({
            "id": style.filename, "name": style.name, "checkpoint": checkpoint, "family": arch.value,
            "missingLoras": missing_loras,
            "missingModels": [describe_resource(item) for item in required],
            "features": {
                "generate": ready,
                "inpaint": ready and (arch.supports_edit or bool(resources.find_control(ControlMode.inpaint))
                                      or arch.is_sdxl_like and fooocus),
                "control": ready and any(resources.find_control(mode) for mode in ControlMode if mode.is_control_net),
                "upscale": upscale,
                "live": ready and "ETN_LoadImageCache" in nodes,
                "translate": translation["available"],
            },
        })
    device = client.device_info
    return {
        "server": engine.url,
        "device": {"name": device.name, "type": device.type, "vram": device.vram},
        "families": [
            {"id": arch.name, "name": arch.value,
             "missing": [describe_resource(resource) for resource in missing.get(arch)]}
            for arch in Arch.list() if arch is not Arch.illu_v
        ],
        "missingNodes": [
            {"name": package.name, "folder": package.folder, "url": package.url, "nodes": absent}
            for package in required_custom_nodes
            if (absent := [node for node in package.nodes if node not in nodes])
        ],
        "styles": styles,
        "translation": translation,
        "capabilities": {
            "color_match": "INPAINT_ColorMatch" in nodes,
            "nsfw_filter": "ETN_NSFWFilter" in nodes,
            "dynamic_caching": "EasyCache" in nodes,
        },
    }
