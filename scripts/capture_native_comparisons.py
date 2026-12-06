"""Refresh one folder with paired captures from the Qt and Photoshop native hosts."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
from time import sleep

from check_photoshop_panel import ROOT, SCENES, reference_path

LABELS = {
    "generation": "生成", "upscale": "放大", "live": "实时", "animation": "完整动画", "frame": "单帧",
    "graph": "自定义工作流", "connection": "连接设置", "style-settings": "风格设置", "styles": "风格菜单", "styles-narrow": "风格菜单（窄）",
    "prompts": "正负提示词", "queue": "队列", "modes": "选区模式菜单", "inpaint-capture": "添加内容", "custom": "自定义重绘",
    "regions": "区域面板", "regions-wide": "区域面板（宽）", "region-switch": "切换活动区域",
    "region-common": "通用提示词", "region-repaint": "区域图层改色", "region-only": "仅生成激活图层区域",
    "region-refine": "优化激活图层区域", "control-values": "控制层高级设置",
    "control-values-wide": "控制层高级设置（宽）", "diffusion-settings": "扩散设置", "interface-settings": "界面设置",
    "performance-settings": "性能设置", "plugin-settings": "插件信息", "history": "生成历史", "history-menu": "历史右键菜单",
}



def main():
    version = json.loads((ROOT / "plugin/manifest.json").read_bytes())["version"]
    results = ROOT / "docs/ui" / version
    target = results / "native-comparisons"
    if target.resolve() != target:
        raise ValueError("输出目录不能指向工作区外")
    target.mkdir(parents=True, exist_ok=True)

    def copy(source, name):
        shutil.copyfile(source, target / name)

    sections = []
    failures = []
    chosen = () if sys.argv[1:] == ["--index-only"] else (sys.argv[1:] or SCENES)
    for scene in chosen:
        if scene not in SCENES:
            raise ValueError(scene)
        prefix = "photoshop" if scene == "generation" else "photoshop-" + scene
        try:
            subprocess.run([sys.executable, "-B", str(ROOT / "scripts/check_photoshop_panel.py"),
                            "--scene", scene], check=True, stdout=subprocess.DEVNULL)
        except subprocess.CalledProcessError:
            failures.append(scene)
            print(f"{scene}: FAILED", flush=True)
            sleep(1.5)
            continue
        report = json.loads((results / f"{prefix}-panel.json").read_bytes())
        copy(results / report["comparison"], f"{scene}.png")
        copy(results / f"{prefix}-dialog.png", f"{scene}-photoshop.png")
        copy(reference_path(scene), f"{scene}-krita.png")
        if scene == "live":
            copy(results / "photoshop-live-progress.png", "live-progress-photoshop.png")
        if scene == "style-settings":
            copy(results / "photoshop-style-lora-reopen.png", "style-lora-reopen-photoshop.png")
        if scene == "generation":
            copy(results / "photoshop-generation-refine.png", "generation-refine-photoshop.png")
            copy(results / "toolbar-icons.png", "toolbar-icons.png")
        print(f"{scene}: OK", flush=True)
        sleep(1.5)
    for scene in SCENES:
        if (target / f"{scene}.png").is_file():
            sections.append(f"- {LABELS[scene]} [并排]({scene}.png) · [Krita]({scene}-krita.png) · [Photoshop]({scene}-photoshop.png)")

    copy(reference_path("connection").with_name("settings-full.png"), "settings-full-krita.png")
    text = [f"# {version} 原生界面对照", "",
            "左侧是 Krita AI Diffusion 1.53.0 的原版 Qt 控件，由本机上游测试宿主打开。右侧是在 Photoshop 24.7 本机脚本窗口加载安装包后的截图。两侧位图均来自原生控件。", "",
            "连接页在测试窗口读取本机服务的目录响应。实际安装的停靠面板及其 Adobe 网络授权需要实机另测。", "",
            "原版完整设置窗口见 [Krita 设置](settings-full-krita.png)。本版连接区当前仅支持本机自建服务。", "",
            *sections]
    if (target / "live-progress-photoshop.png").is_file():
        text += ["", "[Photoshop 实时进度实机截图](live-progress-photoshop.png)，由测试队列返回 42%，未提交生图。"]
    if (target / "generation-refine-photoshop.png").is_file():
        text += ["", "[Photoshop 优化按钮实机截图](generation-refine-photoshop.png)，强度设为 30%。"]
    if (target / "toolbar-icons.png").is_file():
        text += ["", "[设置、控制层、区域图标放大对照](toolbar-icons.png)。"]
    if (target / "style-lora-reopen-photoshop.png").is_file():
        text += ["", "[重新打开时 LoRA 仍勾选的实机截图](style-lora-reopen-photoshop.png)。使用测试风格。"]
    missing = [LABELS[scene] for scene in SCENES if not (target / f"{scene}.png").is_file()]
    if missing:
        text += ["", "尚缺截图为 " + "、".join(missing) + "。"]
    if failures:
        text += ["", "本次采集失败为 " + "、".join(LABELS[scene] for scene in failures) + "。"]
    (target / "README.md").write_text("\n".join(text)+"\n", encoding="utf-8")
    if failures or missing:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
