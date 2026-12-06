"""Render the pinned plugin's actual Qt widgets using its own design-preview host."""
from pathlib import Path
import json
import shutil
import sys
from time import monotonic, sleep

from PyQt5.QtCore import QByteArray, QPoint, QCoreApplication, QEvent
from PyQt5.QtGui import QColor, QFont, QFontDatabase, QFontMetrics, QPalette
from PyQt5.QtWidgets import QApplication


ROOT = Path(__file__).resolve().parents[1]
REF = ROOT / "reference/krita-ai-diffusion"
PREVIEW = ROOT / ".runtime/ui-review/krita-1.53.0"


def main(widths, project_profile=False):
    if PREVIEW.resolve() != PREVIEW:
        raise ValueError("Unexpected linked preview directory")
    # Upstream's design host places .appdata beside ai_diffusion. Give it a private copy.
    shutil.copytree(REF / "ai_diffusion", PREVIEW / "ai_diffusion", dirs_exist_ok=True,
                    ignore=shutil.ignore_patterns(".git", "__pycache__", "debugpy"))
    sys.path[:0] = [str(PREVIEW), str(REF / "tests/mock")]
    qt = QApplication(["krita-ui-review", "-platform", "offscreen", "-style", "Fusion"])
    if QFontDatabase.addApplicationFont("C:/Windows/Fonts/msyh.ttc") < 0:
        raise ValueError("Chinese font unavailable")
    qt.setFont(QFont("Microsoft YaHei UI", 9))
    palette = qt.palette()
    for role,color in [(QPalette.Window,"#464646"),(QPalette.Button,"#464646"),(QPalette.Base,"#383838"),
                       (QPalette.Text,"#eee"),(QPalette.ButtonText,"#eee"),(QPalette.WindowText,"#eee"),
                       (QPalette.Highlight,"#5a829e")]:
        palette.setColor(role,QColor(color))
    qt.setPalette(palette)
    from ai_diffusion.localization import Localization
    Localization.current = Localization.load("zh-cn", PREVIEW / "ai_diffusion/language/zh-cn.json")
    from ai_diffusion import eventloop
    from ai_diffusion.backend.comfy_client import ComfyClient
    from ai_diffusion.model.model import DocumentModel, Workspace
    from ai_diffusion.model.root import root
    from ai_diffusion.settings import ServerMode, settings
    from ai_diffusion.style import Styles
    from ai_diffusion.ui.generation import GenerationWidget
    from ai_diffusion.ui.upscale import UpscaleWidget
    from ai_diffusion.ui.live import LiveWidget
    from ai_diffusion.ui.animation import AnimationWidget
    from ai_diffusion.ui.custom_workflow import CustomWorkflowWidget
    import krita

    if project_profile:
        data = ROOT / ".runtime/data"
        sandbox = PREVIEW / ".appdata"
        if (sandbox.resolve() != sandbox or Styles.default_user_folder != sandbox / "styles"
                or Styles.default_user_folder.resolve() != Styles.default_user_folder
                or (sandbox / "settings.json").resolve() != sandbox / "settings.json"):
            raise ValueError("Unexpected isolated Krita profile")
        Styles.default_user_folder.mkdir(exist_ok=True)
        for preset in (data / "styles").glob("*.json"):
            target = Styles.default_user_folder / preset.name
            if target.resolve() != target:
                raise ValueError("Unexpected linked preview preset")
            shutil.copyfile(preset,target)
        shutil.copyfile(data / "settings.json", sandbox / "settings.json")
        settings.load()
    settings.auto_update = False
    settings.server_mode = ServerMode.external
    settings.check_server_resources = False
    eventloop.setup()
    root.init()
    def finish(future):
        task = eventloop.run(future)
        deadline = monotonic()+25
        while not task.done():
            if monotonic() > deadline:
                raise TimeoutError("Krita UI preview timed out")
            qt.processEvents()
            sleep(.005)
        return task.result()
    finish(root.connection._connect(ComfyClient("http://127.0.0.1:8188")))
    if not root.connection.client_if_connected:
        raise RuntimeError(root.connection.error)
    try:
        from ai_diffusion.ui.settings import SettingsDialog
        settings.server_url = "127.0.0.1:8188"
        dialog = SettingsDialog(root.server)
        dialog.resize(1050,660)
        dialog.show()
        qt.processEvents()
        if not dialog.grab().save(str(PREVIEW / "settings-full.png")):
            raise OSError("Writing original settings screenshot failed")
        for i, name in enumerate(("connection", "style-settings", "diffusion-settings",
                                  "interface-settings", "performance-settings", "plugin-settings")):
            dialog._list.setCurrentRow(i)
            if name == "style-settings":
                dialog.styles.current_style = Styles.list().find("built-in/digital-artwork-xl.json")
            qt.processEvents()
            if not dialog.grab().save(str(PREVIEW / f"{name}-window.png")):
                raise OSError(f"Writing original {name} dialog failed")
            if not dialog._stack.currentWidget().grab().save(str(PREVIEW / f"{name}.png")):
                raise OSError(f"Writing original settings screenshot failed: {name}")
        dialog.hide()
        widget = GenerationWidget()
        upscale = UpscaleWidget()
        live = LiveWidget()
        animation = AnimationWidget()
        custom_graph = CustomWorkflowWidget()
        doc = krita.Krita.instance().openDocument("ui-review.kra")
        doc.resizeImage(0,0,512,512)
        model: DocumentModel = root.model_for_active_document()
        model.style = Styles.list().find("built-in/digital-artwork-xl.json")
        widget.model = model
        upscale.model = model
        if widget.style_select._combo.currentData() != model.style.filename:
            raise ValueError("Original style picker did not select the comparison preset")
        model.fixed_seed, model.seed = True, 42
        live.model = model
        model.workspace = Workspace.live
        live.show()
        for width in widths:
            live.resize(width,300)
            qt.processEvents()
            if not live.grab().save(str(PREVIEW / f"live-{width}.png")):
                raise OSError("Writing original live screenshot failed")
        strength_steps = []
        for step in [1, 1, -1]:
            live.strength_slider._input.stepBy(step)
            strength_steps.append(live.strength_slider._input.value())
        model.live.strength = .3
        from PyQt5.QtCore import Qt
        from PyQt5.QtTest import QTest
        slider_steps = []
        slider = live.strength_slider._slider
        for key in [Qt.Key_Home, Qt.Key_Right, Qt.Key_PageUp, Qt.Key_End, Qt.Key_Left]:
            QTest.keyClick(slider, key)
            slider_steps.append(slider.value())
        model.live.strength = .3
        (PREVIEW / "live.json").write_text(json.dumps({
            "sliderSteps": slider_steps, "strengthSteps": strength_steps, "record":live.record_button.toolTip(), "play":live.active_button.toolTip(), "apply":live.apply_button.toolTip(),
            "layer":live.apply_layer_button.toolTip(), "seed":int(live.seed_input.value()),
            "strength":round(model.live.strength*100)}), "utf-8")
        live.hide()
        animation.model = model
        model.workspace = Workspace.animation
        animation.show()
        for scene, button in [("animation", animation.batch_mode_button), ("frame", animation.frame_mode_button)]:
            button.click()
            qt.processEvents()
            if model.animation.batch_mode != (scene == "animation") or animation.target_layer.isVisible() != (scene == "frame"):
                raise ValueError("Original animation mode did not switch")
            quality = animation.style_select._quality_combo
            (PREVIEW / f"{scene}.json").write_text(json.dumps({
                "radios":[animation.batch_mode_button.text(), animation.frame_mode_button.text()],
                "batch":animation.batch_mode_button.isChecked(), "quality":quality.currentText(),
                "options":[quality.itemText(i) for i in range(quality.count())],
                "action":animation.generate_button.text(), "tip":animation.generate_button.toolTip(),
                "target":animation.target_layer.currentText() if animation.target_layer.isVisible() else None
            },ensure_ascii=False),"utf-8")
            for width in widths:
                animation.resize(width, 330)
                qt.processEvents()
                fields={"workspace":animation.workspace_select,"style":animation.style_select._combo,"animationQuality":quality,
                        "positive":animation.prompt_textbox,"strength":animation.strength_slider._slider,
                        "strengthValue":animation.strength_slider._input,"addControl":animation.add_control_button,
                        "batchModeLabel":animation.batch_mode_button, "frameModeLabel":animation.frame_mode_button,
                        "generate":animation.generate_button,"queueToggle":animation.queue_button,
                        "progress":animation.progress_bar}
                if scene=="frame":
                    fields["animationTarget"]=animation.target_layer
                boxes={}
                for key,control in fields.items():
                    pos=control.mapTo(animation,QPoint())
                    boxes[key]=[pos.x(),pos.y(),control.width(),control.height()]
                (PREVIEW / f"{scene}-geometry-{animation.width()}.json").write_text(json.dumps(boxes),"utf-8")
                if not animation.grab().save(str(PREVIEW / f"{scene}-{width}.png")):
                    raise OSError("Writing original animation screenshot failed")
        animation.hide()
        model.workspace = Workspace.custom
        custom_graph.model = model
        example = PREVIEW / "workflow-custom.json"
        shutil.copyfile(REF / "tests/data/workflow-custom.json", example)
        root.workflows._process_file(example)
        model.custom.workflow_id = example.stem
        custom_graph.show()
        qt.processEvents()
        params = custom_graph._params_widget
        if not params or custom_graph._workflow_select.currentText() != example.stem:
            raise ValueError("Original custom workflow or parameter form did not load")
        original_values = dict(params.value)
        steps = params._widgets["2. Detail/2. Steps"]
        steps._widget.stepBy(2)
        qt.processEvents()
        if steps.value != 14 or model.custom.params["2. Detail/2. Steps"] != 14:
            raise ValueError("Original custom workflow input did not update")
        params._reset_button.click()
        qt.processEvents()
        if params.value != original_values:
            raise ValueError("Original custom workflow reset did not restore parameter defaults")
        fields = {"workspace":custom_graph._workspace_select, "workflow":custom_graph._workflow_select,
                  "importWorkflow":custom_graph._import_workflow_button, "saveWorkflow":custom_graph._save_workflow_button,
                  "deleteWorkflow":custom_graph._delete_workflow_button, "openComfy":custom_graph._open_webui_button,
                  "graphSettings":custom_graph._open_settings_button, "generate":custom_graph._generate_button,
                  "mode":custom_graph._mode_button, "queueToggle":custom_graph._queue_button, "progress":custom_graph._progress_bar}
        (PREVIEW / "graph.json").write_text(json.dumps({
            "workflow":example.stem, "params":original_values, "actions":[a.text() for a in custom_graph._generate_menu.actions()],
            "tooltips":{k:v.toolTip() for k,v in fields.items() if v.toolTip()},
        }, ensure_ascii=False, indent=2),"utf-8")
        for width in widths:
            custom_graph.resize(width,380)
            qt.processEvents()
            boxes = {}
            for key, control in fields.items():
                pos = control.mapTo(custom_graph,QPoint())
                boxes[key] = [pos.x(),pos.y(),control.width(),control.height()]
            (PREVIEW / f"graph-geometry-{custom_graph.width()}.json").write_text(json.dumps(boxes),"utf-8")
            if not custom_graph.grab().save(str(PREVIEW / f"graph-{width}.png")):
                raise OSError("Writing original custom workflow screenshot failed")
        custom_graph.hide()
        model.workspace = Workspace.generation
        model.strength = .67
        amounts = []
        for step in [1, 1, -1]:
            widget.strength_slider._input.stepBy(step)
            amounts.append(widget.strength_slider._input.value())
        (PREVIEW / "generation-strength.json").write_text(json.dumps(amounts), "utf-8")
        model.strength = 1.0
        combo = widget.style_select._combo
        from ai_diffusion.ui import theme
        icon_names = [p.stem.removesuffix("-dark") for p in (REF / "ai_diffusion/icons").glob("sd-version-*-dark.svg")]
        icons = {name:theme.icon(name).pixmap(16,16).toImage() for name in [*icon_names,"warning"]}
        rows = []
        for i in range(combo.count()):
            if not combo.itemData(i):
                rows.append(None)
                continue
            image = combo.itemIcon(i).pixmap(16,16).toImage()
            name = next(name for name, rendered in icons.items() if rendered == image)
            rows.append([combo.itemData(i), combo.itemText(i), name])
        (PREVIEW / "styles.json").write_text(json.dumps(rows, ensure_ascii=False), "utf-8")
        widget.show()
        for width in widths:
            widget.resize(width,240)
            qt.processEvents()
            combo.showPopup()
            qt.processEvents()
            if not combo.view().window().grab().save(str(PREVIEW / f"styles-{width}.png")):
                raise OSError("Writing original style picker screenshot failed")
            combo.hidePopup()
        prompt = widget.region_prompt._prompt
        initial_prompt_lines = settings.prompt_line_count
        spacing = QFontMetrics(prompt.positive.document().defaultFont()).lineSpacing()
        prompt.positive.handle_dragged.emit(4 * spacing + 5)
        settings.show_negative_prompt = True
        qt.processEvents()
        if prompt.positive.line_count != 4 or not prompt.negative.is_resizable:
            raise ValueError("Original prompt controls did not resize")
        (PREVIEW / "prompts.json").write_text(json.dumps({
            "lines":prompt.positive.line_count, "lineSpacing":spacing,
            "positive":prompt.positive.height(), "negative":prompt.negative.height()}), "utf-8")
        for width in widths:
            widget.resize(width,240)
            qt.processEvents()
            if not widget.grab().save(str(PREVIEW / f"prompts-{width}.png")):
                raise OSError("Writing original prompt screenshot failed")
        settings.show_negative_prompt = False
        settings.prompt_line_count = initial_prompt_lines
        widget.hide()
        for name, panel, height in [("generation",widget,240),("queue",widget.queue_button._popup,0),
                                    ("upscale",upscale,360)]:
            if name == "upscale":
                model.workspace = Workspace.upscaling
                upscale.update_models()
            if name == "queue":
                panel.model = model
            panel.show()
            for width in widths:
                panel.resize(width,height or panel.sizeHint().height())
                qt.processEvents()
                if name == "generation":
                    controls = {"workspace":widget.workspace_select, "style":widget.style_select._combo,
                                "positive":prompt.positive, "strength":widget.strength_slider._slider,
                                "strengthValue":widget.strength_slider._input, "addControl":widget.add_control_button,
                                "addRegion":widget.add_region_button, "generate":widget.generate_button,
                                "mode":widget.inpaint_mode_button, "queueToggle":widget.queue_button,
                                "progress":widget.progress_bar}
                    geometry = {}
                    for key, control in controls.items():
                        origin = control.mapTo(widget, QPoint())
                        geometry[key] = [origin.x(), origin.y(), control.width(), control.height()]
                    (PREVIEW / f"geometry-{width}.json").write_text(json.dumps(geometry), "utf-8")
                if not panel.grab().save(str(PREVIEW / f"{name}-{width}.png")):
                    raise OSError("Writing Qt screenshot failed")
            panel.hide()
        model.workspace = Workspace.generation
        selection = krita.Selection()
        selection.setPixelData(QByteArray(bytes([255]) * 256**2), 128, 128, 256, 256)
        doc.setSelection(selection)
        model.document._poll()
        widget.update_generate_options()
        menu = widget.inpaint_menu
        menu.actions()[-2].setEnabled(model.can_edit)
        (PREVIEW / "modes.json").write_text(json.dumps(
            [[a.text(), a.isEnabled()] for a in menu.actions()], ensure_ascii=False), "utf-8")
        menu.ensurePolished()
        for width in widths:
            menu.setFixedWidth(width)
            menu.resize(width, menu.sizeHint().height())
            if not menu.grab().save(str(PREVIEW / f"modes-{width}.png")):
                raise OSError("Writing Qt menu screenshot failed")
        from ai_diffusion.backend.api import InpaintMode
        model.inpaint.mode = InpaintMode.add_object
        widget.update_generate_options()
        widget.show()
        for width in widths:
            widget.resize(width,240)
            qt.processEvents()
            if not widget.grab().save(str(PREVIEW / f"inpaint-capture-{width}.png")):
                raise OSError("Writing original Add Content screenshot failed")
        menu.actions()[-1].trigger()
        widget.show()
        if not widget.custom_inpaint.isVisible():
            raise ValueError("Original custom inpaint controls did not open")
        custom = widget.custom_inpaint
        state = [[box.text(), box.isChecked(), box.isEnabled()] for box in
                 (custom.use_inpaint_button, custom.use_prompt_focus_button, custom.edit_mode_switch)]
        state += [[box.currentText(), box.isEnabled()] for box in (custom.fill_mode_combo, custom.context_combo)]
        (PREVIEW / "custom.json").write_text(json.dumps(state, ensure_ascii=False), "utf-8")
        for width in widths:
            widget.resize(width, 240)
            qt.processEvents()
            if not widget.grab().save(str(PREVIEW / f"custom-{width}.png")):
                raise OSError("Writing custom inpaint screenshot failed")
        capture_history(qt,widths,model.style.filename)
        from ai_diffusion.backend.resources import ControlMode
        doc.setSelection(None)
        model.document._poll()
        model.inpaint.mode = InpaintMode.automatic
        def settle_regions():
            # The normal Qt event loop destroys obsolete region/control widgets after the slot returns.
            qt.processEvents()
            QCoreApplication.sendPostedEvents(None,QEvent.DeferredDelete)
            qt.processEvents()
        # The design host returns an uninitialized QImage from Node.thumbnail. Supply
        # the host pixels here and keep RegionThumbnailWidget's geometry and painting intact.
        from PyQt5.QtCore import QRect
        from PyQt5.QtGui import QImage, QPainter
        fixture = {"流水":{"area":[224,288,224,160],"color":[48,166,214]},
                   "石桥":{"area":[48,64,192,144],"color":[220,136,69],"repaint":[100,205,110]}}
        (PREVIEW/"region-thumbnail-fixture.json").write_text(json.dumps(fixture,ensure_ascii=False),"utf-8")
        doc.rootNode().bounds = lambda: QRect(0,0,512,512)
        def paint_region(layer,repaint=False):
            sample=fixture[layer.name]
            x,y,w,h=sample["area"]
            image=QImage(w,h,QImage.Format_ARGB32)
            color=sample["repaint" if repaint else "color"]
            image.fill(QColor(*color))
            painter=QPainter(image)
            painter.setCompositionMode(QPainter.CompositionMode_Source)
            painter.fillRect(w//2,0,w//2,h,QColor(*color,128))
            painter.fillRect(w//4,h//4,w//4,h//2,Qt.transparent)
            painter.end()
            layer.node.setPixelData(QByteArray(image.constBits().asstring(image.byteCount())),x,y,w,h)
            layer.node.thumbnail=lambda width,height: image.scaled(width,height,Qt.KeepAspectRatio,Qt.SmoothTransformation)

        layer = model.layers.create("流水")
        paint_region(layer)
        model.layers.active = layer
        region = model.regions.create_region(group=False)
        region.positive = "流水"
        model.regions.active = region
        control = region.control.emplace()
        control.mode = ControlMode.segmentation
        widget.update_generate_options()
        widget.show()
        widget.resize(360, 420)
        settle_regions()
        widget.resize(360,420)
        settle_regions()
        if not widget.grab().save(str(PREVIEW/"regions-360.png")):
            raise OSError("保存原版区域与控制层截图失败")
        from ai_diffusion.ui.control import ControlWidget
        editor = next(w for w in widget.findChildren(ControlWidget) if w._control is control and w.isVisible())
        editor.expand_button.click()
        editor.custom_checkbox.click()
        editor.strength_slider.setValue(38)
        editor.range_slider.setInterval(2,16)
        widget.resize(360,520)
        settle_regions()
        widget.resize(360,520)
        settle_regions()
        if (not editor.range_slider.isVisible() or not control.use_custom_strength or
                (control.strength,control.start,control.end)!=(38,.1,.8)):
            raise ValueError("原版高级设置未进入指定状态")
        if not widget.grab().save(str(PREVIEW/"control-values.png")):
            raise OSError("原版高级设置截图失败")
        # Keep the peer regional control visible as a glyph in its inactive prompt row.
        editor.expand_button.click()
        model.regions.positive = "雨后的河岸"
        stone = model.layers.create("石桥")
        paint_region(stone)
        model.layers.active = stone
        other = model.regions.create_region(group=False)
        other.positive = "石拱桥"
        for scene, active in (("region-switch",other),("region-only",other),("region-refine",other),("region-common",model.regions),("region-repaint",other)):
            if scene=="region-repaint":
                paint_region(stone,repaint=True)
            model.regions.active = active
            model.region_only=scene in ("region-only","region-refine")
            model.strength=.55 if scene=="region-refine" else 1
            widget.update_generate_options()
            settle_regions()
            widget.resize(360,420)
            settle_regions()
            panel = widget.region_prompt
            def measure(node):
                pos = node.mapTo(widget,QPoint(0,0))
                return [pos.x(),pos.y(),node.width(),node.height()]
            geometry = {"header":measure(panel._prompt._header), "editor":measure(panel._prompt.positive),
                        "previews":[measure(row) for row in panel._inactive_regions],
                        "generate":measure(widget.generate_button),"regionMask":measure(widget.region_mask_button),
                        "operation":widget.generate_button.operation,"tooltip":widget.region_mask_button.toolTip(),
                        "regionMenu":[a.text() for a in (widget.refine_region_menu if model.strength<1 else widget.generate_region_menu).actions()]}
            from ai_diffusion.ui.region import RegionThumbnailWidget
            geometry["thumbnails"]={}
            for thumb in panel.findChildren(RegionThumbnailWidget):
                if thumb.isVisible():
                    geometry["thumbnails"][thumb.toolTip()]=measure(thumb)
            (PREVIEW/(scene+".json")).write_text(json.dumps(geometry),"utf-8")
            if not widget.grab().save(str(PREVIEW/(scene+".png"))):
                raise OSError("无法保存区域切换的原版截图")
    finally:
        finish(root.connection.disconnect())


def capture_history(qt,widths,style):
    from datetime import datetime
    from types import SimpleNamespace
    from unittest.mock import patch
    from PyQt5.QtGui import QImage
    from PyQt5.QtWidgets import QMenu
    from ai_diffusion.image import Bounds, Image, ImageCollection
    from ai_diffusion.model.jobs import Job, JobKind, JobParams, JobQueue
    from ai_diffusion.ui.generation import HistoryWidget
    queue=JobQueue()
    history=HistoryWidget(None)
    history.model_=SimpleNamespace(jobs=queue,document=SimpleNamespace(filename=""))
    title="雨后的上海"
    metadata={"prompt":title,"negative_prompt":"文字","style":style,"strength":1}
    moment=datetime.now().replace(hour=10,minute=24,second=0,microsecond=0)
    for index,(color,accent) in enumerate([("#38546b","#93b4bb"),("#4d475d","#cf9c88")]):
        raw=QImage(96,96,QImage.Format_RGB32)
        raw.fill(QColor(color))
        for x in range(16,80):
            for y in range(16,80):
                if (x-48)**2+(y-48)**2<25**2:raw.setPixelColor(x,y,QColor(accent))
        raw.save(str(PREVIEW/f"history-sample-{index}.png"))
        job=queue.add_job(Job(f"history-{index}",JobKind.diffusion,JobParams(Bounds(0,0,96,96),title,metadata=metadata,seed=42+index)))
        job.timestamp=moment;queue.set_results(job,ImageCollection([Image(raw)]));queue.notify_finished(job)
    queue.select("history-1",0)
    history.show()
    rect=lambda r:[r.x(),r.y(),r.width(),r.height()]
    result={"header":history.item(0).text(),"timestamp":int(moment.timestamp()*1000),"metadata":metadata}
    for width in widths:
        history.resize(width,145)
        qt.processEvents()
        history.update_apply_button()
        result["rects"]=[rect(history.visualItemRect(history.item(i))) for i in range(history.count())]
        if not history.grab().save(str(PREVIEW/f"history-{width}.png")):raise OSError("历史截图失败")
    def capture_menu(menu,*_):
        result["actions"]=[[a.text(),a.isEnabled()] for a in menu.actions() if not a.isSeparator()]
        menu.ensurePolished();menu.resize(menu.sizeHint())
        menu.grab().save(str(PREVIEW/"history-menu.png"))
    with patch.object(QMenu,"exec",capture_menu):
        history._show_context_menu(history.visualItemRect(history.item(2)).center())
    (PREVIEW/"history.json").write_text(json.dumps(result,ensure_ascii=False),"utf-8")
    history.hide()


if __name__ == "__main__":
    main([int(arg) for arg in sys.argv[1:] if arg != "--project-profile"],
         project_profile="--project-profile" in sys.argv[1:])
