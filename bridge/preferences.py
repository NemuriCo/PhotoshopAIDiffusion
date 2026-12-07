"""Validated Photoshop preferences stored with the project-local diffusion settings."""

import json
from enum import Enum
from pathlib import Path
from tempfile import NamedTemporaryFile

from ai_diffusion.settings import PerformancePreset, Settings, settings
from ai_diffusion.util import read_json_with_comments


RANGES = {
    "selection_feather": (0, 25),
    "selection_blend": (0, 100),
    "selection_padding": (0, 25),
    "nsfw_filter": (0.0, 1.0),
    "prompt_line_count": (1, 40),
    "prompt_line_count_live": (1, 40),
    "recent_styles_count": (0, 10),
    "history_size": (5, 20000),
    "history_storage": (0, 2000),
    "batch_size": (1, 16),
    "resolution_multiplier": (0.3, 1.5),
    "max_pixel_count": (1, 99),
}
SWITCHES = {
    "color_match", "show_negative_prompt", "show_steps", "new_seed_after_apply",
    "save_image_metadata", "debug_dump_workflow", "tiled_vae", "dynamic_caching",
    "multi_threading", "show_builtin_styles",
}
ENUMS = {
    "generation_finished_action", "apply_behavior", "apply_region_behavior", "apply_behavior_live",
    "apply_region_behavior_live", "performance_preset", "save_image_format",
}
TEXT = {"language": {"en", "zh-cn"}, "prompt_translation": {"", "zh"}}
KEYS = sorted(RANGES.keys() | SWITCHES | ENUMS | TEXT.keys() | {"tag_files"})


def serialized(value):
    return value.name if isinstance(value, Enum) else value


def read_preferences(source=settings):
    return {key: serialized(getattr(source, key)) for key in KEYS}


def decode_preferences(changes):
    if not isinstance(changes, dict) or not changes.keys() <= set(KEYS):
        raise ValueError("无法识别的插件设置")
    result = {}
    for key, value in changes.items():
        default = getattr(Settings, "_" + key).default
        if key in RANGES:
            low, high = RANGES[key]
            types = (int, float) if type(default) is float else (int,)
            if type(value) not in types or not low <= value <= high:
                raise ValueError(f"设置超出允许范围：{key}")
            value = type(default)(value)
        elif key in SWITCHES:
            if type(value) is not bool:
                raise ValueError(f"设置需要开关值：{key}")
        elif key in ENUMS:
            if not isinstance(value, str) or value not in type(default).__members__:
                raise ValueError(f"设置选项无效：{key}")
            value = type(default)[value]
        elif key in TEXT:
            if not isinstance(value, str) or value not in TEXT[key]:
                raise ValueError(f"不支持的语言：{key}")
        elif not isinstance(value, list) or len(value) > 64 or any(
            not isinstance(name, str) or not name or len(name) > 200 or Path(name).name != name
            or name in (".", "..") or "/" in name or "\\" in name for name in value
        ):
            raise ValueError("标签词库名称无效")
        result[key] = value
    return result


def apply_auto_performance(device, source=settings):
    if source.performance_preset is not PerformancePreset.auto:
        return
    if device.type.lower() == "cpu":
        preset = PerformancePreset.cpu
    elif device.vram <= 6:
        preset = PerformancePreset.low
    elif device.vram <= 12:
        preset = PerformancePreset.medium
    else:
        preset = PerformancePreset.high
    source.apply_performance_preset(preset)


def save_preferences(changes, source=settings, path=None, device=None):
    values = decode_preferences(changes)
    path = path or source.default_path
    if path.resolve() != path.absolute():
        raise ValueError("插件设置文件不能使用符号链接")
    disk = read_json_with_comments(path) if path.exists() else {}
    if not isinstance(disk, dict):
        raise ValueError("插件设置文件格式无效")
    if "performance_preset" in values:
        preset = values["performance_preset"]
        defaults = Settings._performance_presets.get(preset)
        if defaults is not None:
            values = defaults._asdict() | values
    disk.update({key: serialized(value) for key, value in values.items()})
    temporary = None
    try:
        with NamedTemporaryFile(dir=path.parent, suffix=".json.tmp", encoding="utf-8", mode="w", delete=False) as file:
            temporary = Path(file.name)
            json.dump(disk, file, ensure_ascii=False, indent=2)
            file.write("\n")
        temporary.replace(path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    # Setting a preset can update its associated values. Apply the validated overrides last.
    if "performance_preset" in values:
        source.performance_preset = values["performance_preset"]
    for key, value in values.items():
        if key != "performance_preset":
            setattr(source, key, value)
    if device is not None and "performance_preset" in values:
        apply_auto_performance(device, source)
    return read_preferences(source)


def default_preferences():
    return read_preferences(Settings()) | {"language":"zh-cn"}
