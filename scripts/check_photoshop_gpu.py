"""Verify one real CCX job and the Photoshop result, sampling physical VRAM throughout."""
import argparse
import asyncio
import hashlib
import json
import subprocess
import tempfile
import time
from pathlib import Path
import sys
from zipfile import ZipFile

import aiohttp
from PyQt5.QtGui import QColor, QImage

from region_review import check_generation_region, check_control_workflow, check_region_packet, check_segmentation, make_region_layers
from selection_review import check_layer, check_packet, compile_packet, make_input, make_writeback_sample

ROOT=Path(__file__).resolve().parents[1]
BRIDGE="http://127.0.0.1:7823"
COMFY="http://127.0.0.1:8188"
HEADERS={"X-Photoshop-AI":"1"}
MODEL="4x_NMKD-Superscale-SP_178000_G.pth"
STYLE="built-in/digital-artwork-xl.json"
GRAPH_ID="画布反相验收"
GRAPH={
    "0":{"class_type":"ETN_KritaCanvas","inputs":{}},
    "1":{"class_type":"ImageInvert","inputs":{"image":["0",0]}},
    "2":{"class_type":"ETN_KritaOutput","inputs":{"images":["1",0],"x":0,"y":0,"name":GRAPH_ID,
                                                    "batch_mode":"default","resize_canvas":False}},
}

REGION_MODES={"generate-region","refine-layer-region"}
GRAPH_MODES={"graph":"regular","graph-live":"live","graph-animation":"animation"}


def graph_fixture(mode):
    if mode!="graph-animation":
        return GRAPH
    output=GRAPH["2"]
    return {"0":GRAPH["0"],"1":GRAPH["1"],
            "2":{"class_type":"ImageBatch","inputs":{"image1":["1",0],"image2":["0",0]}},
            "3":output | {"inputs":output["inputs"] | {"images":["2",0]}}}


def gpu_value(field):
    line=subprocess.check_output(["nvidia-smi","-i","0","--query-gpu="+field,"--format=csv,noheader,nounits"],
                                 creationflags=subprocess.CREATE_NO_WINDOW,text=True,timeout=5)
    return line.strip()


def launch(directory,mode,size,archive,digest,prepare_only,canvas,png_history):
    if mode in ("fill","expand","refine-region") or mode in REGION_MODES:
        image=make_input(directory,ROOT,mode)
    else:
        image=QImage(size,size,QImage.Format_RGB32)
        for y in range(size):
            for x in range(size):
                image.setPixelColor(x,y,QColor(int(255*x/(size-1)),int(255*y/(size-1)),80 if (x//16+y//16)%2 else 200))
    if mode=="regions":
        make_region_layers(directory)
    if not image.save(str(directory/"input.png")):raise IOError("无法写入测试源图")
    config={"folder":"file:/"+directory.as_posix(),"dir":directory.as_posix(),"archive":digest,"mode":mode,"style":STYLE,"model":MODEL,"prepareOnly":prepare_only,"canvas":canvas,"pngHistory":png_history}
    if png_history:
        config["exchange"]="file:/"+(ROOT/".runtime/exchange").as_posix()
    if mode in GRAPH_MODES:
        config.update(graph=graph_fixture(mode),graphId=GRAPH_ID,exchange="file:/"+(ROOT/".runtime/exchange").as_posix())
    with ZipFile(archive) as z:
        config["html"]=z.read("index.html").decode().split("<body",1)[1].split(">",1)[1].split("<script",1)[0]
        config["css"]=z.read("panel.css").decode()
        pre=["const config="+json.dumps(config)+";","const factories={};"]
        for name in z.namelist():
            if name.endswith(".js"):pre.append("factories["+json.dumps(name)+"]=function(exports,require,fetch){\n"+z.read(name).decode()+"\n};")
        packaged_json = {name: json.loads(z.read(name)) for name in
                         ("zh-cn.json", "manifest.json", "bridge-launcher.json")}
        pre.append("const modules=" + json.dumps(packaged_json) + ";")
    if mode=="regions":
        pre.append((ROOT/"tests/region-host.js").read_text("utf8"))
    script=directory/"gpu.psjs"
    script.write_text("\n".join(pre)+"\n"+(ROOT/"tests/gpu-panel-host.js").read_text("utf8"),"utf8")
    subprocess.Popen([r"C:\Program Files\Adobe\Adobe Photoshop 2023\Photoshop.exe",str(script)],cwd=ROOT,creationflags=subprocess.CREATE_NO_WINDOW)


async def run(mode,prepare_only=False,large_canvas=False,png_history=False):
    if png_history and (mode not in REGION_MODES or not prepare_only or large_canvas):
        raise ValueError("PNG 历史验收须使用普通画布的区域提交前测试")
    if large_canvas and (mode not in REGION_MODES or not prepare_only):
        raise ValueError("大画布验收仅用于区域任务的提交前检查")
    canvas=(4096,2304) if large_canvas else None
    if mode in REGION_MODES:
        from aiohttp.test_utils import TestServer
        sys.path.insert(0,str(ROOT))
        from bridge.server import Engine, application
        engine=Engine(COMFY)
        async with TestServer(application(engine),host="127.0.0.1") as server:
            return await check(mode,prepare_only,str(server.make_url("")).rstrip("/"),engine,canvas,png_history)
    return await check(mode,prepare_only,BRIDGE)


async def check(mode,prepare_only,bridge,engine=None,canvas=None,png_history=False):
    masked=mode in ("fill","expand","refine-region")
    graph_job=mode in GRAPH_MODES
    # Leave room for other applications, using the observed cold-start peaks of these presets.
    required=0 if mode=="regions" else 2816 if graph_job else 7168 if mode=="upscale" else 8192
    # The archived 512 px Digital Artwork generation used at most 5,972 MiB
    # between samples on the 4070 Ti. Retain another 1,324 MiB for this run.
    stop_free=2048
    if mode=="generate" and gpu_value("name")=="NVIDIA GeForce RTX 4070 Ti":
        required=7296
        stop_free=1280
    size=128 if mode=="upscale" else 512
    version=json.loads((ROOT/"plugin/manifest.json").read_bytes())["version"]
    archive=ROOT/"dist/packages"/f"PhotoshopAIDiffusion-{version}.ccx"
    runtime=ROOT/".runtime"
    if runtime.resolve()!=runtime:raise ValueError("验收目录不能指向工程外")
    directory=Path(tempfile.mkdtemp(prefix="gpu-"+mode+"-",dir=runtime))
    print(directory,flush=True)
    digest=hashlib.sha256(archive.read_bytes()).hexdigest()
    log={"mode":mode,"archive":digest,"requiredFreeMiB":required,"stopFreeMiB":stop_free,"submitted":False,"samples":[]}
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=35)) as http:
        async def json_get(url):
            async with http.get(url,headers=HEADERS) as res:
                res.raise_for_status()
                return await res.json()
        async def sample():
            free=int(await asyncio.to_thread(gpu_value,"memory.free"))
            log["samples"].append([round(time.monotonic()-started,2),free])
            return free
        async def guard():
            free=await sample()
            if free<required:raise ValueError(f"显存余量 {free} MiB，低于本次 {mode} 验收选用的 {required} MiB")
            q=await json_get(COMFY+"/queue")
            if q["queue_pending"] or q["queue_running"]:raise ValueError("已有 ComfyUI 任务，本轮未提交")
        started=time.monotonic()
        own=None
        async def cancel_running():
            if own and (await json_get(bridge+"/jobs/"+own))["state"] in ("queued","running"):
                async with http.post(bridge+"/jobs/"+own+"/cancel",headers=HEADERS) as res:log["cancelRequested"]=await res.json()
        try:
            if not prepare_only and mode!="regions":await guard()
            launch(directory,mode,size,archive,digest,prepare_only,canvas,png_history)
            processed=set()
            last_sample=0
            while time.monotonic()-started<295 and not (directory/"host.json").exists():
                if time.monotonic()-last_sample>=(.25 if own else .65):
                    free=await sample()
                    last_sample=time.monotonic()
                    if own and free<log["stopFreeMiB"] and not log.get("cancelRequested"):await cancel_running()
                for req in sorted(directory.glob("*.request")):
                    if req in processed:continue
                    try:spec=json.loads(req.read_bytes())
                    except (ValueError,PermissionError):continue
                    path,method=spec["path"],spec["method"]
                    try:
                        if mode=="regions" and (method,path)==("POST","/test/control-workflow"):
                            log["controlWorkflow"]=await check_control_workflow(req.with_suffix(".body").read_bytes(),COMFY)
                            raise ValueError("已完成提交前校验")
                        if (method,path)==("POST","/jobs"):
                            if mode=="regions":raise ValueError("从区域生成不应提交推理")
                            if log["submitted"]:raise ValueError("每次验收仅一张")
                            body=req.with_suffix(".body").read_bytes()
                            n=int.from_bytes(body[:4],"big")
                            meta=json.loads(body[4:4+n])
                            if meta.get("batches",1)!=1:raise ValueError("每次验收仅一张")
                            if masked:
                                operation="expand" if mode=="expand" else "fill"
                                if meta.get("mode")!=operation or not meta.get("mask"):raise ValueError("面板选区模式与样本不符")
                                if (meta["strength"]<1)!=(mode=="refine-region"):raise ValueError("局部优化强度不符")
                                log["selection"]=check_packet(directory,meta,body,n,log["plan"])
                            elif mode in REGION_MODES:
                                log["regionWorkflow"]=await check_generation_region(engine,body,directory,log["plan"],mode,canvas or (size,size))
                                if png_history:
                                    from bridge.conditioning import split_layers
                                    composite,parts=split_layers(meta,body[4+n:])
                                    if meta.get("encoding")!="png" or any(p.get("encoding")!="png" for p,_ in parts):
                                        raise ValueError("区域请求未使用 PNG 兼容接口")
                                    actual=QImage.fromData(composite)
                                    expected=QImage(str(directory/"before.png")).copy(*log["regionWorkflow"]["canvasBounds"])
                                    fmt=QImage.Format_ARGB32_Premultiplied
                                    if actual.isNull() or actual.convertToFormat(fmt)!=expected.convertToFormat(fmt):
                                        raise ValueError("PNG 提交内容与画布对应区域像素不一致")
                                    log["pngCapturePixels"]=actual.width()*actual.height()
                            elif (meta["width"],meta["height"])!=(size,size):raise ValueError("提交尺寸不符")
                            if mode=="upscale":
                                if meta["upscale"]["model"]!=MODEL or meta["upscale"]["refine"] or meta["upscale"]["factor"]!=4:raise ValueError("放大参数不符")
                            elif graph_job:
                                spec=meta["workflow"]
                                graph_size=meta["graph_bytes"]
                                start=4+n
                                embedded=json.loads(body[start:start+graph_size])
                                if spec["source"]!="document" or spec["id"]!=GRAPH_ID or spec["mode"]!=GRAPH_MODES[mode] or embedded!=graph_fixture(mode):
                                    raise ValueError("文档工作流与无模型的反相测试图不符")
                                log["graphRequest"]=spec
                            elif meta.get("upscale") or meta["style"]!=STYLE:raise ValueError("生成参数不符")
                            log["input"]={k:meta.get(k) for k in ("width","height","style","strength","upscale","batches","mode","mask")}
                            if prepare_only:
                                if masked:
                                    log["workflow"]=await compile_packet(body,COMFY)
                                    sample_patch=make_writeback_sample(directory,log["selection"]["target"])
                                if mode in REGION_MODES:
                                    dx,dy=(canvas[0]-size,canvas[1]-size) if canvas else (0,0)
                                    sample_bounds={k:v-(dx if k in ("left","right") else dy) for k,v in log["plan"].items()}
                                    sample_patch=make_writeback_sample(directory,sample_bounds)
                                    if png_history and not sample_patch.save(str(directory/"sample.png")):
                                        raise IOError("无法保存历史回写样本")
                                log["prepared"]=True
                                raise ValueError("已完成提交前校验")
                            await guard()
                            log["submitted"]=True
                        elif png_history and method=="POST" and path.startswith("/history/png?"):
                            body=req.with_suffix(".body").read_bytes()
                            log["archivedPng"]=True
                        elif graph_job and (method,path)==("POST","/workflows/describe"):
                            body=req.with_suffix(".body").read_bytes()
                        elif graph_job and (method,path)==("GET","/workflows"):body=None
                        elif own and graph_job and method=="GET" and any(
                                path==f"/jobs/{own}/{suffix}" for i in range(2 if mode=="graph-animation" else 1)
                                for suffix in (f"preview?index={i}",f"archive?index={i}",
                                               f"graph-png?index={i}&width={size}&height={size}")):body=None
                        elif mode=="regions" and (method,path)==("POST","/segmentation/pixels"):
                            body=req.with_suffix(".body").read_bytes()
                            log["regions"]=check_region_packet(body)
                        elif (masked or mode in REGION_MODES) and (method,path)==("POST","/context"):
                            body=req.with_suffix(".body").read_bytes()
                        elif (method,path) in [("GET","/health"),("POST","/connect"),("GET","/jobs")]:body=None
                        elif own and method=="GET" and path in ["/jobs/"+own+suffix for suffix in ("","/preview","/pixels","/png","/archive")]:body=None
                        else:raise ValueError("未预期的验收请求 "+method+" "+path)
                        headers=HEADERS | ({"Content-Type":"application/json"} if path in ("/context","/workflows/describe") else {})
                        async with http.request(method,bridge+path,headers=headers,data=body) as res:
                            status=res.status
                            data=await res.read()
                        if path=="/context" and status==200:log["plan"]=json.loads(data)
                        if path=="/jobs" and method=="POST" and status==202:
                            own=json.loads(data)["jobs"][0]["id"]
                            log["job"]=own
                            print("ComfyUI",own,flush=True)
                    except Exception as error:status,data=409,str(error).encode()
                    req.with_suffix(".data").write_bytes(data)
                    req.with_suffix(".reply").write_text(json.dumps({"status":status}),"utf8")
                    processed.add(req)
                await asyncio.sleep(.08)
            if not (directory/"host.json").exists():raise TimeoutError("Photoshop 未返回验收结果")
            log["host"]=json.loads((directory/"host.json").read_bytes())
            if prepare_only and log.get("prepared") and log["host"].get("prepared") and not log["host"].get("error"):
                if png_history and not (log.get("archivedPng") and log["host"].get("pngHistory")):
                    raise ValueError("未验证 PSD 里保存的局部 PNG 回写")
                if masked:log["sampleWriteback"]=check_layer(directory,sample_patch,log["selection"]["target"])
                if mode in REGION_MODES:log["sampleWriteback"]=check_layer(directory,sample_patch,sample_bounds,"before.png")
                return
            if not log["host"]["passed"]:raise ValueError(log["host"]["error"])
            if mode=="regions":
                if log["submitted"] or not log.get("regions") or not log.get("controlWorkflow"):raise ValueError("没有收到真实分割请求")
                log["writeback"]=check_segmentation(directory)
                log["passed"]=True
                return
            finished=await json_get(bridge+"/jobs/"+own)
            if finished["state"]!="done":raise ValueError(str(finished))
            record=(await json_get(COMFY+"/history/"+own))[own]
            executed_graph=record["prompt"][2]
            cached={str(node_id) for event,details in record["status"]["messages"]
                    if event=="execution_cached" for node_id in details["nodes"]}
            log["cachedNodeTypes"]=[node["class_type"] for key,node in executed_graph.items() if key in cached]
            log["nodes"]=[node["class_type"] for node in executed_graph.values()]
            keys={"batch_size","seed","noise_seed","steps","sampler_name","scheduler","width","height","ckpt_name","model_name"}
            log["execution"]=[{"node":n["class_type"],"parameters":{k:v for k,v in n["inputs"].items() if k in keys}}
                              for n in record["prompt"][2].values() if keys.intersection(n["inputs"])]
            log["comfyStatus"]=record["status"]["status_str"]
            if log["comfyStatus"]!="success":raise ValueError("ComfyUI 历史未标记成功")
            async with http.get(bridge+"/jobs/"+own+"/png",headers=HEADERS) as res:
                res.raise_for_status();expected=QImage.fromData(await res.read())
            actual=QImage(str(directory/"photoshop.png"))
            if masked or mode in REGION_MODES:
                log["writeback"]=(check_layer(directory,expected,log["plan"],"before.png") if mode in REGION_MODES else
                                  check_layer(directory,expected,log["selection"]["target"]))
                log["passed"]=True
                log["outputSha256"]=hashlib.sha256((directory/"photoshop.png").read_bytes()).hexdigest()
                return
            if actual.isNull() or expected.size()!=actual.size() or actual.width()!=512 or actual.height()!=512:raise ValueError("输出尺寸不符")
            if graph_job:
                if finished["workflow"]["name"]!=GRAPH_ID or log["nodes"].count("ETN_KritaOutput")!=1:
                    raise ValueError("工作流输出名称或节点数量不符")
                if "ImageInvert" not in log["nodes"] or any("Loader" in node for node in log["nodes"]):
                    raise ValueError("本次 ComfyUI 执行记录与反相图不符")
                source=QImage(str(directory/"input.png"))
                inverted=source.copy()
                inverted.invertPixels()
                original=QImage(str(directory/"original.png")).convertToFormat(QImage.Format_RGB32)
                if source.convertToFormat(QImage.Format_RGB32)!=original:
                    raise ValueError("原始图层与测试底图不符")
                result=QImage(str(directory/"layer.png"))
                if result.size()!=source.size():raise ValueError("结果图层尺寸不符")
                comparisons=[(expected,inverted),(actual,inverted),(result,inverted)]
                if mode=="graph-animation":
                    second=QImage(str(directory/"frame-1.png"))
                    if second.size()!=source.size() or len(finished["workflow"]["images"])!=2:
                        raise ValueError("自定义动画缺少第二帧")
                    comparisons.append((second,source))
                error=0
                for y in range(size):
                    for x in range(size):
                        for image,reference in comparisons:
                            color=reference.pixelColor(x,y).getRgb()
                            error=max(error,*(abs(a-b) for a,b in zip(color,image.pixelColor(x,y).getRgb())))
                if error>1:raise ValueError(f"反相与预期像素不符，最大误差 {error}")
                log["maxInvertError"]=error
                log["workflowOutput"]=finished["workflow"]
            colors=set();max_error=0
            for y in range(512):
                for x in range(512):
                    a=actual.pixelColor(x,y).getRgb();b=expected.pixelColor(x,y).getRgb()
                    max_error=max(max_error,*(abs(i-j) for i,j in zip(a,b)))
                    colors.add(a)
            log.update(colors=len(colors),maxChannelError=max_error,pixels=512**2)
            if len(colors)<32 or max_error>1:raise ValueError("Photoshop 输出像素与模型返回结果不符")
            log["outputSha256"]=hashlib.sha256((directory/"photoshop.png").read_bytes()).hexdigest()
            log["passed"]=True
        finally:
            if own and not log.get("passed"):
                try:
                    await cancel_running()
                except (aiohttp.ClientError, asyncio.TimeoutError) as error:
                    log["cancelError"]=str(error)
            log["minFreeMiB"]=min((s[1] for s in log["samples"]), default=None)
            (directory/"report.json").write_text(json.dumps(log,ensure_ascii=False,indent=2),"utf8")
            print("最低显存余量",min(s[1] for s in log["samples"]) if log["samples"] else None,flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("mode",choices=["upscale","generate","fill","expand","refine-region","regions",*REGION_MODES,*GRAPH_MODES])
    parser.add_argument("--prepare-only",action="store_true",help="验证提交数据；有选区时编译工作流并检查样本回写，全程不提交推理")
    parser.add_argument("--large-canvas",action="store_true",help="在 4096 × 2304 测试画布右下角验证区域采集与回写")
    parser.add_argument("--png-history",action="store_true",help="在 Photoshop 关闭原生像素入口后，验证裁切的样本 PNG 随 PSD 重开及历史应用")
    args=parser.parse_args()
    asyncio.run(run(args.mode,args.prepare_only,args.large_canvas,args.png_history))
