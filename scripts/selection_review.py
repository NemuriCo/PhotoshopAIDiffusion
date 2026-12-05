"""Fixtures and independent pixel checks for Photoshop fill and expand acceptance."""
from math import hypot

from PyQt5.QtCore import Qt
from PyQt5.QtGui import QColor, QImage, QPainter


def make_input(directory, root, mode):
    original=QImage(str(root/"docs/acceptance/0.12.1/generate.png"))
    if (original.width(),original.height())!=(512,512):raise ValueError("缺少真实生成的测试底图")
    mask=QImage(512,512,QImage.Format_ARGB32)
    for y in range(512):
        for x in range(512):
            if mode=="expand":
                coverage=min(1,max(0,(x-368)/16))
            else:
                distance=hypot((x-295)/68,(y-284)/45)
                coverage=max(0,min(1,(1-distance)*9,(hypot(x-303,y-284)-9)/6))
            mask.setPixelColor(x,y,QColor(210,60,40,round(coverage*255)))
    if mode=="expand":
        canvas=QImage(512,512,QImage.Format_ARGB32)
        canvas.fill(Qt.transparent)
        painter=QPainter(canvas)
        painter.drawImage(0,0,original.copy(0,0,384,512))
        painter.end()
        original=canvas
    if not mask.save(str(directory/"selection.png")):raise IOError("无法写入选区样本")
    return original


def check_packet(directory, meta, body, header_size, plan):
    mask=QImage(str(directory/"selection.png"))
    target,context=plan["target"],plan["context"]
    x,y,w,h=meta["mask"]
    if ((x,y)!=(target["left"]-context["left"],target["top"]-context["top"]) or
        (w,h)!=(target["right"]-target["left"],target["bottom"]-target["top"]) or
        (meta["width"],meta["height"])!=(context["right"]-context["left"],context["bottom"]-context["top"])):
        raise ValueError("选区在画布与上下文中的坐标不一致")
    source=QImage(str(directory/"input.png"))
    data=memoryview(body)[4+header_size:]
    c=meta["components"]
    if c not in (3,4):raise ValueError("缺少 Photoshop 画布像素")
    for j in range(meta["height"]):
        for i in range(meta["width"]):
            p=source.pixelColor(context["left"]+i,context["top"]+j).getRgb()
            ofs=c*(j*meta["width"]+i)
            actual=tuple(data[ofs:ofs+c])
            if (actual[3] if c==4 else 255)!=p[3] or p[3] and actual[:3]!=p[:3]:
                raise ValueError(f"Photoshop 合成画布读取差异 ({i},{j})")
    payload=data[meta["width"]*meta["height"]*c:]
    expected=bytes(mask.pixelColor(target["left"]+i,target["top"]+j).alpha() for j in range(h) for i in range(w))
    if payload!=expected or not any(0<v<255 for v in expected):raise ValueError("提交蒙版与羽化选区逐像素不符")
    return {"canvasPixels":meta["width"]*meta["height"],"checkedPixels":len(payload),"uniqueCoverage":len(set(payload)),"target":target,"context":context}


def make_writeback_sample(directory,target):
    mask=QImage(str(directory/"selection.png"))
    patch=QImage(target["right"]-target["left"],target["bottom"]-target["top"],QImage.Format_RGBA8888)
    for y in range(patch.height()):
        for x in range(patch.width()):
            alpha=mask.pixelColor(target["left"]+x,target["top"]+y).alpha()
            patch.setPixelColor(x,y,QColor(43,157,93,alpha))
    (directory/"sample.rgba").write_bytes(patch.constBits().asstring(patch.sizeInBytes()))
    return patch


async def compile_packet(body, comfy):
    """Compile the captured panel request against the running server's node and model catalogs."""
    import asyncio
    from contextlib import suppress
    from pathlib import Path
    import sys
    sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
    from PyQt5.QtCore import QByteArray, QCoreApplication
    from bridge.engine import image_from_pixels, prepare_work
    from bridge.server import unpack
    from ai_diffusion.backend import workflow
    from ai_diffusion.backend.api import InpaintMode
    from ai_diffusion.backend.comfy_client import ComfyClient
    from ai_diffusion.image import Bounds, Mask
    from ai_diffusion.files import FileLibrary, FileCollection
    from ai_diffusion.settings import settings
    from ai_diffusion.style import Styles

    app=QCoreApplication.instance() or QCoreApplication([])
    async def events():
        while True:
            app.processEvents()
            await asyncio.sleep(.015)
    pump=asyncio.create_task(events())
    try:
        settings.check_server_resources=False
        client=ComfyClient(comfy)
        await client.connect()
        async for _ in client.discover_models(False):pass
        meta,data=unpack(body)
        w,h,c=(meta[k] for k in ("width","height","components"))
        image=image_from_pixels(data[:w*h*c],w,h,c)
        mask=Mask(Bounds(*meta["mask"]),QByteArray(bytes(data[w*h*c:])))
        style=Styles.list().find(meta["style"])
        work=prepare_work(style,client.models,FileLibrary(FileCollection(),FileCollection()),w,h,
                          meta["prompt"],meta["negative"],meta["strength"],image,mask,InpaintMode[meta["mode"]],
                          seed=meta.get("seed"),resolution=meta.get("resolution",1),selection_size=meta["selection_size"])
        graph=workflow.create(work,client.models)
        nodes=sorted({node["class_type"] for node in graph.root.values()})
        missing=[n for n in nodes if n not in client.models.node_inputs]
        if missing:raise ValueError("本机缺少工作流节点 "+", ".join(missing))
        return dict(kind=work.kind.name,nodeCount=graph.node_count,nodeTypes=nodes,checkpoint=work.models.checkpoint,
                    grow=work.inpaint.grow,feather=work.inpaint.feather,blend=work.inpaint.blend)
    finally:
        pump.cancel()
        with suppress(asyncio.CancelledError):await pump


def check_layer(directory, expected, target, source_name="input.png"):
    actual=QImage(str(directory/"layer.png"))
    source=QImage(str(directory/source_name))
    composite=QImage(str(directory/"photoshop.png"))
    left,top=target["left"],target["top"]
    if (expected.width(),expected.height())!=(target["right"]-left,target["bottom"]-top) or actual.size()!=source.size() or composite.size()!=source.size():
        raise ValueError("回写图层或服务返回尺寸不符")
    original=QImage(str(directory/"original.png"))
    if original.size()!=source.size():raise ValueError("无法复读原始图层")
    model_composite=source.convertToFormat(QImage.Format_ARGB32_Premultiplied)
    painter=QPainter(model_composite)
    painter.drawImage(left,top,expected)
    painter.end()
    # Compare premultiplied channels at feathered edges to account for 8-bit compositing.
    rendered=composite.convertToFormat(QImage.Format_ARGB32_Premultiplied)
    changed=partial=opaque=outside=max_error=0
    for y in range(512):
        for x in range(512):
            p=actual.pixelColor(x,y)
            in_target=0<=x-left<expected.width() and 0<=y-top<expected.height()
            q=expected.pixelColor(x-left,y-top) if in_target else QColor(0,0,0,0)
            if p.alpha()!=q.alpha() or (q.alpha()==255 and p!=q):
                raise ValueError(f"图层回写差异 ({x},{y}) {p.getRgb()} / {q.getRgb()}")
            a,b=source.pixelColor(x,y),composite.pixelColor(x,y)
            base=original.pixelColor(x,y)
            if a.alpha()!=base.alpha() or a.alpha() and a!=base:raise ValueError(f"原始图层发生变化 ({x},{y})")
            pa,pb=rendered.pixel(x,y),model_composite.pixel(x,y)
            if pa!=pb:
                error=max(abs(((pa>>shift)&255)-((pb>>shift)&255)) for shift in (0,8,16,24))
                max_error=max(max_error,error)
                if error>1:raise ValueError(f"图层合成与预期不符 ({x},{y})，通道误差 {error}")
            if q.alpha()==0:
                if a.alpha()!=b.alpha() or a.alpha() and a!=b:raise ValueError(f"透明区域的底图发生变化 ({x},{y})")
                outside+=1
            else:
                changed+=a!=b
                partial+=q.alpha()<255
                opaque+=q.alpha()==255
    if min(changed,partial,opaque,outside)<1:raise ValueError("未覆盖重绘中心、羽化过渡及透明区域")
    return dict(checkedLayerPixels=512**2,originalPixels=512**2,maxCompositeError=max_error,changed=changed,partial=partial,opaque=opaque,uncovered=outside)
