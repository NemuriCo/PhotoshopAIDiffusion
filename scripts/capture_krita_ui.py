"""Render the pinned plugin's actual Qt widgets using its own design-preview host."""
from pathlib import Path
import shutil
import sys
from time import monotonic, sleep

from PyQt5.QtGui import QColor, QFont, QFontDatabase, QPalette
from PyQt5.QtWidgets import QApplication


ROOT = Path(__file__).resolve().parents[1]
REF = ROOT / "reference/krita-ai-diffusion"
PREVIEW = ROOT / ".runtime/ui-review/krita-1.53.0"


def main(widths):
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
    import krita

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
        widget = GenerationWidget()
        upscale = UpscaleWidget()
        doc = krita.Krita.instance().openDocument("ui-review.kra")
        doc.resizeImage(0,0,512,512)
        model: DocumentModel = root.model_for_active_document()
        model.style = Styles.list().find("built-in/digital-artwork-xl.json")
        widget.model = model
        upscale.model = model
        if widget.style_select._combo.currentData() != model.style.filename:
            raise ValueError("Original style picker did not select the comparison preset")
        model.fixed_seed, model.seed = True, 42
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
                if not panel.grab().save(str(PREVIEW / f"{name}-{width}.png")):
                    raise OSError("Writing Qt screenshot failed")
            panel.hide()
    finally:
        finish(root.connection.disconnect())


if __name__ == "__main__":
    main([int(arg) for arg in sys.argv[1:]])
