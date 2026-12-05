"""Edit project-local presets using the upstream style serializer and sampler catalog."""
from copy import deepcopy
from hashlib import sha256
from math import isfinite
from pathlib import Path
from tempfile import NamedTemporaryFile
from uuid import uuid4

from ai_diffusion.backend.client import resolve_arch
from ai_diffusion.settings import Setting
from ai_diffusion.style import SamplerPresets, Style, StyleSettings, Styles


FIELDS = ("name", "checkpoints", "loras", "linked_edit_style", "style_prompt", "negative_prompt", "sampler",
          "sampler_steps", "cfg_scale", "live_sampler", "live_sampler_steps", "live_cfg_scale")
USER_FOLDER = Path(__file__).resolve().parents[1] / ".runtime/data/styles"


def describe(style):
    return {"id": style.filename, "builtin": Styles.list().is_builtin(style),
            "revision": sha256(style.filepath.read_bytes()).hexdigest(),
            **{key: getattr(style, key) for key in FIELDS}}


def checked_file(style, revision):
    path = style.filepath
    if path.resolve() != path or not path.is_relative_to(USER_FOLDER) or path.suffix != ".json":
        raise ValueError("Only project-local user styles can be changed")
    if sha256(path.read_bytes()).hexdigest() != revision:
        raise ValueError("Style has changed. Reopen the editor before saving.")
    return path


def update_style(payload, models):
    if not isinstance(payload, dict):
        raise ValueError("Expected style data")
    styles = Styles.list()
    if styles.user_folder != USER_FOLDER or USER_FOLDER.resolve() != USER_FOLDER:
        raise ValueError("Unexpected project style folder")
    action = payload.get("action")
    original = styles.find(payload.get("id", ""))
    if action not in ("new", "copy", "save", "delete") or (action != "new" and original is None):
        raise ValueError("Unknown style operation or style")
    if action in ("save", "delete"):
        target = checked_file(original, payload.get("revision"))
        if action == "delete":
            target.unlink()
            styles.reload()
            return None
    else:
        target = USER_FOLDER / f"style-{uuid4().hex}.json"

    edited = Style(target)
    if original and action != "new":
        for name, setting in StyleSettings.__dict__.items():
            if isinstance(setting, Setting):
                setattr(edited, name, deepcopy(getattr(original, name)))
    if action == "copy":
        edited.name += " (Copy)"
    values = payload.get("values", {})
    if not isinstance(values, dict) or values.keys() - set(FIELDS):
        raise ValueError("Unknown style fields")
    for field, value in values.items():
        if field in ("name", "style_prompt", "negative_prompt"):
            if not isinstance(value, str) or len(value) > 65536 or (field == "name" and not value.strip()):
                raise ValueError("Invalid " + field)
        elif field == "linked_edit_style":
            if not isinstance(value, str):
                raise ValueError("无效的关联编辑风格")
            if value and value != edited.linked_edit_style:
                linked = styles.find(value)
                if (not linked or linked.filepath == target or linked.preferred_checkpoint(models.checkpoints) == "not-found"
                        or not resolve_arch(linked, models).supports_edit):
                    raise ValueError("所选风格无法用于编辑")
        elif field == "checkpoints":
            if not isinstance(value, list) or not value or any(not isinstance(v, str) for v in value):
                raise ValueError("Invalid checkpoint list")
            if value != edited.checkpoints and any(v not in models.checkpoints for v in value):
                raise ValueError("Checkpoint is unavailable")
        elif field == "loras":
            if not isinstance(value, list):
                raise ValueError("Expected LoRA entries")
            for entry in value:
                if not isinstance(entry, dict) or not isinstance(entry.get("name"), str):
                    raise ValueError("Invalid LoRA")
                if entry["name"] not in models.loras and entry not in edited.loras:
                    raise ValueError("LoRA is unavailable: " + entry["name"])
                strength = entry.get("strength")
                if type(strength) not in (int, float) or not isfinite(strength):
                    raise ValueError("Invalid LoRA strength")
                if type(entry.get("enabled", True)) is not bool:
                    raise ValueError("Invalid LoRA enabled flag")
        elif field in ("sampler", "live_sampler"):
            if not isinstance(value, str) or value not in dict(SamplerPresets.instance().items()):
                raise ValueError("Unknown sampler preset")
        elif field.endswith("steps"):
            if type(value) is not int or not 0 <= value <= 1000:
                raise ValueError("Invalid step count")
        elif type(value) not in (int, float) or not isfinite(value) or not 0 <= value <= 100:
            raise ValueError("Invalid guidance scale")
        setattr(edited, field, value)
    if not edited.checkpoints:
        raise ValueError("Choose a checkpoint")
    with NamedTemporaryFile(dir=USER_FOLDER, suffix=".tmp", delete=False) as tmp:
        temporary = Path(tmp.name)
    try:
        edited.filepath = temporary
        edited.save()
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)
    styles.reload()
    return describe(styles.find(target.relative_to(USER_FOLDER).as_posix()))
