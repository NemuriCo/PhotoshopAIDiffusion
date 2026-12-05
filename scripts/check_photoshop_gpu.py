"""Verify one real CCX job and the Photoshop result, sampling physical VRAM throughout."""
import argparse
import asyncio
import hashlib
import json
import subprocess
import tempfile
import time
from pathlib import Path
from zipfile import ZipFile

import aiohttp
from PyQt5.QtGui import QColor, QImage

ROOT=Path(__file__).resolve().parents[1]
BRIDGE="http://127.0.0.1:7823"
COMFY="http://127.0.0.1:8188"
HEADERS={"X-Photoshop-AI":"1"}
MODEL="4x_NMKD-Superscale-SP_178000_G.pth"
STYLE="built-in/digital-artwork-xl.json"


def free_vram():
    line=subprocess.check_output(["nvidia-smi","-i","0","--query-gpu=memory.free","--format=csv,noheader,nounits"],
                                 creationflags=subprocess.CREATE_NO_WINDOW,text=True,timeout=5)
    return int(line.strip())


def launch(directory,mode,size,archive,digest):
    image=QImage(size,size,QImage.Format_RGB32)
    for y in range(size):
        for x in range(size):
            image.setPixelColor(x,y,QColor(int(255*x/(size-1)),int(255*y/(size-1)),80 if (x//16+y//16)%2 else 200))
    if not image.save(str(directory/"input.png")):raise IOError("无法写入测试源图")
    config={"folder":"file:/"+directory.as_posix(),"dir":directory.as_posix(),"archive":digest,"mode":mode,"style":STYLE,"model":MODEL}
    with ZipFile(archive) as z:
        config["html"]=z.read("index.html").decode().split("<body",1)[1].split(">",1)[1].split("<script",1)[0]
        config["css"]=z.read("panel.css").decode()
        pre=["const config="+json.dumps(config)+";","const factories={};"]
        for name in z.namelist():
            if name.endswith(".js"):pre.append("factories["+json.dumps(name)+"]=function(exports,require,fetch){\n"+z.read(name).decode()+"\n};")
        pre.append("const modules={'zh-cn.json':"+z.read("zh-cn.json").decode()+"};")
    script=directory/"gpu.psjs"
    script.write_text("\n".join(pre)+"\n"+(ROOT/"tests/gpu-panel-host.js").read_text("utf8"),"utf8")
    subprocess.Popen([r"C:\Program Files\Adobe\Adobe Photoshop 2023\Photoshop.exe",str(script)],cwd=ROOT,creationflags=subprocess.CREATE_NO_WINDOW)


async def run(mode):
    required=2816 if mode=="upscale" else 7168
    size=128 if mode=="upscale" else 512
    version=json.loads((ROOT/"plugin/manifest.json").read_bytes())["version"]
    archive=ROOT/"dist/packages"/f"PhotoshopAIDiffusion-{version}.ccx"
    runtime=ROOT/".runtime"
    if runtime.resolve()!=runtime:raise ValueError("验收目录不能指向工程外")
    directory=Path(tempfile.mkdtemp(prefix="gpu-"+mode+"-",dir=runtime))
    print(directory,flush=True)
    digest=hashlib.sha256(archive.read_bytes()).hexdigest()
    log={"mode":mode,"archive":digest,"requiredFreeMiB":required,"stopFreeMiB":2048,"submitted":False,"samples":[]}
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=35)) as http:
        async def json_get(url):
            async with http.get(url,headers=HEADERS) as res:
                res.raise_for_status()
                return await res.json()
        async def sample():
            free=await asyncio.to_thread(free_vram)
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
            if own and (await json_get(BRIDGE+"/jobs/"+own))["state"] in ("queued","running"):
                async with http.post(BRIDGE+"/jobs/"+own+"/cancel",headers=HEADERS) as res:log["cancelRequested"]=await res.json()
        try:
            await guard()
            launch(directory,mode,size,archive,digest)
            processed=set()
            last_sample=0
            while time.monotonic()-started<295 and not (directory/"host.json").exists():
                if time.monotonic()-last_sample>=.65:
                    free=await sample()
                    last_sample=time.monotonic()
                    if own and free<log["stopFreeMiB"] and not log.get("cancelRequested"):await cancel_running()
                for req in sorted(directory.glob("*.request")):
                    if req in processed:continue
                    try:spec=json.loads(req.read_bytes())
                    except (ValueError,PermissionError):continue
                    path,method=spec["path"],spec["method"]
                    try:
                        if (method,path)==("POST","/jobs"):
                            if log["submitted"]:raise ValueError("每次验收仅一张")
                            body=req.with_suffix(".body").read_bytes()
                            n=int.from_bytes(body[:4],"big")
                            meta=json.loads(body[4:4+n])
                            if (meta["width"],meta["height"],meta.get("batches",1))!=(size,size,1):raise ValueError("提交尺寸或批次数不符")
                            if mode=="upscale":
                                if meta["upscale"]["model"]!=MODEL or meta["upscale"]["refine"] or meta["upscale"]["factor"]!=4:raise ValueError("放大参数不符")
                            elif meta.get("upscale") or meta["style"]!=STYLE:raise ValueError("生成参数不符")
                            await guard()
                            log["submitted"]=True
                            log["input"]={k:meta.get(k) for k in ("width","height","style","strength","upscale","batches")}
                        elif (method,path) in [("GET","/health"),("POST","/connect"),("GET","/jobs")]:body=None
                        elif own and method=="GET" and path in ["/jobs/"+own+suffix for suffix in ("","/preview","/pixels","/png","/archive")]:body=None
                        else:raise ValueError("未预期的验收请求 "+method+" "+path)
                        async with http.request(method,BRIDGE+path,headers=HEADERS,data=body) as res:
                            status=res.status
                            data=await res.read()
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
            if not log["host"]["passed"]:raise ValueError(log["host"]["error"])
            finished=await json_get(BRIDGE+"/jobs/"+own)
            if finished["state"]!="done":raise ValueError(str(finished))
            record=(await json_get(COMFY+"/history/"+own))[own]
            log["nodes"]=[node["class_type"] for node in record["prompt"][2].values()]
            keys={"batch_size","seed","noise_seed","steps","sampler_name","scheduler","width","height","ckpt_name","model_name"}
            log["execution"]=[{"node":n["class_type"],"parameters":{k:v for k,v in n["inputs"].items() if k in keys}}
                              for n in record["prompt"][2].values() if keys.intersection(n["inputs"])]
            log["comfyStatus"]=record["status"]["status_str"]
            if log["comfyStatus"]!="success":raise ValueError("ComfyUI 历史未标记成功")
            async with http.get(BRIDGE+"/jobs/"+own+"/png",headers=HEADERS) as res:
                res.raise_for_status();expected=QImage.fromData(await res.read())
            actual=QImage(str(directory/"photoshop.png"))
            if actual.isNull() or expected.size()!=actual.size() or actual.width()!=512 or actual.height()!=512:raise ValueError("输出尺寸不符")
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
            if own and not log.get("passed"):await cancel_running()
            log["minFreeMiB"]=min((s[1] for s in log["samples"]), default=None)
            (directory/"report.json").write_text(json.dumps(log,ensure_ascii=False,indent=2),"utf8")
            print("最低显存余量",min(s[1] for s in log["samples"]) if log["samples"] else None,flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("mode",choices=["upscale","generate"])
    asyncio.run(run(parser.parse_args().mode))
