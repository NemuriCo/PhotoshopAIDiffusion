"""Compare shipped panels with the screenshot in the pinned Krita tree without inference."""
import argparse
import asyncio
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from aiohttp import ClientSession, web
from aiohttp.test_utils import TestServer
from PyQt5.QtCore import Qt
from PyQt5.QtGui import QColor, QFont, QFontDatabase, QGuiApplication, QImage, QPainter
from check_ui_icons import toolbar_icons
from graph_review import graph_responses
from history_review import history_fixture
import sys


ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / ".runtime/ui-review"
STYLE = "built-in/digital-artwork-xl.json"
BROWSER_CSS = """
:root {color-scheme:dark;--uxp-host-text-color:#eee;--uxp-host-border-color:#555}
html {background:#464646;font:12px 'Microsoft YaHei UI',sans-serif} body {margin:0}
button, input, select, textarea {font:inherit;color:inherit;box-sizing:border-box}
button, select, input[type=number] {min-height:24px} button img {vertical-align:middle}
sp-slider {display:block} sp-slider input {margin:0}
sp-progressbar {display:block;background:#333;min-height:6px}
"""


def compose(reference, capture, version, width, output):
    panel = QImage.fromData(capture, "PNG")
    if panel.isNull() or panel.width() != width:
        raise ValueError("Unexpected panel capture dimensions")
    gap = 20
    left_column=max(reference.width(),285)
    result = QImage(left_column + max(width,285) + 3*gap, max(reference.height(),panel.height())+112,
                    QImage.Format_RGB32)
    result.fill(QColor("#242424"))
    p = QPainter(result)
    p.setPen(Qt.white)
    p.setFont(QFont("Microsoft YaHei UI", 12))
    p.drawText(gap, 26, "Krita AI Diffusion  v1.53.0")
    right = left_column + 2*gap
    p.drawText(right, 26, "Photoshop 移植版  " + version)
    p.setFont(QFont("Microsoft YaHei UI", 9))
    p.setPen(QColor("#c3c3c3"))
    p.drawText(gap, 49, f"原版 Qt 控件 · 上游测试宿主 · 简体中文 · {reference.width()} px")
    p.drawText(right, 49, f"安装包浏览器渲染 · 中文 · {width} px")
    p.drawImage(gap, 66, reference)
    p.drawImage(right, 66, panel)
    p.drawText(gap, result.height()-16, "原图按实际像素并排。右侧使用浏览器控件替代宿主控件，未在 Photoshop 截屏。")
    p.end()
    if not result.save(str(output)):
        raise OSError(output)


class DevTools:
    def __init__(self, socket):
        self.socket = socket
        self.sequence = 0

    async def call(self, method, **params):
        self.sequence += 1
        await self.socket.send_json(dict(id=self.sequence, method=method, params=params))
        while True:
            message = await asyncio.wait_for(self.socket.receive_json(), 15)
            if message.get("id") == self.sequence:
                if "error" in message:
                    raise RuntimeError(message["error"])
                return message["result"]

    async def evaluate(self, expression):
        data = await self.call("Runtime.evaluate", expression=expression, returnByValue=True, awaitPromise=True)
        if "exceptionDetails" in data:
            raise ValueError(data["exceptionDetails"])
        return data["result"].get("value")

    async def click_visible(self, selector):
        point = await self.evaluate(f"""(() => {{
          const el = document.querySelector({json.dumps(selector)});
          const r = el.getBoundingClientRect(), x = r.left+r.width/2, y = r.top+r.height/2;
          if (!el.contains(document.elementFromPoint(x,y))) throw Error('Control is obscured');
          return {{x,y}};
        }})()""")
        for kind in ("mousePressed","mouseReleased"):
            await self.call("Input.dispatchMouseEvent", type=kind,button="left",clickCount=1,**point)


async def compare(widths, versions):
    subprocess.run([sys.executable, "-B", str(ROOT / "scripts/capture_krita_ui.py"), *map(str,widths)],check=True)
    sources = {}
    packages = ROOT / "dist/packages"
    for archive in sorted((*packages.glob("PhotoshopAIDiffusion-*.ccx"), *packages.glob("AI-Diffusion-*.ccx"))):
        with ZipFile(archive) as z:
            version = json.loads(z.read("manifest.json"))["version"]
            if not versions or version in versions:
                sources[version] = (archive, {name:z.read(name) for name in z.namelist()})
    if not sources or set(versions) - set(sources):
        raise ValueError("Build the requested CCX first")
    browser = next((p for env, exe in [("ProgramFiles","Google/Chrome/Application/chrome.exe"),
                                        ("ProgramFiles(x86)","Microsoft/Edge/Application/msedge.exe")]
                    if (p := Path(os.environ[env]) / exe).is_file()), None)
    if not browser:
        raise ValueError("Chrome or Edge is required for offline layout review")
    if WORK.resolve() != WORK:
        raise ValueError("Unexpected linked review directory")
    WORK.mkdir(parents=True, exist_ok=True)
    # Use a unique profile. Keep browser state in the project, outside the release archive.
    profile_dir = TemporaryDirectory(prefix="chromium-",dir=WORK,ignore_cleanup_errors=True)
    profile = Path(profile_dir.name)
    shim = (ROOT / "scripts/history_review_host.js").read_text("utf-8")+(ROOT / "scripts/ui_review_host.js").read_text("utf-8")
    async with ClientSession() as session:
        responses = {}
        for method,path in [("GET","/health"),("POST","/connect"),("GET","/jobs")]:
            async with session.request(method, "http://127.0.0.1:7823"+path, headers={"X-Photoshop-AI":"1"}) as r:
                r.raise_for_status()
                responses[method+" "+path] = await r.json()
        if any("graph.js" in files for _, files in sources.values()):
            responses.update(graph_responses(responses["POST /connect"]["comfy"]))
        if not any(s["id"] == STYLE for s in responses["POST /connect"]["styles"]):
            raise ValueError("The baseline style is unavailable")

        async def asset(request):
            version, name = request.match_info["version"], request.match_info["name"]
            files = sources[version][1]
            if name == "index.html":
                code = {k:v.decode() for k,v in files.items() if k.endswith((".js",".json"))}
                bootstrap = "window.panelSources="+json.dumps(code)+";window.panelResponses="+json.dumps(responses)+";"
                if "history.js" in files:
                    bootstrap += "window.historyFixture="+json.dumps(history_fixture())+";"
                html = files[name].decode().replace("<head>", "<head><style>"+BROWSER_CSS+"</style>")
                html = html.replace('<script src="entry.js">', "<script>"+bootstrap.replace("</","<\\/")+shim+"</script>"+'<script src="entry.js">')
                return web.Response(text=html,content_type="text/html")
            if name not in files:
                raise web.HTTPNotFound()
            kind = {".svg":"image/svg+xml", ".png":"image/png", ".css":"text/css"}.get(Path(name).suffix, "text/javascript")
            return web.Response(body=files[name],content_type=kind)

        app = web.Application()
        app.router.add_get("/{version}/{name:.*}",asset)
        async with TestServer(app) as server:
            flags = ["--headless","--disable-gpu","--disable-background-networking","--disable-extensions",
                     "--no-first-run","--no-default-browser-check","--remote-debugging-port=0",
                     "--user-data-dir="+str(profile),"about:blank"]
            process = subprocess.Popen([str(browser),*flags], env=os.environ | {"TEMP":str(WORK),"TMP":str(WORK)},
                                       creationflags=subprocess.CREATE_NO_WINDOW, stderr=subprocess.DEVNULL)
            try:
                async with asyncio.timeout(20):
                    while not (profile / "DevToolsActivePort").exists():
                        if process.poll() is not None:
                            raise RuntimeError(f"Browser exited with {process.returncode}")
                        await asyncio.sleep(.1)
                port = (profile/"DevToolsActivePort").read_text().splitlines()[0]
                async with session.get("http://127.0.0.1:"+port+"/json/list") as r:
                    tab = next(t for t in await r.json() if t["type"]=="page")
                async with session.ws_connect(tab["webSocketDebuggerUrl"],max_msg_size=8*1024**2) as socket:
                    dev = DevTools(socket)
                    for version,(archive,files) in sources.items():
                        await dev.call("Page.navigate", url=str(server.make_url("/"+version+"/index.html")))
                        async with asyncio.timeout(12):
                            while not await dev.evaluate("location.pathname === '/"+version+"/index.html' && document.readyState === 'complete' && !!document.getElementById('connect')"):
                                await asyncio.sleep(.1)
                        await dev.evaluate("""(async () => {
                          const el = id => document.getElementById(id);
                          el('lang').value='zh'; el('lang').dispatchEvent(new Event('change'));
                          if (!el('styleMenu') && !el('style').value && !el('connect').disabled) el('connect').click();
                        })()""")
                        style_picker = "style-picker.js" in files
                        selector = f'#styleMenu [data-style-id="{STYLE}"]'
                        ready = (f"!!document.querySelector('{selector}')" if style_picker else
                                 f"Array.from(document.getElementById('style').options).some(o => o.value === '{STYLE}')")
                        async with asyncio.timeout(10):
                            while not await dev.evaluate(ready):
                                await asyncio.sleep(.1)
                        if style_picker:
                            async with asyncio.timeout(8):
                                while not await dev.evaluate("!document.getElementById('generate').disabled"):
                                    await asyncio.sleep(.05)
                            await dev.click_visible("#style")
                            await dev.click_visible(selector)
                        else:
                            await dev.evaluate(f"document.getElementById('style').value='{STYLE}';document.getElementById('style').dispatchEvent(new Event('change'))")
                        if "generation.js" in files:
                            async with asyncio.timeout(8):
                                while not await dev.evaluate("!document.getElementById('generate').disabled"):
                                    await asyncio.sleep(.05)
                        directory = ROOT / "docs/ui" / version
                        if directory.resolve() != directory:
                            raise ValueError("Unexpected linked output directory")
                        directory.mkdir(parents=True,exist_ok=True)
                        scenes = ["generation"]
                        if style_picker:
                            scenes.append("styles")
                        if "prompt.js" in files:
                            scenes.append("prompts")
                        if "queue.js" in files:
                            scenes.append("queue")
                        if "upscale.js" in files:
                            scenes.append("upscale")
                        if "generation.js" in files:
                            scenes.extend(["modes", "custom"])
                        if "live.js" in files:
                            scenes.append("live")
                        if "animation.js" in files:
                            scenes.extend(["animation","frame"])
                        if "graph.js" in files:
                            scenes.append("graph")
                        if "history.js" in files:
                            scenes.extend(["history","history-menu"])
                        measurements = {}
                        animation_geometry = {}
                        graph_geometry = {}
                        for scene in scenes:
                            if scene=="history":
                                await dev.evaluate("""(async()=>{
                                  const el=id=>document.getElementById(id);
                                  window.reviewHistoryIds=[];window.reviewSelection=undefined;
                                  el('workspace').click();el('chooseGeneration').click();document.dispatchEvent(new Event('pointerenter'));
                                  await new Promise(r=>setTimeout(r,250));
                                  el('positive').value=historyFixture.metadata.prompt;el('negative').value=historyFixture.metadata.negative_prompt;
                                  for(let i=0;i<2;i++){
                                    el('generate').click();
                                    for(let n=0;n<60 && document.querySelectorAll('.historyThumb').length<=i;n++)await new Promise(r=>setTimeout(r,50));
                                  }
                                  if(document.querySelectorAll('.historyThumb').length!==2 || document.querySelector('.historyHeader')?.textContent!==historyFixture.header)
                                    throw Error('历史未按原版分组：'+el('status').textContent);
                                })()""")
                            if scene=="history-menu":
                                await dev.evaluate("""document.querySelector('.historySelected .historyContext button').click()""")
                                actions=await dev.evaluate("""Array.from(document.querySelectorAll('#historyMenu button'),b=>[b.textContent,!b.disabled])""")
                                if actions!=history_fixture()["actions"]:
                                    raise ValueError(f"历史菜单与原版不符：{actions}")
                            if scene == "graph":
                                await dev.click_visible("#workspace")
                                await dev.click_visible("#chooseGraph")
                                async with asyncio.timeout(8):
                                    while not await dev.evaluate("!!document.querySelector('[data-graph-param]')"):
                                        await asyncio.sleep(.05)
                                expected = json.loads((WORK/"krita-1.53.0/graph.json").read_bytes())
                                actual = await dev.evaluate("""(() => {
                                  const el=id=>document.getElementById(id);
                                  const fields=()=>Array.from(document.querySelectorAll('[data-graph-param]'));
                                  const steps=fields().find(p=>p.getAttribute('aria-label')==='Steps');
                                  const up=steps.parentElement.querySelector('.stepButtons button');
                                  up.click(); up.click();
                                  if(Number(steps.value)!==14) throw Error('工作流步数未递增至 14');
                                  document.querySelector('.graphReset').click();
                                  el('mode').click();
                                  if (!el('graphModeMenu').getBoundingClientRect().height) throw Error('生成菜单未展开');
                                  const actions=Array.from(el('graphModeMenu').children,b=>b.textContent);
                                  el('mode').click();
                                  return {workflow:el('workflow').selectedOptions[0].textContent,actions,
                                    params:Object.fromEntries(fields().map(p=>[p.getAttribute('data-graph-param'),p.type==='number'?Number(p.value):p.value])),
                                    tooltips:Object.fromEntries(['workspace','importWorkflow','saveWorkflow','deleteWorkflow','openComfy','graphSettings','queueToggle'].map(id=>[id,el(id).title]))};
                                })()""")
                                if actual != expected:
                                    raise ValueError(f"工作流与原版不符：{actual} / {expected}")
                            if scene in ("animation","frame"):
                                if scene=="animation":
                                    await dev.evaluate("""(() => {window.reviewAnimation=true;layer.name="Background";
                                      document.getElementById('workspace').click();document.getElementById('chooseAnimation').click();})()""")
                                else:
                                    await dev.click_visible("#animationSingle")
                                    async with asyncio.timeout(10):
                                        while not await dev.evaluate("document.getElementById('animationImage').getAttribute('src')?.startsWith('data:image/png')"):
                                            await asyncio.sleep(.05)
                                expected=json.loads((WORK/"krita-1.53.0"/f"{scene}.json").read_bytes())
                                actual=await dev.evaluate("""(() => {
                                  const el=id=>document.getElementById(id),q=el('animationQuality'),target=el('animationTarget');
                                  return {radios:[el('batchCaption').textContent,el('singleCaption').textContent],
                                    batch:el('animationBatch').checked,quality:q.selectedOptions[0].textContent,
                                    options:Array.from(q.options,o=>o.textContent),action:el('generateLabel').textContent,
                                    tip:el('generate').title,target:target.getBoundingClientRect().height ? target.selectedOptions[0].textContent:null};
                                })()""")
                                if actual!=expected:
                                    raise ValueError(f"Animation state differs from Krita: {actual} / {expected}")
                            if scene == "generation" and b'id="strengthHandle"' in files["index.html"]:
                                if "assets/settings-dark.png" in files:
                                    await dev.evaluate("document.getElementById('style').focus()")
                                    for event in ("keyDown","keyUp"):
                                        await dev.call("Input.dispatchKeyEvent",type=event,key=" ",code="Space",
                                                       windowsVirtualKeyCode=32)
                                    if await dev.evaluate("document.getElementById('style').getAttribute('aria-expanded')") != "true":
                                        raise ValueError("Space did not open the native style button")
                                    await dev.click_visible(selector)
                                steps = await dev.evaluate("""(() => {
                                  const box = document.getElementById('strengthNumber');
                                  box.value='67'; box.dispatchEvent(new Event('change'));
                                  const steps = ['generateStrengthUp','generateStrengthUp','generateStrengthDown'].map(id => {
                                    document.getElementById(id).click(); return Number(box.value);
                                  });
                                  box.value='100'; box.dispatchEvent(new Event('change'));
                                  return steps;
                                })()""")
                                expected = json.loads((WORK / "krita-1.53.0/generation-strength.json").read_bytes())
                                if steps != expected:
                                    raise ValueError(f"Generation strength differs from Krita: {steps} / {expected}")
                            if scene == "live":
                                await dev.evaluate("""(() => {
                                  const el=id=>document.getElementById(id);
                                  window.reviewSelection=undefined;
                                  document.dispatchEvent(new Event('pointerenter'));
                                  el('workspace').click(); el('chooseLive').click();
                                  el('liveSeed').value='42'; el('liveSeed').dispatchEvent(new Event('change'));
                                })()""")
                                actual = await dev.evaluate("""(() => {
                                  const el=id=>document.getElementById(id);
                                  if(el('livePlay').disabled || el('livePlay').getAttribute('aria-pressed')!=='false'
                                      || !el('liveApplyLayer').disabled) throw Error('Unexpected live state');
                                  return {play:el('livePlay').title,apply:el('liveApply').title,layer:el('liveApplyLayer').title,
                                    seed:Number(el('liveSeed').value),strength:Number(el('liveStrength').getAttribute('aria-valuenow') || el('liveStrength').value)};
                                })()""")
                                expected_live = json.loads((WORK / "krita-1.53.0/live.json").read_text("utf-8"))
                                if "recording.js" in files:
                                    actual["record"] = await dev.evaluate("""(() => {
                                      const buttons = Array.from(document.querySelectorAll('#liveActions button'));
                                      if (buttons.map(b=>b.id).join(',') !== 'livePlay,liveRecord,liveApply,liveApplyLayer'
                                          || buttons[1].disabled || buttons[1].getAttribute('aria-pressed') !== 'false')
                                        throw Error('Unexpected live recording actions');
                                      return buttons[1].title;
                                    })()""")
                                    actual["strengthSteps"] = await dev.evaluate("""(() => {
                                      const el=id=>document.getElementById(id);
                                      const results=['strengthUp','strengthUp','strengthDown'].map(id=>{
                                        el(id).click(); return Number(el('livePercent').value);
                                      });
                                      el('livePercent').value='30'; el('livePercent').dispatchEvent(new Event('change'));
                                      el('seedUp').click(); el('seedDown').click();
                                      if (Number(el('liveSeed').value)!==42) throw Error('Seed stepping failed');
                                      return results;
                                    })()""")
                                    actual["sliderSteps"] = await dev.evaluate("""(() => {
                                      const slider=document.getElementById('liveStrength');
                                      const steps=['Home','ArrowRight','PageUp','End','ArrowLeft'].map(key=>{
                                        slider.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
                                        return Number(slider.getAttribute('aria-valuenow'));
                                      });
                                      const input=document.getElementById('livePercent');
                                      input.value='30'; input.dispatchEvent(new Event('change'));
                                      return steps;
                                    })()""")
                                    drag = await dev.evaluate("""(() => {
                                      const h=document.getElementById('liveHandle').getBoundingClientRect();
                                      const s=document.getElementById('liveStrength').getBoundingClientRect();
                                      return {x:h.left+h.width/2,y:h.top+h.height/2,end:s.right-h.width/2};
                                    })()""")
                                    await dev.call("Input.dispatchMouseEvent",type="mousePressed",button="left",clickCount=1,x=drag["x"],y=drag["y"])
                                    await dev.call("Input.dispatchMouseEvent",type="mouseMoved",buttons=1,x=drag["end"],y=drag["y"])
                                    await dev.call("Input.dispatchMouseEvent",type="mouseReleased",button="left",x=drag["end"],y=drag["y"])
                                    if await dev.evaluate("document.getElementById('livePercent').value") != "100":
                                        raise ValueError("Live slider drag did not reach maximum strength")
                                    await dev.evaluate("""(() => {
                                      const el=id=>document.getElementById(id);
                                      el('liveStrength').blur();
                                      el('livePercent').value='30'; el('livePercent').dispatchEvent(new Event('change'));
                                    })()""")
                                else:
                                    expected_live.pop("sliderSteps", None)
                                    expected_live.pop("record", None)
                                    expected_live.pop("strengthSteps", None)
                                if actual != expected_live:
                                    raise ValueError(f"Live controls differ from Krita: {actual!r}")
                            if scene == "prompts":
                                prompt_ref = json.loads((WORK / "krita-1.53.0/prompts.json").read_text("utf-8"))
                                point = await dev.evaluate("""(() => {
                                  const r=document.getElementById('promptGrip').getBoundingClientRect();
                                  return {x:r.left+r.width/2,y:r.top+r.height/2};
                                })()""")
                                await dev.call("Input.dispatchMouseEvent",type="mousePressed",button="left",clickCount=1,**point)
                                point["y"] += 2 * prompt_ref["lineSpacing"]
                                await dev.call("Input.dispatchMouseEvent",type="mouseMoved",buttons=1,**point)
                                await dev.call("Input.dispatchMouseEvent",type="mouseReleased",button="left",**point)
                                await dev.evaluate("document.getElementById('settingsToggle').click()")
                                await dev.click_visible("#showNegative")
                                await dev.evaluate("document.getElementById('settingsToggle').click()")
                                if not await dev.evaluate("""document.getElementById('promptGrip').getAttribute('aria-valuenow') === '4'
                                         && document.getElementById('promptGrip').parentElement.id === 'negativeField'"""):
                                    raise ValueError("Prompt drag or negative prompt switch failed")
                                heights = await dev.evaluate("['positive','negative'].map(id=>document.getElementById(id).getBoundingClientRect().height)")
                                if heights != [prompt_ref["positive"],prompt_ref["negative"]]:
                                    raise ValueError(f"Prompt heights differ from Krita: {heights!r} / {prompt_ref!r}")
                            if scene == "styles":
                                await dev.evaluate("document.getElementById('style').click()")
                                actual = await dev.evaluate("""Array.from(document.getElementById('styleMenu').children,
                                  item => item.getAttribute('role') === 'separator' ? null : [
                                    item.getAttribute('data-style-id'),item.textContent,
                                    item.querySelector('img').getAttribute('src').slice(7,-9)])""")
                                expected = json.loads((WORK / "krita-1.53.0/styles.json").read_text("utf-8"))
                                if actual != expected:
                                    raise ValueError(f"Style list differs from Krita: {actual!r} / {expected!r}")
                            if scene == "modes":
                                await dev.evaluate("""(async () => {
                                  const el = id => document.getElementById(id);
                                  el('workspace').click(); el('chooseGeneration').click();
                                  window.reviewSelection = {left:128,top:128,right:384,bottom:384};
                                  document.dispatchEvent(new Event('pointerenter'));
                                  await new Promise(resolve => setTimeout(resolve, 250));
                                  el('mode').click();
                                })()""")
                                expected = json.loads((WORK / "krita-1.53.0/modes.json").read_text("utf-8"))
                                actual = await dev.evaluate("Array.from(document.querySelectorAll('#modeMenu button'), b => [b.getAttribute('aria-label'),!b.disabled])")
                                if actual != expected:
                                    raise ValueError(f"Mode menu differs from Krita: {actual!r} / {expected!r}")
                            if scene == "custom":
                                opened = await dev.evaluate("""(() => {
                                  document.querySelector('#modeMenu .modeOption:last-child button').click();
                                  return document.getElementById('customInpaint').getBoundingClientRect().height > 0;
                                })()""")
                                if not opened:
                                    raise ValueError("Custom inpaint controls did not open")
                                expected = json.loads((WORK / "krita-1.53.0/custom.json").read_text("utf-8"))
                                actual = await dev.evaluate("""(() => {
                                  const el = id => document.getElementById(id);
                                  const checks = [['seamless','seamlessLabel'],['focusMask','focusLabel'],['customEdit','customEditLabel']];
                                  return checks.map(([id,label]) => [el(label).textContent,el(id).checked,!el(id).disabled])
                                    .concat(['fillMethod','contextMethod'].map(id => [el(id).selectedOptions[0].textContent,!el(id).disabled]));
                                })()""")
                                if actual != expected:
                                    raise ValueError(f"Custom controls differ from Krita: {actual!r} / {expected!r}")
                            if scene == "queue":
                                await dev.evaluate("""(() => {
                                  document.getElementById('queueToggle').click();
                                  const seed = document.getElementById('seed');
                                  document.getElementById('fixedSeed').click();
                                  seed.value = '42'; seed.dispatchEvent(new Event('change'));
                                })()""")
                            if scene == "upscale":
                                await dev.evaluate("""(() => {
                                  const el = id => document.getElementById(id);
                                  if (el('queueOptions')?.style.display === 'flex') el('queueToggle').click();
                                  if (el('chooseUpscale')) {el('workspace').click(); el('chooseUpscale').click();}
                                  else {el('workspace').value = 'upscale'; el('workspace').dispatchEvent(new Event('change'));}
                                })()""")
                            references = {width:QImage(str(WORK / "krita-1.53.0" / ("history-menu.png" if scene=="history-menu" else f"{scene}-{width}.png")))
                                          for width in widths}
                            if "generation.js" in files and scene not in ("styles","history-menu"):
                                for ref in list(references.values()):
                                    if not ref.isNull():
                                        references.setdefault(ref.width(), ref)
                            for width, reference in references.items():
                                if reference.isNull():
                                    raise ValueError("Invalid original Qt capture")
                                same_height = scene in ("graph","live","animation","frame") or (scene == "generation" and b'id="strengthHandle"' in files["index.html"])
                                viewport_height = reference.height() if same_height else 700
                                await dev.call("Emulation.setDeviceMetricsOverride",width=width,height=viewport_height,deviceScaleFactor=1,mobile=False)
                                await dev.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
                                selector = {"queue":"#queueOptions", "modes":"#modeMenu", "styles":"#styleMenu",
                                            "history":"#history","history-menu":"#historyMenu"}.get(scene, "body")
                                action_id = "livePlay" if scene == "live" else "generate"
                                state = await dev.evaluate(f"""(() => {{
                                  const action = document.getElementById('{action_id}');
                                  const rect = document.querySelector('{selector}').getBoundingClientRect();
                                  return {{top:Math.floor(rect.top),height:Math.ceil(rect.height),
                                    left:Math.floor(rect.left),width:Math.ceil(rect.width),overflow:document.documentElement.scrollWidth>innerWidth,
                                    style:document.getElementById('style').getAttribute('data-selected-style') || document.getElementById('style').value,
                                    action:action.textContent || action.title || document.getElementById(action.getAttribute('aria-labelledby'))?.textContent,
                                    enabled:!action.disabled}};
                                }})()""")
                                if scene=="history" and tuple(map(int,version.split(".")))>=(0,12,10):
                                    scroll=await dev.evaluate("(()=>{const e=document.getElementById('history');return [e.scrollWidth,e.clientWidth]})()")
                                    if scroll[0]>scroll[1]:
                                        raise ValueError(f"历史栏出现多余的水平滚动：{width}px，内容与可用宽度 {scroll}")
                                if state["style"] != STYLE or not state["action"] or state["height"] < 25:
                                    raise ValueError(f"Panel did not reach comparison state: {state}")
                                if style_picker and (state["overflow"] or not state["enabled"]):
                                    outside = await dev.evaluate("""Array.from(document.querySelectorAll('body *'))
                                      .filter(e=>e.getBoundingClientRect().right>innerWidth+0.5)
                                      .map(e=>[e.id || e.tagName,Math.round(e.getBoundingClientRect().right)]).slice(0,12)""")
                                    raise ValueError(f"Panel overflows or primary action is unavailable: {state}; {outside}")
                                if scene in ("graph","animation","frame") and width==reference.width():
                                    expected=json.loads((WORK/"krita-1.53.0"/f"{scene}-geometry-{width}.json").read_bytes())
                                    actual=await dev.evaluate(f"""Object.fromEntries({json.dumps(list(expected))}.map(id=>{{
                                        const r=document.getElementById(id).getBoundingClientRect(), x=Math.round(r.left), y=Math.round(r.top);
                                        return [id,[x,y,Math.round(r.right)-x,Math.round(r.bottom)-y]]
                                    }}))""")
                                    if scene=="graph":
                                        graph_geometry[width]={"krita":expected,"ccx":actual}
                                    if actual != expected:
                                        differences = {k:(v,actual[k]) for k,v in expected.items() if actual[k]!=v}
                                        raise ValueError(f"{scene} layout differs at {width}px: {differences}")
                                    if scene!="graph":
                                        animation_geometry.setdefault(scene,{})[width]={"krita":expected,"ccx":actual}
                                if scene == "generation" and b'id="strengthHandle"' in files["index.html"]:
                                    baseline = json.loads((WORK / "krita-1.53.0" / f"geometry-{width}.json").read_bytes())
                                    measured = await dev.evaluate(f"""Object.fromEntries({json.dumps(list(baseline))}.map(id => {{
                                      const r = document.getElementById(id).getBoundingClientRect();
                                      return [id,[r.x,r.y,r.width,r.height].map(Math.round)];
                                    }}))""")
                                    measurements[width] = {"krita":baseline,"ccx":measured}
                                    if measured != baseline:
                                        raise ValueError(f"Generation layout differs at {width}px: " +
                                                         str({k:(baseline[k],v) for k,v in measured.items() if v != baseline[k]}))
                                clip = dict(x=0,y=state["top"],width=width,height=min(700,max(100,state["height"])),scale=1)
                                if scene in ("styles","history-menu"):
                                    clip.update(x=state["left"], width=state["width"])
                                elif same_height:
                                    clip.update(y=0,height=viewport_height)
                                png = await dev.call("Page.captureScreenshot",format="png",clip=clip)
                                rendered = base64.b64decode(png["data"])
                                if scene == "generation" and "assets/settings-dark.png" in files:
                                    rects = await dev.evaluate("""Object.fromEntries(['addControl','addRegion','settingsToggle'].map(id=>{
                                      const r=document.getElementById(id).getBoundingClientRect(); return [id,[r.x,r.y,r.width,r.height]];
                                    }))""")
                                    scores = toolbar_icons(QImage.fromData(rendered,"PNG"),rects,files.__getitem__)
                                    if min(scores.values()) < .7:
                                        raise ValueError(f"Toolbar artwork differs at {width}px: {scores}")
                                    measurements[width]["iconScores"] = scores
                                    obstructed = await dev.evaluate("""['workspace','style','settingsToggle','addControl','addRegion',
                                      'generate','mode','queueToggle'].filter(id=>{
                                        const button=document.getElementById(id), r=button.getBoundingClientRect();
                                        return !button.disabled && !button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                                      })""")
                                    if obstructed:
                                        raise ValueError(f"Toolbar click targets are covered at {width}px: {obstructed}")
                                output = directory / f"{scene}-{width}.png"
                                compose(reference,rendered,version,clip["width"],output)
                                print(version,scene,width,state,hashlib.sha256(archive.read_bytes()).hexdigest(),flush=True)
                            if scene=="history-menu":
                                await dev.evaluate("""(async()=>{
                                  const el=id=>document.getElementById(id),hist=el('history'),menu=el('historyMenu'),copies=[];
                                  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
                                    setContent:async data=>copies.push(data['text/plain'])}});
                                  const command=async op=>{
                                    if(menu.style.display==='none')hist.querySelector('.historySelected .historyContext button').click();
                                    menu.querySelector('[data-history-command="'+op+'"]').click();await new Promise(r=>setTimeout(r,10));
                                  };
                                  el('positive').value='';el('negative').value='';
                                  await command('prompt');await command('evaluated');await command('info');
                                  if(el('positive').value!==historyFixture.metadata.prompt || el('negative').value!==historyFixture.metadata.negative_prompt ||
                                     copies.length!==3 || copies[0]!==historyFixture.metadata.prompt || JSON.parse(copies[2]).strength!==1)
                                    throw Error('复制提示词或元数据不符');
                                  el('strengthNumber').value='50';el('strengthNumber').dispatchEvent(new Event('change'));
                                  await command('strength');
                                  if(Number(el('strengthNumber').value)!==100)throw Error('强度未恢复');
                                  await command('seed');
                                  if(!el('fixedSeed').checked || Number(el('seed').value)!==43)throw Error('种子未恢复');
                                  hist.querySelector('.historyHit[aria-pressed="false"]').dispatchEvent(new MouseEvent('click',{ctrlKey:true,bubbles:true}));
                                  if(hist.querySelectorAll('.historySelected').length!==2)throw Error('未选中两张图');
                                  hist.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true}));
                                  for(let n=0;n<20 && hist.querySelector('.historyThumb');n++)await new Promise(r=>setTimeout(r,10));
                                  if(hist.querySelector('.historyThumb') || reviewHistoryIds.length)throw Error('所选历史结果未删除');
                                })()""")
                            if scene == "styles":
                                await dev.evaluate("document.getElementById('style').click()")
                            if scene == "prompts":
                                await dev.evaluate("""(() => {
                                  const el=id=>document.getElementById(id);
                                  el('showNegative').click();
                                  for (let i=0;i<2;i++) el('promptGrip').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp'}));
                                })()""")
                        if measurements:
                            report = {"version":version, "ccx_sha256":hashlib.sha256(archive.read_bytes()).hexdigest(),
                                      "geometry":measurements}
                            if animation_geometry: report["animation"]=animation_geometry
                            if graph_geometry: report["graph"]=graph_geometry
                            (directory / "geometry.json").write_text(json.dumps(report,indent=2), "utf-8")
                    await socket.send_json(dict(id=dev.sequence+1,method="Browser.close"))
            finally:
                try:
                    process.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    process.terminate()
                    process.wait(timeout=5)
                profile_dir.cleanup()


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("--width", type=int, action="append")
    args.add_argument("--version", action="append", default=[])
    args.add_argument("--current", action="store_true", help="Compare only the version declared by the panel")
    options = args.parse_args()
    qt = QGuiApplication(["ui-review","-platform","offscreen"])
    if QFontDatabase.addApplicationFont("C:/Windows/Fonts/msyh.ttc") < 0:
        raise ValueError("Chinese font unavailable")
    versions = [json.loads((ROOT/"plugin/manifest.json").read_bytes())["version"]] if options.current else options.version
    asyncio.run(compare(options.width or [300,360,400,432], versions))
