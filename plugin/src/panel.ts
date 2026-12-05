import { Layer, apply, inverseBounds, MaskPlan, capture, Capture, checkCaptureArea, frameBounds, imagingAPI, openUpscaledPixels, unpackPixels } from "./host.js";
import { applyPng, capturePng, chooseExchange, chooseHistoryFolder, writePng, openUpscaledPng, PngHost, readLayerPng } from "./png-host.js";
import {GraphWorkspace, GraphMode, inGraph} from "./graph.js";
import {DocumentSettings,GraphDocuments} from "./graph-document.js";
import {HistoryDocuments,HistoryResult as ResultItem,archivedBody,encodeImage} from "./history-document.js";
import {HistoryView,JobMetadata} from "./history.js";
import {applyGraph, captureGraph, GraphOutput, packPixels} from "./graph-host.js";
import {animationLayers, AnimationWorkspace, FrameRequest, inAnimation} from "./animation.js";
import { bindUpscale, inUpscale, loadUpscalers, updateUpscale, upscaleLabels, upscaleSettings, upscaleStrength } from "./upscale.js";
import { bindStyleEditor } from "./style-editor.js";
import { PickerStyle, StylePicker } from "./style-picker.js";
import { bindPrompt } from "./prompt.js";
import { ConditioningLayers, decodeBindings, Modes } from "./conditioning.js";
import { generationSettings, GenerationModes, ModeStyle } from "./generation.js";
import { QueueOptions } from "./queue.js";
import { importRecording, RecordedFrame, Recording, timeline } from "./recording.js";
import { bindStrengthSlider, LiveScheduler } from "./live.js";
declare function require(name: "photoshop"): PngHost;
declare function require(name: "uxp"): {host: {version: string; uiLocale?: string}};
declare function require(name: "./zh-cn.json"): {translations: Record<string, string>};
const host = require("photoshop");
const runtime = require("uxp").host;
const translations = require("./zh-cn.json").translations;
let nativePixels = true;
try { imagingAPI(host); } catch { nativePixels = false; }
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const style = new StylePicker(()=>{generation.setSampling({style:style.value});controls();}), source = el<HTMLSelectElement>("source");
const lang = el<HTMLSelectElement>("lang");
const strength = el<HTMLElement & { value: number }>("strength");
strength.value = 100;
const generate = el<HTMLButtonElement>("generate"), connect = el<HTMLButtonElement>("connect");
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
let busy = false;
type Sampling = {sampler:string; scheduler:string; steps:number; cfg:number; snap?:(number|null)[]};
type Preset = ModeStyle & PickerStyle & Sampling & { checkpoint: string; live_sampling:Sampling & {snap?:(number|null)[]}; edit: boolean; unblur: boolean; controls: Modes };
let presets: Preset[] = [];
let link: "untried" | "bridge" | "catalog" | "offline" | "comfyError" = "untried";
let modelCount = 0, loraCount = 0;
let exchange = "";
const historyDocuments=new HistoryDocuments(host);
let storageLimit=20*1024**2;
let pending: ResultItem | undefined;
let history: ResultItem[] = [];
const outstanding = new Map<string,ResultItem>();
const observing = new Set<string>();
let documentId: number | undefined;
let documentWidth = 0, documentHeight = 0;
let selectionMode: "fill" | "expand" | undefined;
let documentError = "";
const say = (s: string) => { el("status").textContent = s; };
const tr = (zh: string, en: string) => lang.value === "en" ? en : translations[en] || zh;
const inLive = () => el<HTMLButtonElement>("workspace").value === "live";
const animation = new AnimationWorkspace(host,api,tr,controls,say,pngUrl);
let canGenerateRegion=false,canUseRegionLinks=false, canAnimate=false, canGraph=false, comfyUrl="";
const graphResults=new Map<number,ResultItem>();
let graphLiveDoc:number|undefined;
async function confirmGraph(title:string,message:string) {
  const dlg=document.createElement("dialog");
  const p=document.createElement("p"); p.textContent=message; dlg.appendChild(p);
  for(const [value,label] of [["no",tr("否","No")],["yes",tr("是","Yes")]] as const){
    const b=document.createElement("button"); b.textContent=label; b.addEventListener("click",()=>dlg.close(value));dlg.appendChild(b);
  }
  document.body.appendChild(dlg);
  try {return await (dlg as HTMLDialogElement & {uxpShowModal(o:object):Promise<string>}).uxpShowModal({title})==="yes";}
  finally {dlg.remove();}
}
const graph=new GraphWorkspace(api,tr,controls,say,()=>{if(!generate.disabled)void run(primary);},confirmGraph,new GraphDocuments(host));
const graphLive=new LiveScheduler(()=>inGraph() && graph.mode==="live" && graph.valid && documentId===graphLiveDoc && link==="catalog" ?
  JSON.stringify([documentId,graph.request,host.app.activeDocument.activeHistoryState?.id,documentRevision,
    style.value,el<HTMLTextAreaElement>("positive").value,el<HTMLTextAreaElement>("negative").value]):undefined,
  buildGraphPacket,async(packet,current)=>{if(current())await sendGraph(packet,current);},controls,say);
const liveStrengths = new Map<number,number>();
const liveResults = new Map<number,{id:string; frame:Capture; preview:string}>();
let liveDocument:number|undefined;
let liveProgress = "";
let recording:Recording|undefined;
const pendingRecordings = new Map<number,Recording>();
const importing = new Set<number>();
let startingRecord = false, canRecord = false;
const live = new LiveScheduler(liveSignature,()=>buildPacket(undefined,false,true),generateLive,()=>{
  if (!live.active && recording) stopRecording();
  controls();
},say);
const generation = new GenerationModes(tr,controls,generationSettings(host),say);
const queue = new QueueOptions(tr, scope => void run(async () => {
  const jobs = [...outstanding.values()].filter(j => j.frame.id === documentId && (scope === "all" || j.state === scope));
  const failures = [];
  for (const job of jobs) {
    try {
      await api("/jobs/" + job.id + "/cancel" + (scope === "queued" ? "?scope=queued" : ""), "POST");
      watch(job);
    } catch (err) { failures.push(String(err)); }
  }
  if (failures.length) throw new Error(failures.join("\n"));
}));
const conditioning = new ConditioningLayers(host, tr, (docId, mode, bind, fromRegions) => {
  void run(async () => {
    if (host.app.activeDocument.id !== docId) throw new Error(tr("请切回原文档", "Return to the source document"));
    await submitJob({mode, bind, fromRegions});
  });
}, say, inLive, new DocumentSettings(host,"photoshopAIDiffusionBindings","保存区域与控制层设置",decodeBindings),(present,linked)=>generation.setRegions(present,linked));

function option(menu: HTMLSelectElement, value: string, label: string) {
  const e = document.createElement("option");
  e.setAttribute("value", value); e.textContent = label; menu.appendChild(e);
}
let liveLayout = false;
function showLive(preset:Preset|undefined) {
  const visible = inLive(), id = documentId;
  if (live.active && (!visible || id !== liveDocument || !preset || link !== "catalog")) live.stop();
  for (const name of ["liveActions","liveParams","liveLayerActions","liveDisplay"])
    el(name).style.display = visible ? "flex" : "none";
  if (visible !== liveLayout) {
    liveLayout=visible;
    const slot=el(visible ? "liveLayerActions" : "strengthRow");
    for (const button of visible ? ["addRegionFace","addControlFace"] : ["addControlFace","addRegionFace"]) slot.appendChild(el(button));
    if (!visible && pending?.frame.id === id && pending?.preview) {
      el<HTMLImageElement>("preview").src=pending.preview; el("preview").style.display="block";
    }
  }
  el("generateRow").style.display = visible ? "none" : "flex";
  source.style.display = visible ? "none" : "block";
  el("history").style.display = visible ? "none" : "flex";
  el("progress").style.display = visible ? "none" : "block";
  if (!visible) { liveProgress=""; return; }
  for (const name of ["strengthRow","customInpaint","modeMenu","queueOptions","preview","result"])
    el(name).style.display="none";
  const play=el<HTMLButtonElement>("livePlay");
  play.disabled = importing.has(id!) || (!live.active && (generate.disabled || !preset));
  play.setAttribute("aria-pressed",String(live.active));
  el("playIcon").setAttribute("src","assets/"+(live.active?"pause":"play")+"-dark.png");
  const recordButton=el<HTMLButtonElement>("liveRecord");
  recordButton.disabled = startingRecord || importing.has(id!) ||
    (!recording && !pendingRecordings.has(id!) && (generate.disabled || !preset || !canRecord));
  recordButton.title = pendingRecordings.has(id!) ? tr("导入已保存的录制帧","Import saved frames") :
    link==="catalog" && !canRecord ? tr("请重启项目的新版 Bridge","Restart the updated project Bridge") :
    tr("开始实时生成并将图像作为关键帧插入动画","Start live generation and insert images as keyframes into an animation");
  recordButton.setAttribute("aria-label",recordButton.title);
  recordButton.setAttribute("aria-pressed",String(recording?.document===id && !!recording));
  el("recordIcon").setAttribute("src","assets/"+(recording?"record-active":"record")+"-dark.png");
  const amount=liveStrengths.get(id!) ?? 30;
  drawLiveSlider(amount);
  if (document.activeElement!==el("livePercent")) el<HTMLInputElement>("livePercent").value=String(amount);
  el("livePercent").setAttribute("aria-valuenow",String(amount));
  if (id && document.activeElement !== el("liveSeed")) el<HTMLInputElement>("liveSeed").value=String(queue.liveSeed(id));
  if (id) el("liveSeed").setAttribute("aria-valuenow",String(queue.liveSeed(id)));
  const editing=generation.editing(preset);
  el<HTMLButtonElement>("liveEdit").disabled=!preset?.edit_style || preset.edit;
  el("liveEdit").title=editing ? tr("切换至生成模式","Switch to generate mode") : tr("切换至编辑模式","Switch to edit mode");
  el("liveEditIcon").setAttribute("src","assets/"+(editing?"workspace-generation":"edit")+"-dark.png");
  const result=liveResults.get(id!);
  el<HTMLButtonElement>("liveApplyLayer").disabled=busy || !result;
  el<HTMLButtonElement>("liveApply").disabled=busy || !result || !nativePixels;
  const img=el<HTMLImageElement>("liveImage");
  if (result && img.getAttribute("data-job")!==result.id) { img.src=result.preview; img.setAttribute("data-job",result.id); }
  img.style.display=result?"block":"none";
  el("liveProgress").textContent=live.active ? liveProgress : "";
}

function liveSignature() {
  if (!inLive() || !liveDocument || documentId!==liveDocument || !host.app.documents.length) return undefined;
  const doc=host.app.activeDocument;
  if (doc.id!==liveDocument || !presets.some(s=>s.id===style.value)) return undefined;
  return JSON.stringify([doc.id,doc.width,doc.height,doc.activeHistoryState?.id ?? Math.floor(Date.now()/1000),
    doc.activeLayers[0]?.id,documentRevision,style.value,liveStrengths.get(doc.id) ?? 30,queue.liveSeed(doc.id),
    generation.editing(presets.find(p=>p.id===style.value)),el<HTMLTextAreaElement>("positive").value,
    el<HTMLTextAreaElement>("negative").value,conditioning.liveState()]);
}

async function generateLive(packet:Awaited<ReturnType<typeof buildPacket>>,current:()=>boolean) {
  const valid=()=>current() && host.app.documents.length>0 && host.app.activeDocument.id===packet.frame.id && inLive();
  if (!valid()) return;
  const reply=await (await api("/jobs","POST",packet.body.buffer)).json();
  style.used(packet.styleId);
  const path="/jobs/"+reply.id;
  let retained=false, finished=false;
  try {
    for (;;) {
      const state=await (await api(path)).json();
      if (state.state==="error" || state.state==="cancelled") {
        finished=true; throw new Error(state.error || tr("任务已取消","Job cancelled"));
      }
      if (state.state==="done") { finished=true; break; }
      if (valid()) {
        liveProgress=Math.round(state.progress*100)+"%";
        el("liveProgress").textContent=liveProgress;
      }
      await delay(100);
    }
    if (!valid()) return;
    const data=new Uint8Array(await (await api(path+"/live-preview")).arrayBuffer());
    let binary="";
    for (let i=0;i<data.length;i+=8192) binary+=String.fromCharCode(...data.subarray(i,i+8192));
    if (!valid()) return;
    const previous=liveResults.get(packet.frame.id);
    liveResults.set(packet.frame.id,{id:reply.id,frame:packet.frame,preview:"data:image/png;base64,"+btoa(binary)});
    retained=true; liveProgress=""; controls();
    try {
      if (recording && recording.document===packet.frame.id) {
        const take = recording, f = packet.frame;
        if (f.docWidth!==take.width || f.docHeight!==take.height || host.app.activeDocument.path!==take.path)
          throw new Error(tr("录制文档或尺寸已改变","Recording document or dimensions changed"));
        take.writing = (async()=>{
          const body = JSON.stringify({source:take.path,document:f.id,width:f.docWidth,height:f.docHeight,x:f.area.left,y:f.area.top});
          const frame:RecordedFrame = await (await api(path+"/record","POST",body)).json();
          take.frames.push(frame);
          take.prompt = packet.prompt;
        })();
        await take.writing;
      }
    } finally { if (previous) await releaseLive(previous.id); }
  } finally {
    if (finished && !retained) await releaseLive(reply.id);
  }
}
async function releaseLive(id:string) {
  const response=await fetch("http://127.0.0.1:7823/jobs/"+id,{method:"DELETE",headers:{"X-Photoshop-AI":"1"}});
  if (!response.ok && response.status!==404) throw new Error(await response.text());
}
async function applyLive(newLayer:boolean) {
  const result=liveResults.get(documentId!);
  if (!result) return;
  const layerId=newLayer ? undefined : host.app.activeDocument.activeLayers[0]?.id;
  if (!newLayer && !layerId) throw new Error(tr("请选择图层","Select a layer"));
  const name=tr("实时","Live")+" · AI";
  if (nativePixels) {
    const bytes=await (await api("/jobs/"+result.id+"/pixels")).arrayBuffer();
    await apply(host,result.frame,new Uint8Array(bytes),name,layerId);
  } else {
    const f=result.frame, cropped=f.width!==f.docWidth || f.height!==f.docHeight;
    const suffix=cropped ? "/live-png?width="+f.docWidth+"&height="+f.docHeight+"&x="+f.area.left+"&y="+f.area.top : "/png";
    const bytes=await (await api("/jobs/"+result.id+suffix)).arrayBuffer();
    await applyPng(host,result.frame,bytes,name,await chooseExchange(exchange));
  }
}
async function finishRecording(take:Recording) {
  if (importing.has(take.document)) return;
  importing.add(take.document);
  controls();
  try {
    try { await take.writing; }
    finally {
      if (take.frames.length) {
        if (!host.app.documents.length || host.app.activeDocument.id!==take.document)
          throw new Error(tr("切回原文档，再点录制按钮导入已保存的帧","Return to the source document and press Record to import saved frames"));
        await importRecording(host,take);
      }
      pendingRecordings.delete(take.document);
    }
  } catch (error) { say(String(error)); }
  finally { importing.delete(take.document); controls(); }
}
function stopRecording() {
  const take = recording!;
  recording = undefined;
  pendingRecordings.set(take.document,take);
  void finishRecording(take);
}
el("liveRecord").addEventListener("click",async()=>{
  if (startingRecord || !documentId || importing.has(documentId)) return;
  const pendingTake = pendingRecordings.get(documentId);
  if (pendingTake) { await finishRecording(pendingTake); return; }
  if (recording) { live.stop(); return; }
  if (!canRecord || generate.disabled || !inLive()) return;
  const doc = host.app.activeDocument;
  let path:string|undefined;
  try { path = doc.path; } catch { /* Unsaved documents may have no file reference. */ }
  if (!path || (!doc.cloudDocument && !/[\\\\/]/.test(path))) {
    say(tr("请先保存文档，再录制帧！","Cannot save recorded frames, document must be saved first!"));
    return;
  }
  startingRecord=true; controls();
  try {
    const root = await chooseExchange(exchange);
    if (!host.app.documents.length || host.app.activeDocument.id!==doc.id || doc.path!==path || !inLive() || generate.disabled) return;
    recording={document:doc.id,path,width:doc.width,height:doc.height,exchange:root,
      prompt:el<HTMLTextAreaElement>("positive").value,frames:[]};
    liveDocument=doc.id; liveProgress=""; say(""); live.start();
  } catch (error) { say(String(error)); }
  finally { startingRecord=false; controls(); }
});
el("livePlay").addEventListener("click",()=>{
  if (live.active) { live.stop(); return; }
  if (!documentId || generate.disabled || !inLive()) return;
  liveDocument=documentId; liveProgress=""; say(""); live.start();
});
el("liveEdit").addEventListener("click",()=>generation.toggleEdit());
el("liveApply").addEventListener("click",()=>run(()=>applyLive(false)));
el("liveApplyLayer").addEventListener("click",()=>run(()=>applyLive(true)));
function snapStrength(value:number, liveQuality = true) {
  const chosen = presets.find(p=>p.id===style.value);
  const active = generation.editing(chosen) && chosen?.edit_style ? presets.find(p=>p.id===chosen.edit_style) : chosen;
  return (liveQuality || (inAnimation() && animation.fast) ? active?.live_sampling : active)?.snap?.[value-1];
}
const drawLiveSlider=bindStrengthSlider("liveStrength","liveHandle","liveFill",()=>liveStrengths.get(documentId!) ?? 30,value=>{
  if (documentId) liveStrengths.set(documentId,snapStrength(value)||value);
  controls();
});
function setStrength(value:number){
  strength.value=value;
  generation.setSampling({strength:value});
}
const drawStrength=bindStrengthSlider("strength","strengthHandle","strengthFill",()=>Number(strength.value),value=>{
  setStrength(snapStrength(value,false)||value);
  controls();
});
for (const [field,up,down] of [["livePercent","strengthUp","strengthDown"],["liveSeed","seedUp","seedDown"],
    ["strengthNumber","generateStrengthUp","generateStrengthDown"]] as const) {
  const input=el<HTMLInputElement>(field), percent=field!=="liveSeed", normal=field==="strengthNumber";
  const min=percent?1:0, max=percent?100:2**32-1;
  const set=(step:number)=>{
    if (!documentId) return;
    const previous=normal ? Number(strength.value) : percent ? liveStrengths.get(documentId) ?? 30 : queue.liveSeed(documentId);
    const clamp=(v:number)=>Math.max(min,Math.min(max,v));
    let value=previous;
    if (step===0) {
      if (/^\d+$/.test(input.value.trim())) value=clamp(Number(input.value));
    } else if (percent) {
      const point=(v:number)=>clamp(snapStrength(v,!normal) || Math.floor(v/5)*5);
      let next=clamp(previous+step);
      while (next>min && next<max && point(next)===point(previous)) next+=step;
      value=point(next);
    } else value=clamp(previous+step);
    if (normal) setStrength(value);
    else if (percent) liveStrengths.set(documentId,value); else queue.liveSeed(documentId,value);
    input.value=String(value); controls();
  };
  input.addEventListener("change",()=>set(0));
  for (const [id,step] of [[up,1],[down,-1]] as const) el(id).addEventListener("click",()=>set(step));
  input.addEventListener("keydown",e=>{
    if (e.key==="ArrowUp" || e.key==="ArrowDown") { e.preventDefault(); set(e.key==="ArrowUp"?1:-1); }
  });
  input.addEventListener("wheel",e=>{
    if (document.activeElement===input && e.deltaY) { e.preventDefault(); set(e.deltaY<0?1:-1); }
  });
}
el("liveRandom").addEventListener("click",()=>{ if (documentId) { queue.liveSeed(documentId,Math.floor(Math.random()*2**32)); controls(); } });
function controls() {
  document.body.setAttribute("data-workspace",el<HTMLButtonElement>("workspace").value || "generation");
  const preset = presets.find(s => s.id === style.value);
  const upscale = inUpscale();
  const canUpscale = updateUpscale(preset, tr, documentWidth, documentHeight);
  queue.refresh(documentId,lang.value,!upscale && !inAnimation(),[...outstanding.values()]);
  generate.disabled = busy || link !== "catalog" || (upscale ? !canUpscale : !preset) || !documentId || !!documentError;
  connect.disabled = busy;
  el("result").style.display = pending?.frame.id === documentId && pending ? "flex" : "none";
  el<HTMLButtonElement>("apply").disabled = busy || pending?.state !== "done";
  el<HTMLButtonElement>("discard").disabled = busy;
  el<HTMLButtonElement>("apply").textContent = pending?.upscale ? tr("打开为新文档", "Open as New Document") : tr("应用", "Apply");
  el("discard").textContent = tr("丢弃图像", "Discard Image");
  generation.refresh(documentId,preset,presets,selectionMode,Number(strength.value)<100,upscale,conditioning.contextLayers(),lang.value);
  conditioning.setDocument(documentId,!upscale && generation.editing(preset));
  const effective = !upscale && generation.editing(preset) ? presets.find(p=>p.id===preset?.edit_style) || preset : preset;
  conditioning.setModes(effective?.controls,lang.value,!!effective?.edit);
  if (upscale) el("generateLabel").textContent=tr("放大","Upscale");
  source.disabled = busy;
  drawStrength(Number(strength.value));
  if (document.activeElement!==el("strengthNumber")) el<HTMLInputElement>("strengthNumber").value = String(strength.value);
  el("strengthNumber").setAttribute("aria-valuenow",String(strength.value));
  animation.refresh(documentId,animationRevision,readTargetPreview);
  const sampling=inLive() || (inAnimation() && animation.fast) ? effective?.live_sampling : effective;
  el("sampling").textContent = sampling ? [sampling.sampler, sampling.scheduler, sampling.steps + tr(" 步", " steps"), "CFG " + sampling.cfg].join(" · ") : "";
  const unknown = tr("待检查", "unchecked");
  const available = tr("已连接", "connected");
  const offline = tr("不可用", "unavailable");
  const bridgeState = link === "untried" ? unknown : link === "offline" ? offline : available;
  const comfyState = link === "catalog" ? available : link === "comfyError" ? offline : unknown;
  el("connection").textContent = "Bridge: " + bridgeState + " · ComfyUI: " + comfyState +
    (link === "catalog" ? "\n" + modelCount + tr(" 个模型", " models") + " · " + loraCount + " LoRA · " + presets.length + tr(" 个风格", " styles") : "");
  el("documentState").textContent = documentError || (!documentId ? tr("请打开 Photoshop 文档", "Open a Photoshop document") :
    link === "catalog" && style.value && !preset ? tr("所选风格的模型不可用", "Style checkpoint is unavailable") : "");
  showLive(preset);
  if (inAnimation()) {
    if (link==="catalog" && !canAnimate) {
      generate.disabled=true; el("documentState").textContent=tr("请重启项目的新版 Bridge","Restart the updated project Bridge");
    }
  } else generate.title="";
  graph.update(documentId,link==="catalog" && canGraph,comfyUrl,presets,
    inGraph() && documentId && host.app.documents.length ? animationLayers(host.app.activeDocument.layers).map(e=>({id:e.layer.id,name:e.layer.name})):[],
    lang.value,graphLive.active,graphResults.has(documentId!));
  if(graphLive.active && (!inGraph() || graph.mode!=="live" || documentId!==graphLiveDoc || !graph.valid))graphLive.stop();
  if(inGraph()){
    generate.disabled=busy || !documentId || !!documentError || !graph.valid;
    if(!canGraph && link==="catalog")el("documentState").textContent=tr("请重启项目的新版 Bridge","Restart the updated project Bridge");
    if(graph.mode==="live"){
      const latest=graphResults.get(documentId!);
      el("history").style.display="none";el("result").style.display="none";
      el("preview").style.display=latest?"block":"none";
      if(latest)el<HTMLImageElement>("preview").src=latest.preview;
    }
  }
}
async function readTargetPreview(id:number,layerId:number,path:number[],group:boolean) {
  const {frame}=await frameBounds(host,true);
  if (frame.id!==id) throw new Error("源文档已改变");
  checkCaptureArea(frame);
  let siblings=host.app.activeDocument.layers;
  let target:Layer|undefined;
  for (const index of path) {
    target=siblings[index];
    siblings=target?.kind==="group" ? target.layers || [] : [];
  }
  if (!target || target.id!==layerId) throw new Error("目标层已改变");
  const b=target.bounds;
  if (b.right<=Math.max(0,b.left) || b.bottom<=Math.max(0,b.top) || b.left>=frame.width || b.top>=frame.height) return null;
  if (!nativePixels || group) {
    await chooseExchange(exchange);
    const bytes=await readLayerPng(host,frame,layerId,path,frame.area);
    return bytes.buffer as ArrayBuffer;
  }
  const data=await imagingAPI(host).getPixels({documentID:frame.id,layerID:layerId,sourceBounds:frame.area,
    colorSpace:"RGB",colorProfile:"sRGB IEC61966-2.1",componentSize:8,applyAlpha:false});
  const {pixels,components}=await unpackPixels(data,frame.area,false);
  return (await api("/animation/preview?w="+frame.width+"&h="+frame.height+"&c="+components,"POST",
    pixels.buffer.slice(pixels.byteOffset,pixels.byteOffset+pixels.byteLength) as ArrayBuffer)).arrayBuffer();
}
function labels() {
  upscaleLabels(tr);
  for (const [id,key] of [["livePlay","Start/stop live preview"],["liveRecord","Start live generation and insert images as keyframes into an animation"],["liveApply","Copy the current result to the active layer"],
    ["liveApplyLayer","Create a new layer with the current result"],["liveRandom","Generate a random seed value to get a variation of the image."]] as const) {
    el(id).title=tr(key,key); el(id).setAttribute("aria-label",tr(key,key));
  }
  el("liveStrengthLabel").textContent = tr("强度","Strength")+": ";
  el("liveSeedLabel").textContent = tr("种子","Seed")+": ";
  const seedTip="The seed controls the random part of the output. The same seed value will always produce the same result.";
  el("liveSeedBox").title=tr(seedTip,seedTip);
  for (const [id,zh,en] of [["strengthUp","增加强度","Increase strength"],["strengthDown","降低强度","Decrease strength"],
    ["seedUp","增加种子值","Increase seed"],["seedDown","减小种子值","Decrease seed"],
    ["generateStrengthUp","增加强度","Increase strength"],["generateStrengthDown","降低强度","Decrease strength"]])
    el(id!).setAttribute("aria-label",tr(zh!,en!));
  const selected = source.value;
  source.innerHTML = "";
  option(source, "canvas", tr("合成画布", "Canvas")); option(source, "layer", tr("当前图层", "Active Layer"));
  source.setAttribute("value", selected || "canvas");
  el("connect").textContent = tr("连接", "Connect");
  el("settingsToggle").title = el("workspaceSettings").textContent = tr("设置","Settings");
  el("settingsToggle").setAttribute("aria-label",el("settingsToggle").title);
  el("queueToggle").setAttribute("aria-label",tr("任务队列","Job Queue"));
  el("addControl").setAttribute("aria-label",tr("添加控制层","Add Control Layer"));
  el("addRegion").setAttribute("aria-label",tr("添加区域","Add Region"));
  el("editStyles").textContent = tr("风格预设","Style Presets");
  el("negativeLabel").textContent = tr("负面提示词","Negative Prompt");
  el<HTMLTextAreaElement>("positive").placeholder = tr("描述你想看到的内容，也可留空。", "Describe the content you want to see, or leave empty.");
  el<HTMLTextAreaElement>("negative").placeholder = tr("描述你想避免的内容。", "Describe content you want to avoid.");
  el("strengthLabel").textContent = tr("强度", "Strength")+": ";
  if (!presets.length) {
    style.unavailable(link === "catalog" ? tr("没有匹配的风格", "No matching styles") : tr("连接后读取风格", "Connect to load styles"));
  }
  controls();
}
async function api(path: string, method = "GET", body?: ArrayBuffer | string) {
  const r = await fetch("http://127.0.0.1:7823" + path, { method, headers: {
    "X-Photoshop-AI": "1", "Content-Type": typeof body === "string" ? "application/json" : "application/octet-stream"
  }, body });
  if (!r.ok) {
    const text = await r.text();
    let msg = text;
    try { msg = JSON.parse(text).error || text; } catch { /* HTTP text response */ }
    throw new Error(msg);
  }
  return r;
}
async function run(fn: () => Promise<void>) {
  if (busy) return;
  busy = true; controls();
  try { await fn(); } catch (e) { say(e instanceof Error ? e.message : String(e)); }
  finally { busy = false; controls(); }
}
function clearResult() {
  pending = undefined;
  const preview = el<HTMLImageElement>("preview"); preview.style.display = "none"; preview.removeAttribute("src");
}
const historyView=new HistoryView<ResultItem>(el("history"),el("historyMenu"),s=>tr(s,s),item=>{
  if(!item)clearResult();else{
    pending=item;const image=el<HTMLImageElement>("preview");image.src=item.preview;image.style.display="block";
  }
  controls();
},items=>void run(async()=>{try{for(const item of items)await applyHistoryItem(item);}finally{renderHistory();}}),
(op,items,confirm)=>void run(async()=>{
  const item=items[0];if(!item || item.frame.id!==documentId)return;
  const data=item.metadata || {};
  if(op==="clear" || op==="discard"){
    if(confirm && !await confirmGraph(tr(op==="clear"?"清空历史记录":"丢弃图像",op==="clear"?"Clear History":"Discard Image"),
      op==="clear"?tr("确定要丢弃所有生成的图像吗？","Are you sure you want to discard all generated images?"):
        tr("确定要丢弃所选图像吗？","Are you sure you want to discard the selected images?")))return;
    const targets=op==="clear"?history.filter(i=>i.frame.id===item.frame.id):items;
    try{for(const selected of targets)await discardHistoryItem(selected);}finally{renderHistory();}
  }else if(op==="prompt" || op==="evaluated"){
    const positive=String((op==="evaluated"?data.prompt_eval:undefined) ?? data.prompt ?? "");
    if(!conditioning.restoreRegionPrompt(positive)){
      el<HTMLTextAreaElement>("positive").value=positive;
      el<HTMLTextAreaElement>("negative").value=String((op==="evaluated"?data.negative_prompt_eval:undefined) ?? data.negative_prompt ?? "");
      generation.save();
    }
    if(inGraph())graph.restoreParameters(data);
    await writeClipboard(positive);
  }else if(op==="strength"){setStrength(Math.round(Number(data.strength ?? 1)*100));controls();}
  else if(op==="style"){style.select(String(data.style));generation.setSampling({style:style.value});controls();}
  else if(op==="seed" && item.seed!=null){
    queue.useFixedSeed(item.frame.id,item.seed);controls();
  }else if(op==="info"){
    const s=presets.find(p=>p.id===data.style);
    await writeClipboard(JSON.stringify(s?{...data,style:s.name+" ("+s.id+")"}:data,null,2));
  }else if(op==="save")await saveHistoryImages(items);
}),(op,item)=>op==="save"?!!sourcePath():op==="style"?presets.some(s=>s.id===item.metadata?.style):op==="seed"?item.seed!=null:true,
id=>presets.find(p=>p.id===id)?.name || id);
async function writeClipboard(text:string){
  const clipboard=navigator.clipboard as Clipboard & {setContent?:(data:Record<string,string>)=>Promise<void>};
  if(clipboard?.setContent)await clipboard.setContent({"text/plain":text});
  else if(clipboard?.writeText)await clipboard.writeText(text);
  else throw Error(tr("当前宿主无法写入剪贴板","Clipboard is unavailable"));
}
function sourcePath(){
  try{
    const doc=host.app.activeDocument,p=doc.path;
    return !doc.cloudDocument && p && /[\\/]/.test(p)?p.replace(/\\/g,"/"):"";
  }catch{return "";}
}
async function saveHistoryImages(items:ResultItem[]){
  const path=sourcePath(),id=documentId;if(!id || !path)return;
  const slash=path.lastIndexOf("/");
  const directory=await chooseHistoryFolder(path.slice(0,slash));if(!directory)return;
  if(sourcePath()!==path || host.app.activeDocument.id!==id)throw Error("源文档已切换");
  if(!nativePixels)await chooseExchange(exchange);
  const frame=nativePixels?await capture(host,true,false,undefined,true):await capturePng(host,true,false,true);
  if(frame.id!==id || !frame.pixels)throw Error("无法读取当前画布");
  const names=new Set((await directory.getEntries()).map(e=>e.name.toLowerCase()));
  const pad=(n:number)=>String(n).padStart(2,"0");
  for(const item of items){
    if(item.frame.id!==id)throw Error("源文档已切换");
    const index=item.graph?.index || 0;
    const d=new Date(item.timestamp ?? Date.now());
    const stamp=d.getFullYear()+pad(d.getMonth()+1)+pad(d.getDate())+"-"+pad(d.getHours())+pad(d.getMinutes())+pad(d.getSeconds());
    const prompt=(item.title || "no prompt").slice(0,40).replace(/[^\p{L}\p{N} _-]/gu,"");
    const base=path.slice(slash+1).replace(/\.[^.]+$/,"")+"-generated-"+stamp+"-"+index+"-"+prompt;
    let name=base+".png";for(let n=1;names.has(name.toLowerCase());n++)name=base+"-"+n+".png";
    const q="?w="+frame.width+"&h="+frame.height+"&c="+frame.components+"&x="+item.frame.area.left+"&y="+item.frame.area.top+(item.graph?"&index="+index:"");
    const bytes=await resultBytes(item,"history-image",q,frame.pixels.buffer);
    await writePng(directory,name,bytes);
    names.add(name.toLowerCase());
  }
}
function renderHistory() {
  historyView.show(history.filter(item=>item.frame.id===documentId),pending?.frame.id===documentId?pending:undefined);
}
let documentRevision = 0;
let animationRevision="";
let refreshTimer: ReturnType<typeof setTimeout>;
function scheduleDocumentRefresh() {
  const revision = ++documentRevision;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    let id: number | undefined;
    let width = 0, height = 0;
    let selection: typeof selectionMode;
    let error = "";
    let timeKey="";
    try {
      if (host.app.documents.length) {
        const {frame, selected} = await frameBounds(host);
        id = frame.id;
        await Promise.all([generation.load(id),conditioning.load(id)]);
        width = frame.docWidth; height = frame.docHeight;
        if (inAnimation()) timeKey=[id,(await timeline(host)).current,host.app.activeDocument.activeHistoryState?.id,width,height].join(":");
        if (selected) selection = frame.width >= frame.docWidth || frame.height >= frame.docHeight ? "expand" : "fill";
      }
    } catch (e) { error = String(e); }
    if (revision !== documentRevision) return;
    const changedDocument=documentId!==id;
    documentId = id; selectionMode = selection; documentError = error;
    animationRevision=timeKey;
    documentWidth = width; documentHeight = height;
    const saved=generation.settingsFor(id);
    style.setDocument(id,saved?.style);
    if(changedDocument)strength.value=saved?.strength ?? 100;
    conditioning.setDocument(id);
    const preview = el<HTMLImageElement>("preview");
    preview.style.display = pending && pending.preview && pending.frame.id === id ? "block" : "none";
    controls();
    if(changedDocument){
      const open=new Set(Array.from(host.app.documents,d=>d.id));
      generation.releaseClosed(open);
      conditioning.releaseClosed(open);
      historyDocuments.releaseClosed(open);
      history=history.filter(item=>open.has(item.frame.id));
      renderHistory();
      if(id!==undefined){
        try{
          const restored=await historyDocuments.read(id);
          if(documentId!==id)return;
          for(const row of restored)if(!history.some(item=>item.frame.id===id && item.id===row.id && item.graph?.index===row.graph?.index))history.push(row);
          renderHistory();
        }catch(e){say(String(e));}
      }
    }
  }, 120);
}
function watch(item: ResultItem) {
  if (observing.has(item.id)) return;
  observing.add(item.id);
  void observe(item).catch(error => say(String(error))).finally(() => { observing.delete(item.id); controls(); });
}
async function awaitJob(item:ResultItem) {
  const path = "/jobs/" + item.id;
  for (;;) {
    const status: { state: string; progress: number; error: string } = await (await api(path)).json();
    item.state = status.state;
    if (status.state === "error" || status.state === "cancelled") {
      outstanding.delete(item.id);
      throw new Error(status.error || tr("任务已取消","Job cancelled"));
    }
    if (item.frame.id === documentId && status.state !== "queued")
      el("progress").setAttribute("value", String(Math.round(status.progress * 100)));
    if (status.state === "done") {
      const result=status as typeof status & {workflow?:GraphOutput;metadata?:JobMetadata;timestamp?:number};
      if(result.metadata){
        item.metadata=result.metadata;
        if(!item.upscale && !item.bindControl && typeof result.metadata.prompt_eval==="string")item.title=result.metadata.prompt_eval;
      }
      if(result.timestamp)item.timestamp=result.timestamp;
      return result;
    }
    if (item.frame.id === documentId && status.state === "running") say(tr("正在生成", "Generating"));
    controls();
    await delay(600);
  }
}
function pngUrl(buffer:ArrayBuffer) {
  return "data:image/png;base64,"+encodeImage(buffer);
}
const storing=new WeakMap<ResultItem,Promise<void>>();
async function storeResults(items:ResultItem[]){
  const writing=archiveResults(items);
  for(const item of items)storing.set(item,writing);
  try{await writing;}finally{for(const item of items)storing.delete(item);}
}
async function archiveResults(items:ResultItem[]){
  const item=items[0];
  if(!item || item.upscale || item.bindControl)return;
  const images:Record<string,string>={};
  const count=item.graph?.output.images.length ?? 1;
  for(let i=0;i<count;i++){
    const response=await api("/jobs/"+item.id+"/archive"+(item.graph?"?index="+i:""));
    images[String(i)]=encodeImage(await response.arrayBuffer());
  }
  await historyDocuments.add(items,images,storageLimit);
}
async function resultBytes(item:ResultItem,output:string,query="",canvas?:ArrayBuffer,i=item.graph?.index ?? 0){
  if(!item.fromDocument)return (await api("/jobs/"+item.id+"/"+output+query,canvas?"POST":"GET",canvas)).arrayBuffer();
  const image=historyDocuments.image(item,i);
  if(!image)throw Error("文档中找不到这张历史图像");
  const {data,length}=archivedBody(image,canvas);
  const offset=item.graph?.output.offset || [item.frame.area.left,item.frame.area.top];
  const extra=query?query.slice(1).split("&").filter(p=>!p.startsWith("x=") && !p.startsWith("y=")).join("&"):"";
  return (await api("/history/"+output+"?length="+length+"&x="+offset[0]+"&y="+offset[1]+(extra?"&"+extra:""),"POST",data)).arrayBuffer();
}
async function observe(item:ResultItem) {
  await awaitJob(item);
  const img = el<HTMLImageElement>("preview");
  item.preview = pngUrl(await (await api("/jobs/"+item.id+"/preview")).arrayBuffer());
  outstanding.delete(item.id);
  history.push(item);
  if (item.frame.id === documentId) {
    pending = item;
    img.src = item.preview; img.style.display = "block";
    say("");
  }
  renderHistory();
  await storeResults([item]);
  await syncHistory();
}
async function syncHistory() {
  const known = new Set([...history.map(i => i.id), ...outstanding.keys(), ...Array.from(liveResults.values(),r=>r.id),
    ...Array.from(graphResults.values(),r=>r.id)]);
  const {ids} = await (await api("/jobs")).json() as {ids: string[]};
  const expired = (id: string) => known.has(id) && !ids.includes(id);
  history = history.filter(item => {
    if(!expired(item.id))return true;
    if(!historyDocuments.image(item))return false;
    item.fromDocument=true;return true;
  });
  for (const [doc,item] of liveResults) if (expired(item.id)) liveResults.delete(doc);
  for (const [doc,item] of graphResults) if (expired(item.id)) graphResults.delete(doc);
  for (const id of outstanding.keys()) if (expired(id)) outstanding.delete(id);
  if (pending && expired(pending.id) && !history.includes(pending)) clearResult();
  renderHistory();
}

function connectPanel(preferred?: string) { return run(async () => {
  const origin = documentId;
  const old = preferred || style.value;
  presets = [];
  link = "untried";
  labels();
  say(tr("正在连接本地 Bridge…", "Connecting to local Bridge…"));
  try {
    const health = await (await api("/health")).json();
    exchange = health.exchange;
    if(Number.isFinite(health.history_storage) && health.history_storage>=0)storageLimit=health.history_storage*1024**2;
  } catch (e) {
    link = "offline";
    el("preferences").style.display = "block";
    throw new Error(tr("无法连接 Bridge。请在项目目录启动 .venv\\Scripts\\python.exe -m bridge.server。", "Bridge unavailable. Start .venv\\Scripts\\python.exe -m bridge.server in the project directory.") + " " + String(e));
  }
  link = "bridge"; controls();
  say(tr("正在检查 ComfyUI 节点、模型和风格…", "Checking ComfyUI nodes, models and styles…"));
  let data: {styles: Preset[]; models: string[]; loras: string[]; upscalers: string[];
    recording?:boolean; animation_sampling?:boolean; custom_workflows?:boolean; multi_layer_regions?:boolean; generation_region?:boolean; comfy:string; recentStyles:string[]; recentStylesCount:number; initialStyle:PickerStyle};
  try {
    data = await (await api("/connect", "POST")).json();
    if (!("live" in data) || !("generation_modes" in data) || !data.initialStyle?.id || !Array.isArray(data.recentStyles) || !Array.isArray(data.upscalers)
        || !data.styles.every(s => s.controls?.reference && s.icon))
      throw new Error(tr("请重启项目的新版 Bridge", "Restart the updated project Bridge"));
  } catch (e) {
    link = "comfyError";
    el("preferences").style.display = "block";
    throw e;
  }
  canGenerateRegion=data.generation_region===true;
  canUseRegionLinks=data.multi_layer_regions===true;
  canGraph=data.custom_workflows===true;comfyUrl=data.comfy;
  canRecord = data.recording === true;
  canAnimate = data.animation_sampling === true;
  link = "catalog"; presets = data.styles; modelCount = data.models.length; loraCount = data.loras.length;
  loadUpscalers(data.upscalers, tr);
  style.load(presets,data.recentStyles,data.recentStylesCount,data.initialStyle,origin === documentId ? old : undefined);
  labels();
  await syncHistory();
  for (const item of outstanding.values()) watch(item);
  say(presets.length ? "" : tr("当前模型没有匹配的风格", "No style matches the installed models"));
}); }
connect.addEventListener("click", () => connectPanel());
el("workspaceSettings").addEventListener("click", () => {
  el("workspaceMenu").style.display = "none"; el("preferences").style.display = "block";
});
el("settingsToggle").addEventListener("click", () => {
  const p = el("preferences"); p.style.display = p.style.display === "block" ? "none" : "block";
});
bindPrompt(() => { if (!inLive() && !inUpscale() && !generate.disabled) void run(primary); },()=>generation.save());
bindStyleEditor(el("editStyles"), el("styleEditor"), api, tr, () => style.value, connectPanel);
bindUpscale(controls);
type Preprocessor = {mode:string; bind:(id:number)=>void; fromRegions?:boolean};
async function buildPacket(preprocessor?:Preprocessor, replace = false, liveJob = false, anim?:FrameRequest) {
  const upscale = !preprocessor && inUpscale() ? upscaleSettings() : undefined;
  const origin = documentId!;
  const queueSettings = queue.settings(origin, !upscale && !preprocessor, [...outstanding.values()]);
  if (liveJob) Object.assign(queueSettings,{batches:1,seed:queue.liveSeed(origin),replace:[]});
  if (anim) Object.assign(queueSettings,{batches:1,seed:anim.seed,replace:anim.replace});
  if (replace) {
    queueSettings.front = false;
    queueSettings.replace = [...outstanding.values()].filter(j => j.frame.id === origin && j.state === "queued").map(j => j.id);
  }
  const styleId = style.value || "";
  const editing = !upscale && !preprocessor && generation.editing(presets.find(p=>p.id===styleId));
  const options = generation.snapshot();
  if (liveJob) { options.mode="fill"; options.context="automatic"; }
  const negative = el<HTMLTextAreaElement>("negative").value;
  const fromRegions = !!preprocessor?.fromRegions;
  const amount = liveJob ? (liveStrengths.get(origin) ?? 30)/100 : fromRegions ? 1 : upscale ? upscaleStrength() : Number(strength.value) / 100;
  const wholeCanvas = !!upscale || !!preprocessor || !!anim;
  const read = !fromRegions && (!!upscale || !!preprocessor || amount < 1 || editing);
  const layerOnly = !!anim?.source || (!liveJob && !wholeCanvas && source.value === "layer");
  const isolated=anim?.source && read && (!nativePixels || host.app.activeDocument.activeLayers[0]?.kind==="group");
  const useLayers = fromRegions || (!preprocessor && (!upscale || (upscale.refine && upscale.use_prompt)));
  if (!nativePixels && (/<layer:[^>]+>/i.test(el<HTMLTextAreaElement>("positive").value) || read || (useLayers && documentId && conditioning.hasLayers(documentId)))) await chooseExchange(exchange);
  const prompt = el<HTMLTextAreaElement>("positive").value;
  const preset=presets.find(p=>p.id===styleId);
  const sd15=(editing && preset?.edit_style ? presets.find(p=>p.id===preset.edit_style) : preset)?.icon==="sd-version-15";
  let liveRegion:number|undefined;
  let scope:number|undefined;
  const normal=!liveJob && !wholeCanvas && !inGraph();
  const regionContext=liveJob || normal ? async (f:Capture) => {
    scope=normal?conditioning.generationScope(options.regionOnly):undefined;
    if(scope && !canGenerateRegion)throw Error(tr("请重启项目的新版 Bridge","Restart the updated project Bridge"));
    const region=liveJob?conditioning.liveRegion():scope?conditioning.contextLayers().find(l=>l.id===scope):undefined;
    if (!region) return undefined;
    const b=region.bounds, left=Math.max(0,Math.floor(b.left)), top=Math.max(0,Math.floor(b.top));
    const w=Math.min(f.docWidth,Math.ceil(b.right))-left, h=Math.min(f.docHeight,Math.ceil(b.bottom))-top;
    if (liveJob && w===f.docWidth && h===f.docHeight) return undefined;
    if (w<=0 || h<=0) throw new Error(tr("区域图层没有像素","Region layer is empty"));
    if(liveJob)liveRegion=region.id;
    return (await api("/context","POST",JSON.stringify({width:f.docWidth,height:f.docHeight,strength:amount,plan:true,
      mode:liveJob?"fill":"add_object",live:!!liveJob,sd15,region:true,mask:[left,top,w,h]}))).json() as Promise<Capture["area"]>;
  } : undefined;
  const frame = nativePixels ? await capture(host, read && !isolated, layerOnly, async f => {
    const mode=options.mode==="automatic" ? (f.width>=f.docWidth || f.height>=f.docHeight?"expand":"fill") : options.mode;
    const layer=options.layer;
    const left=layer ? Math.max(0,Math.floor(layer.left)) : 0, top=layer ? Math.max(0,Math.floor(layer.top)) : 0;
    const result = await api("/context", "POST", JSON.stringify({width:f.docWidth,height:f.docHeight,plan:true,mode,editing,
      live:liveJob,sd15,
      context:options.context,layer_bounds:layer?[left,top,Math.min(f.docWidth,Math.ceil(layer.right))-left,Math.min(f.docHeight,Math.ceil(layer.bottom))-top]:undefined,
      inverse_bounds:mode==="replace_background" && amount===1?inverseBounds(f):undefined,
      mask:[f.area.left,f.area.top,f.width,f.height],strength:amount}));
    return await result.json() as MaskPlan;
  }, wholeCanvas,regionContext) : await capturePng(host, read && !isolated, layerOnly, wholeCanvas,regionContext);
  if (frame.id !== origin) throw new Error(tr("源文档已改变", "Source document changed"));
  if (isolated && anim?.source) {
    frame.pixels=await readLayerPng(host,frame,anim.source.id,anim.source.path,frame.area);
    frame.components=0;frame.encoding="png";
  }
  let selection: number[] | undefined;
  if (preprocessor?.mode === "hands") {
    const current = await frameBounds(host);
    if (current.frame.id !== frame.id) throw new Error("Source document changed");
    if (current.selected) selection = [current.frame.area.left, current.frame.area.top, current.frame.width, current.frame.height];
  }
  const original=frame.selectionSize || [frame.width,frame.height];
  const mode=frame.mask ? (options.mode==="automatic" ? (original[0]!>=frame.docWidth || original[1]!>=frame.docHeight?"expand":"fill") : options.mode) : scope ? "add_object" : "automatic";
  const context = frame.context || frame.area;
  if(useLayers && !fromRegions && !canUseRegionLinks && conditioning.needsRegionLinks(frame.id))
    throw Error(tr("请重启项目的新版 Bridge","Restart the updated project Bridge"));
  const attachments = useLayers ? await conditioning.capture(frame, nativePixels, fromRegions, wholeCanvas && !anim ? undefined : prompt,scope) : [];
  const mask = frame.mask ? [frame.area.left-context.left, frame.area.top-context.top, frame.width, frame.height] : undefined;
  const metadata = { width: context.right-context.left, height: context.bottom-context.top,
    components: frame.components, encoding: frame.encoding, mask, mode, editing, animation_quality:anim?.quality, live:liveJob || undefined, live_region:liveRegion, generation_region:scope || undefined, custom:mode==='custom'?options.custom:undefined, selection_size:frame.selectionSize, style: styleId, prompt, upscale, ...queueSettings,
    preprocessor: fromRegions ? undefined : preprocessor?.mode, selection,
    negative, strength: amount, layers: attachments.map(a => a.meta) };
  const body=packPixels(metadata,frame,attachments);
  delete frame.pixels;
  if (frame.selectionSize) delete frame.mask;
  return {body,frame,location:JSON.stringify([frame.id,frame.docWidth,frame.docHeight,frame.area]),
    styleId,mode,prompt,negative,amount,queueSettings,upscale,fromRegions};
}
async function submitJob(preprocessor?:Preprocessor,replace=false) {
  const {body,frame,styleId,mode,prompt,negative,amount,queueSettings,upscale,fromRegions} = await buildPacket(preprocessor,replace);
  if (fromRegions && preprocessor) {
    const output = await (await api("/segmentation/" + (nativePixels ? "pixels" : "png"), "POST", body.buffer)).arrayBuffer();
    const name = "[Control] " + tr("分割", "Segment");
    const layer = nativePixels ? await apply(host, frame, new Uint8Array(output), name) : await applyPng(host, frame, output, name, await chooseExchange(exchange));
    preprocessor.bind(layer); say(tr("已从区域建立分割图层", "Created segmentation layer from regions")); return;
  }
  const {jobs} = await (await api("/jobs", "POST", body.buffer)).json() as {
    jobs: {id:string; width:number; height:number; seed:number|null}[]
  };
  for (const {id,width,height,seed} of jobs) {
    const settings = [preprocessor?.mode || (upscale ? upscale.model + " " + upscale.factor + "×" : mode),
      styleId, prompt, negative, amount * 100 + "%", width + "×" + height, queueSettings.resolution + "×",
      seed === null ? "" : tr("种子","Seed") + " " + seed].filter(Boolean).join(" · ");
    const name = preprocessor ? "[Control] " + preprocessor.mode : upscale ? "Upscale " + upscale.factor + "×" :
      "AI · " + (prompt.slice(0, 72) || "Generation");
    const item = {frame,id,name,title:preprocessor || upscale?name:prompt,timestamp:Date.now(),seed,thumbWidth:width,thumbHeight:height,
      metadata:{prompt,negative_prompt:negative,strength:amount,style:styleId},groupKey:JSON.stringify([mode,frame.area,frame.context,upscale,preprocessor?.mode]),settings,state:"queued",preview:"",upscale:upscale ? {width,height} : undefined,
      bindControl:preprocessor?.bind};
    outstanding.set(id,item);
    watch(item);
  }
  say(tr("已加入队列", "Queued") + " · " + jobs.length);
  if (!preprocessor && jobs.length) style.used(styleId);
}
async function submitAnimation() {
  if (!canAnimate || !documentId) throw new Error(tr("请重启项目的新版 Bridge","Restart the updated project Bridge"));
  const settings=queue.settings(documentId,false,[...outstanding.values()]);
  const preset=presets.find(p=>p.id===style.value),editing=generation.editing(preset);
  const prompt=el<HTMLTextAreaElement>("positive").value;
  const signature=()=>JSON.stringify([documentId,style.value,strength.value,el<HTMLTextAreaElement>("positive").value,
    el<HTMLTextAreaElement>("negative").value,generation.editing(preset),conditioning.liveState(),inAnimation()]);
  const initial=signature();
  await animation.generate(()=>chooseExchange(exchange),Number(strength.value)<100 || editing,Number(strength.value)===100,
    settings.seed ?? Math.floor(Math.random()*2**32),settings.replace,prompt,async request=>{
      if (signature()!==initial) throw new Error("生成期间动画设置已改变");
      const packet=await buildPacket(undefined,false,false,request);
      return {submit:async()=>{
        if (signature()!==initial) throw new Error("生成期间动画设置已改变");
        const {id}=await (await api("/jobs","POST",packet.body.buffer)).json();
        const item:ResultItem={frame:packet.frame,id,name:prompt,settings:"",state:"queued",preview:""};
        observing.add(id);outstanding.set(id,item);style.used(packet.styleId);
        const download=(async()=>{
          try {
            await awaitJob(item);
            const path="/jobs/"+id;
            return await (await api(path+"/png")).arrayBuffer();
          } finally {outstanding.delete(id);observing.delete(id);controls();}
        })();
        const saved=async()=>{
          try { animation.batchPreview(item.frame.id,pngUrl(await (await api("/jobs/"+id+"/preview")).arrayBuffer())); }
          finally { await releaseLive(id); }
        };
        return {download,saved,cancel:()=>releaseLive(id)};
      }};
    });
}
async function buildGraphPacket() {
  const spec=graph.request, def=graph.definition!, id=documentId!;
  const prefs=queue.settings(id,spec.mode!=="live",[...outstanding.values()]);
  if(spec.mode==="live")Object.assign(prefs,{seed:queue.liveSeed(id),batches:1,replace:[]});
  const prompt=el<HTMLTextAreaElement>("positive").value, negative=el<HTMLTextAreaElement>("negative").value;
  const settings={...prefs,style:style.value || "",strength:Number(strength.value)/100,prompt,negative};
  const packet=await captureGraph(host,nativePixels,()=>chooseExchange(exchange),api,spec,def.parameters,!!def.selection,settings,
    spec.source==="document"?def.graph:undefined);
  if(!inGraph() || documentId!==id || JSON.stringify(graph.request)!==JSON.stringify(spec))throw Error("读取期间工作流或文档已改变");
  return {...packet,spec};
}
async function sendGraph(packet:Awaited<ReturnType<typeof buildGraphPacket>>,current?:()=>boolean) {
  const receipt=await (await api("/jobs","POST",packet.body.buffer)).json() as {jobs:{id:string;seed:number|null}[]};
  const observeGraph=async(id:string,seed:number|null)=>{
    const {frame,spec}=packet, path="/jobs/"+id;
    const item:ResultItem={id,frame,name:spec.id,title:spec.id,timestamp:Date.now(),seed,state:"queued",preview:"",settings:[spec.id,JSON.stringify(spec.params),
      tr("种子","Seed")+" "+seed].join(" · ")};
    observing.add(id);outstanding.set(id,item);
    try {
      const output=(await awaitJob(item)).workflow;
      if(!output)throw Error("服务未返回工作流结果");
      if(current && !current()){await releaseLive(id);return;}
      graph.output(frame.id,output.text);
      const result:ResultItem[]=[];
      for(const [index] of output.images.entries()){
        const preview=pngUrl(await (await api(path+"/preview?index="+index)).arrayBuffer());
        const [w,h]=output.images[index]!;
        result.push({...item,preview,name:output.name,title:output.name,thumbWidth:w,thumbHeight:h,graph:{output,index,mode:spec.mode}});
        if(current || output.batch_mode==="layers")break;
      }
      if(current){
        if(!current()){await releaseLive(id);return;}
        const previous=graphResults.get(frame.id);
        if(result[0])graphResults.set(frame.id,result[0]);else graphResults.delete(frame.id);
        if(previous)await releaseLive(previous.id);
        if(!result.length)await releaseLive(id);
      }else{
        history.push(...result);
        if(result[0] && documentId===frame.id){
          pending=result[0];el<HTMLImageElement>("preview").src=pending.preview;el("preview").style.display="block";
        }
        if(!result.length)await releaseLive(id);
        renderHistory();
        await storeResults(result);
      }
    }finally{outstanding.delete(id);observing.delete(id);controls();}
  };
  const pendingJobs=receipt.jobs.map(j=>observeGraph(j.id,j.seed));
  if(current)await Promise.all(pendingJobs);
  else {for(const job of pendingJobs)void job.catch(e=>say(String(e)));say(tr("已加入队列","Queued")+" · "+receipt.jobs.length);}
}
async function applyGraphItem(item:ResultItem) {
  const {output,index,mode}=item.graph!;
  await applyGraph(host,item.frame,output,index,mode,await chooseExchange(exchange),
    (i,w,h)=>resultBytes(item,"graph-png","?index="+i+"&width="+w+"&height="+h,undefined,i));
  say(tr("已写入图层","Applied to layer"));
}
el("graphApplyLive").addEventListener("click",()=>run(async()=>{
  const item=graphResults.get(documentId!);
  if(item)await applyGraphItem(item);
}));
async function primary(replace=false){
  if(inGraph()){
    if(graph.mode==="live"){
      if(graphLive.active)graphLive.stop();
      else {graphLiveDoc=documentId;graphLive.start();}
    }else await sendGraph(await buildGraphPacket());
  }else if(inAnimation())await submitAnimation();
  else await submitJob(undefined,replace);
}
generate.addEventListener("click", event => run(() => primary(event.ctrlKey)));
async function applyHistoryItem(selected?:ResultItem) {
  if (selected?.state !== "done" || selected.frame.id !== documentId) return;
  await storing.get(selected);
  if(selected.graph){await applyGraphItem(selected);selected.used=true;await historyDocuments.update(selected,false);return;}
  const target = selected.upscale;
  if (nativePixels) {
    const rgba = new Uint8Array(await resultBytes(selected,"pixels"));
    if (target) await openUpscaledPixels(host, selected.frame, rgba, target.width, target.height, selected.name);
    else { const id = await apply(host, selected.frame, rgba, selected.name); selected.bindControl?.(id); }
  } else {
    const directory=await chooseExchange(exchange);
    const png = await resultBytes(selected,"png");
    if (target) await openUpscaledPng(host, selected.frame, png, target.width, target.height, selected.name);
    else { const id = await applyPng(host, selected.frame, png, selected.name, directory); selected.bindControl?.(id); }
  }
  selected.used=true;
  await historyDocuments.update(selected,false);
  say(target ? tr("已打开放大文档", "Opened upscaled document") : tr("已写入新图层", "Applied to a new layer"));
}
el("apply").addEventListener("click",()=>run(async()=>{await applyHistoryItem(pending);renderHistory();}));
async function discardHistoryItem(selected?:ResultItem){
  if (!selected || selected.frame.id !== documentId) return;
  await storing.get(selected);
  if (!selected.fromDocument && !history.some(item=>item!==selected && item.frame.id===selected.frame.id && item.id===selected.id)) {
    const r = await fetch("http://127.0.0.1:7823/jobs/" + selected.id, {
      method: "DELETE", headers: { "X-Photoshop-AI": "1" }
    });
    if (!r.ok && r.status !== 404) throw new Error(await r.text());
  }
  await historyDocuments.update(selected,true);
  history = history.filter(item => item !== selected);
  if (pending === selected) clearResult();
  say("");
}
el("discard").addEventListener("click",()=>run(async()=>{await discardHistoryItem(pending);renderHistory();}));
lang.setAttribute("value", "zh");
lang.value = "zh";
lang.addEventListener("change", labels);
el("version").textContent = "Photoshop " + runtime.version + (nativePixels ? " · Imaging" : " · PNG");
labels();
scheduleDocumentRefresh();
document.addEventListener("pointerenter", scheduleDocumentRefresh);
if (host.action.addNotificationListener) {
  Promise.resolve().then(() => host.action.addNotificationListener!(["select", "set", "make", "open", "close", "delete", "historyStateChanged"], scheduleDocumentRefresh))
    .catch(error => console.warn("Photoshop AI Diffusion: document notifications", error));
}
void connectPanel();
