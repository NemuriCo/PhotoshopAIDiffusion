import {createPanelButton, installPanelButtons} from "./panel-button.js";
import {PanelPreferences} from "./preferences.js";
import { Layer, apply, CanvasPreview, inverseBounds, MaskPlan, CanvasPlan, capture, Capture, checkCaptureArea, checkResultArea, frameBounds, imagingAPI,
  writeUpscaledPixels, readHostPixels, type Size, type UpscaleDestination, type UpscaleTarget } from "./host.js";
import { applyPng, capturePng, authorizedExchange, chooseAnimationFolder, chooseExchange, chooseHistoryFolder, writePng, writeUpscaledPng, Folder, PngHost, readLayerPng } from "./png-host.js";
import {GraphWorkspace, GraphMode, inGraph} from "./graph.js";
import {DocumentSettings,GraphDocuments} from "./graph-document.js";
import {HistoryDocuments,HistoryResult as ResultItem,addPngMetadata,archivedBody,encodeImage} from "./history-document.js";
import {HistoryGeometryTracker,historyPlacement,type HistoryGeometry,type HistoryPlacement} from "./history-geometry.js";
import {HistoryView,JobMetadata,type HistoryBatch} from "./history.js";
import {applyGraph, captureGraph, GraphOutput, packPixels} from "./graph-host.js";
import {animationLayers, AnimationWorkspace, FrameRequest, inAnimation} from "./animation.js";
import { bindUpscale, inUpscale, loadUpscalers, updateUpscale, upscaleLabels, upscaleSettings, upscaleStrength,
  upscaleDestination, destinationLabel, upscaleSizeNotice } from "./upscale.js";
import { bindStyleEditor } from "./style-editor.js";
import { PickerStyle, StylePicker } from "./style-picker.js";
import { bindPrompt } from "./prompt.js";
import {closePanelPopup,refreshPanelPopup} from "./popup-menu.js";
import { ConditioningLayers, decodeBindings, Modes } from "./conditioning.js";
import { generationSettings, GenerationModes, ModeStyle } from "./generation.js";
import { QueueOptions } from "./queue.js";
import { frameAnimation, importRecording, RecordedFrame, Recording, timeline } from "./recording.js";
import { bindStrengthSlider, LiveScheduler, type LiveFrame } from "./live.js";
declare function require(name: "photoshop"): PngHost;
type BridgeFolder = {isFolder:boolean; getEntry(name:string):Promise<{isFile:boolean;nativePath:string}>};
declare function require(name: "uxp"): {host: {version: string; uiLocale?: string};
  shell?: {openPath?(path: string, description: string): Promise<string>};
  storage?: {localFileSystem?: {getFolder():Promise<BridgeFolder|null>;
    createPersistentToken(folder:BridgeFolder):Promise<string>; getEntryForPersistentToken(token:string):Promise<BridgeFolder>}};
  entrypoints?: {setup(config: {panels: {diffusion: {show(): void; hide(): Promise<void>; destroy(): Promise<void>}}}): void}};
declare function require(name: "os"): {platform():string};
declare function require(name: "./manifest.json"): {version:string};
declare function require(name: "./zh-cn.json"): {translations: Record<string, string>};
const host = require("photoshop");
const runtime = require("uxp").host;
const translations = require("./zh-cn.json").translations;
const resetPanelButtons = installPanelButtons();
let nativePixels = true;
try { imagingAPI(host); } catch { nativePixels = false; }
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const style = new StylePicker(()=>{generation.setSampling({style:style.value});controls();}), source = el<HTMLSelectElement>("source");
const lang = el<HTMLSelectElement>("lang");
const strength = el<HTMLElement & { value: number }>("strength");
strength.value = 100;
const generate = el<HTMLButtonElement>("generate");
const connect = el<HTMLButtonElement>("connect");
const mainConnect = el<HTMLButtonElement>("mainConnect");
const serverUrl = el<HTMLInputElement>("serverUrl");
const bridgeOrigin = "http://localhost:7823";
const bridgeFolderKey = "bridgeFolderToken";
const bridgeFs = require("uxp").storage?.localFileSystem;
const bridgeShell = require("uxp").shell;
const bridgeCanLaunch = /^win/i.test(require("os").platform()) && !!bridgeShell?.openPath && !!bridgeFs?.getFolder;
let bridgeFolder: BridgeFolder | undefined;
const defaultComfyAddress = "127.0.0.1:8188";
const serverUrlKey = "comfyServerAddress";
let savedServerUrl = "";
try { savedServerUrl = localStorage.getItem(serverUrlKey) || ""; } catch { /* Host storage is optional. */ }
serverUrl.value = savedServerUrl || defaultComfyAddress;
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
let busy = false;
let bridgeStarting = false;
type BridgeAction = "start" | "stop" | "restart";
let bridgeAction: BridgeAction | undefined;
let bridgeManaged = false;
let bridgeHostedByComfy = false;
let bridgeProvidesSettings = false;
type Sampling = {sampler:string; scheduler:string; steps:number; cfg:number; snap?:(number|null)[]};
type Preset = ModeStyle & PickerStyle & Sampling & { checkpoint: string; live_sampling:Sampling & {snap?:(number|null)[]}; edit: boolean; unblur: boolean; controls: Modes };
let presets: Preset[] = [];
let link: "untried" | "bridge" | "catalog" | "offline" | "comfyError" = "untried";
const bridgeCheckInterval = 30_000;
let bridgeCheckTimer: ReturnType<typeof setTimeout> | undefined;
let connectionRevision = 0;
let panelDestroyed = false;
let modelCount = 0, loraCount = 0;
let connectionCheckedAt = "";
let exchange = "";
let animationSnapshotLimit=0;
let defaultPromptLines:number|undefined, defaultLivePromptLines:number|undefined;
let performanceProfile:{maxPixels:number; tiledVae:boolean}|undefined;
const historyDocuments=new HistoryDocuments(host);
const historyGeometry=new HistoryGeometryTracker(host);
const historyFit=new WeakMap<ResultItem,HistoryGeometry>();
let observedHistoryGeometry:HistoryGeometry|undefined;
let writingHistoryResize=false;
const canvasPreview=new CanvasPreview(host);
let storageLimit=20*1024**2;
let pending: ResultItem | undefined;
let history: ResultItem[] = [];
type QueuedResult = ResultItem & {destination?: UpscaleDestination; finished?: "none" | "preview" | "apply"};
const outstanding = new Map<string,QueuedResult>();
const observing = new Set<string>();
let documentId: number | undefined;
let documentWidth = 0, documentHeight = 0;
let selectionMode: "fill" | "expand" | undefined;
let documentError = "";
const say = (s: string) => { el("status").textContent = s; };
const tr = (zh: string, en: string) => lang.value === "en" ? en : translations[en] || zh;
const preferences = new PanelPreferences(api,tr,applyPreferences);
let retainedHistory = 0;
const promptLanguage = (id?:number) => preferences.value<string>("prompt_translation","")==="zh" &&
  id!==undefined && !generation.settingsFor(id)?.originalPrompt ? "zh" : "";
type TranslationPreview = {
  key:string;
  phase:"loading"|"confirm"|"result"|"error";
  message?:string;
  positive?:string;
  negative?:string;
};
let translationPreview:TranslationPreview|undefined;
let animationProgressOwner: symbol | undefined;
function clearAnimationProgress(owner = animationProgressOwner) {
  if (!owner || animationProgressOwner !== owner) return;
  animationProgressOwner = undefined;
  el("progress").setAttribute("value", "0");
  if (el("status").textContent === tr("正在生成", "Generating")) say("");
}
const inLive = () => el<HTMLButtonElement>("workspace").value === "live";
const animation = new AnimationWorkspace(host,api,tr,controls,say,pngUrl);
let canLargeCanvas=false,canGenerateRegion=false,canUseRegionLinks=false, canAnimate=false, canGraph=false, comfyUrl="";
const graphResults=new Map<number,ResultItem>();
let graphLiveDoc:number|undefined;
async function chooseAction<T extends string>(title: string, message: string, choices: ReadonlyArray<readonly [T, string]>) {
  const dialog = document.createElement("dialog") as HTMLDialogElement & {
    uxpShowModal(options: {title: string}): Promise<string>;
  };
  dialog.className = "confirmDialog";
  const content = document.createElement("div");
  content.className = "confirmContent";
  const prompt = document.createElement("p");
  prompt.className = "confirmMessage";
  prompt.textContent = message;
  content.appendChild(prompt);
  const actions = document.createElement("div");
  actions.className = "confirmActions";
  actions.setAttribute("data-split-choice", String(choices.length > 2));
  const buttons = choices.map(([value, label]) => {
    const button = createPanelButton();
    button.textContent = label;
    button.addEventListener("click", () => dialog.close(value));
    actions.appendChild(button);
    return button;
  });
  content.appendChild(actions);
  dialog.appendChild(content);
  document.body.appendChild(dialog);
  try {
    const result = dialog.uxpShowModal({title});
    buttons[buttons.length - 1]?.focus();
    const selected = await result;
    return choices.find(([value]) => value === selected)?.[0];
  } catch (error) {
    if ((error as {code?: string} | undefined)?.code === "cancel") return;
    throw error;
  } finally {
    dialog.remove();
  }
}
async function confirmAction(title: string, message: string) {
  return await chooseAction(title, message, [["yes", tr("是", "Yes")], ["no", tr("否", "No")]]) === "yes";
}
function confirmHistoryDiscard(clearAll = false) {
  return clearAll
    ? confirmAction(tr("清空历史记录", "Clear History"),
        tr("确定要丢弃所有生成的图像吗？", "Are you sure you want to discard all generated images?"))
    : confirmAction(tr("丢弃图像", "Discard Image"),
        tr("确定要丢弃所选图像吗？", "Are you sure you want to discard the selected images?"));
}
const graph=new GraphWorkspace(api,tr,controls,say,()=>{if(!generate.disabled)void run(primary);},confirmAction,new GraphDocuments(host));
const graphLive=new LiveScheduler(()=>inGraph() && graph.mode==="live" && graph.valid && documentId===graphLiveDoc && link==="catalog" ?
  JSON.stringify([documentId,graph.request,host.app.activeDocument.activeHistoryState?.id,inputRevision,
    style.value,el<HTMLTextAreaElement>("positive").value,el<HTMLTextAreaElement>("negative").value]):undefined,
  buildGraphPacket,async(packet,frame)=>{if(frame.current())await sendGraph(packet,frame);},controls,say);
const liveStrengths = new Map<number,number>();
const liveResults = new Map<number,{id:string; frame:Capture; preview:string}>();
let liveDocument:number|undefined;
let recording:Recording|undefined;
const pendingRecordings = new Map<number,Recording>();
const importing = new Set<number>();
let startingRecord = false, canRecord = false;
const live = new LiveScheduler(liveSignature,()=>{
  if (!liveResults.has(liveDocument!)) showLiveProgress(tr("正在读取画布", "Reading canvas"));
  return buildPacket(undefined,false,true);
},generateLive,()=>{
  if (!live.active && recording) stopRecording();
  if (!live.active) showLiveProgress();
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
}, say, inLive, new DocumentSettings(host,"photoshopAIDiffusionBindings","保存区域与控制层设置",decodeBindings),(present,linked)=>generation.setRegions(present,linked),closeSettings,
  (docId,layerId)=>canvasPreview.owns(docId,layerId));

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
  }
  el("generateRow").style.display = visible ? "none" : "flex";
  source.style.display = visible ? "none" : "block";
  el("history").style.display = visible ? "none" : "flex";
  el("progress").style.display = visible ? "none" : "block";
  if (!visible) return;
  for (const name of ["strengthRow","customInpaint"])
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
}

function liveSignature() {
  if (!inLive() || !liveDocument || documentId!==liveDocument || !host.app.documents.length) return undefined;
  const doc=host.app.activeDocument;
  if (doc.id!==liveDocument || !presets.some(s=>s.id===style.value)) return undefined;
  return JSON.stringify([doc.id,doc.width,doc.height,doc.activeHistoryState?.id,
    doc.activeLayers[0]?.id,inputRevision,style.value,liveStrengths.get(doc.id) ?? 30,queue.liveSeed(doc.id),
    generation.editing(presets.find(p=>p.id===style.value)),el<HTMLTextAreaElement>("positive").value,
    el<HTMLTextAreaElement>("negative").value,conditioning.liveState()]);
}

function showLiveProgress(message="", progress?:number) {
  el("liveStatus").style.display=message ? "flex" : "none";
  el("liveProgress").textContent=message;
  el("liveProgressBar").style.display=progress===undefined ? "none" : "block";
  el("liveProgressBar").setAttribute("aria-valuenow",String(progress ?? 0));
  el("liveProgressFill").style.width=(progress ?? 0)+"%";
}

type JobState = {state:string;progress:number;error?:string;workflow?:GraphOutput;metadata?:JobMetadata;timestamp?:number};

async function waitLiveJob(id:string, frame:LiveFrame, update:(status:JobState)=>void) {
  const path="/jobs/"+id;
  const poll=async()=>{
    while (frame.current()) {
      const status:JobState=await (await api(path)).json();
      if (["done","error","cancelled"].includes(status.state)) return status;
      if (frame.current()) update(status);
      await delay(250);
    }
  };
  let terminal:JobState|void=undefined;
  try {
    terminal=await Promise.race([poll(),frame.stopped]);
    if (terminal && terminal.state!=="done") throw new Error(terminal.error || tr("任务已取消","Job cancelled"));
    return terminal;
  } finally {
    if (!terminal) {
      try {
        const reply=await (await api(path+"/cancel","POST")).json();
        if (!reply.cancelled) {
          const state:JobState=await (await api(path)).json();
          if (!["done","error","cancelled"].includes(state.state)) throw new Error(tr("ComfyUI 未确认取消当前帧","ComfyUI did not confirm cancellation of this frame"));
        }
      } catch (error) {
        say(tr("停止实时任务失败","Failed to stop live job")+" · "+String(error));
        throw error;
      }
    }
    if (terminal?.state!=="done") await releaseLive(id);
  }
}

async function generateLive(packet:Awaited<ReturnType<typeof buildPacket>>,frame:LiveFrame) {
  const valid=()=>frame.current() && host.app.documents.length>0 && host.app.activeDocument.id===packet.frame.id && inLive();
  if (!valid()) return;
  showLiveProgress(tr("正在提交实时预览", "Submitting live preview"));
  const reply=await (await api("/jobs","POST",packet.body.buffer)).json();
  const path="/jobs/"+reply.id;
  let retained=false;
  const terminal=await waitLiveJob(reply.id,frame,state=>{
    if (!valid()) return;
    const progress=Math.round(state.progress*100);
    if (state.state==="running") showLiveProgress(tr("正在生成", "Generating")+" · "+progress+"%",progress);
    else showLiveProgress(tr("正在排队", "Queued"));
  });
  if (!terminal) return;
  try {
    if (!valid()) return;
    style.used(packet.styleId);
    showLiveProgress(tr("正在载入预览", "Loading preview"),100);
    const preview=pngUrl(await (await api(path+"/live-preview")).arrayBuffer());
    if (!valid()) return;
    const previous=liveResults.get(packet.frame.id);
    liveResults.set(packet.frame.id,{id:reply.id,frame:packet.frame,preview});
    retained=true; showLiveProgress(); controls();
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
    if (!retained) await releaseLive(reply.id);
  }
}
async function releaseLive(id:string) {
  const response=await fetch(bridgeOrigin+"/jobs/"+id,{method:"DELETE",headers:{"X-Photoshop-AI":"1"}});
  if (!response.ok && response.status!==404) throw new Error(await response.text());
}
async function applyLive(newLayer:boolean) {
  const result=liveResults.get(documentId!);
  if (!result) return;
  const target = resultLayout(result.frame, true, newLayer);
  if (!newLayer && !preferences.ready && !target.layerId) throw new Error(tr("请选择图层","Select a layer"));
  if (target.skip) return;
  const name=tr("实时","Live")+" · AI";
  if (nativePixels) {
    const bytes=await (await api("/jobs/"+result.id+"/pixels")).arrayBuffer();
    await apply(host,result.frame,new Uint8Array(bytes),name,target.layerId,undefined,undefined,target.layout);
  } else {
    if (target.layerId) throw new Error(tr("修改图层需要 Photoshop Imaging 接口","Replacing a layer requires Photoshop Imaging"));
    const bytes=await (await api("/jobs/"+result.id+"/png")).arrayBuffer();
    await applyPng(host,result.frame,bytes,name,await chooseExchange(exchange),target.layout);
  }
  if (preferences.value<boolean>("new_seed_after_apply",false)) {
    queue.liveSeed(result.frame.id,Math.floor(Math.random()*2**32));
    inputRevision++;
    controls();
  }
}

function resultLayout(frame:Capture, live = false, forceLayer = false, regionId?:number) {
  const target = host.app.activeDocument?.activeLayers[0];
  const choice = preferences.value<string>(live ? "apply_behavior_live" : "apply_behavior",live ? "replace" : "layer_active");
  const region = regionId || (live ? conditioning.liveRegion()?.id : undefined);
  const regionPolicy = region && preferences.ready
    ? preferences.value<string>(live ? "apply_region_behavior_live" : "apply_region_behavior","layer_group") : "";
  const replacing = !forceLayer && (regionPolicy ? regionPolicy==="replace" : choice==="replace");
  if (replacing && (!target || (target.kind && target.kind!=="pixel") ||
      (region && target.id!==region && conditioning.liveRegion()?.id!==region)))
    throw new Error(tr("请选择要修改的像素图层","Select the pixel layer to modify"));
  return {
    layerId: replacing ? target?.id : undefined, skip: regionPolicy==="none" && frame.id===documentId,
    layout: {top:choice==="layer",group:regionPolicy==="layer_group" || regionPolicy==="no_hide" || regionPolicy==="transparency_mask",
      mask:regionPolicy==="transparency_mask",hideLayer:regionPolicy==="layer_group" ? region : undefined},
  };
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
    liveDocument=doc.id; say(""); live.start();
  } catch (error) { say(String(error)); }
  finally { startingRecord=false; controls(); }
});
el("livePlay").addEventListener("click",()=>{
  if (live.active) { live.stop(); return; }
  if (!documentId || generate.disabled || !inLive()) return;
  liveDocument=documentId; say(""); live.start();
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
function setStrength(value:number,persist=true){
  strength.value=value;
  generation.setSampling({strength:value},persist);
}
const drawStrength=bindStrengthSlider("strength","strengthHandle","strengthFill",()=>Number(strength.value),value=>{
  const next=snapStrength(value,false)||value;
  if(next===strength.value)return;
  setStrength(next,false);
  controls();
},()=>generation.save());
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
function placementFor(item:ResultItem) {
  const doc=host.app.activeDocument;
  if (item.upscale || item.graph || item.bindControl || doc?.id!==item.frame.id) return;
  const geometry=historyGeometry.current(doc);
  const aligned=historyFit.get(item)===geometry;
  return {...historyPlacement(item.frame,geometry,aligned),geometry,aligned};
}

function resultControls() {
  const item=pending?.frame.id===documentId?pending:undefined;
  const upscale = item?.upscale;
  const placement=item && placementFor(item);
  const adjustable=!!placement?.adjustable;
  el("result").setAttribute("data-has-selection", String(!!item));
  el("result").setAttribute("data-upscale", String(!!upscale));
  el("result").setAttribute("data-align-history", String(adjustable));
  const applyButton = el<HTMLButtonElement>("apply");
  const newDocument = el<HTMLButtonElement>("applyNewDocument");
  const align = el<HTMLButtonElement>("alignHistory");
  align.style.display = adjustable ? "flex" : "none";
  align.disabled = busy || !adjustable;
  align.setAttribute("aria-pressed",String(!!placement?.aligned));
  align.textContent = placement?.aligned ? tr("按原坐标放置","Use Original Position")
    : tr("按画布比例对齐","Fit to Canvas Proportions");
  applyButton.disabled = busy || item?.state !== "done";
  newDocument.disabled = busy || !upscale || item?.state !== "done";
  el<HTMLButtonElement>("discard").disabled=busy || !item;
  applyButton.textContent = upscale ? destinationLabel(tr, "current") : tr("应用", "Apply");
  applyButton.title = upscale ? upscaleSizeNotice(tr, {width:documentWidth, height:documentHeight}, upscale) : "";
  newDocument.textContent = destinationLabel(tr, "new");
  el("discard").textContent=tr("丢弃图像","Discard Image");
}
const showsHistoryOnCanvas=()=>!inLive() && !inAnimation() && (!inGraph() || graph.mode!=="live");
let historyOnCanvas=true;
function updateNegativePromptHint() {
  el("negativePromptHint").style.display = el<HTMLTextAreaElement>("negative").value ? "none" : "block";
}

function controls() {
  const workspace=el<HTMLButtonElement>("workspace").value || "generation";
  const previousWorkspace=document.body.getAttribute("data-workspace");
  const layout=el("panelLayout"), graphPreview=layout.getAttribute("data-graph-preview");
  const wasGraphLive=graphPreview==="true" || graphPreview==="false";
  const viewChanged=workspace!==previousWorkspace || (workspace==="custom" && graph.mode==="live")!==wasGraphLive;
  if (viewChanged) closePanelPopup();
  if(viewChanged && previousWorkspace!=="live" && previousWorkspace!=="animation" && !wasGraphLive) historyView.rememberScroll();
  document.body.setAttribute("data-workspace",workspace);
  const preset = presets.find(s => s.id === style.value);
  const upscale = inUpscale();
  const canUpscale = updateUpscale(preset, tr, documentWidth, documentHeight);
  queue.refresh(documentId,lang.value,!upscale && !inAnimation(),[...outstanding.values()],
    preferences.value<number>("resolution_multiplier",1));
  generate.disabled = busy || link !== "catalog" || (upscale ? !canUpscale : !preset) || !documentId || !!documentError;
  connect.disabled = mainConnect.disabled = busy;
  serverUrl.disabled = busy || bridgeHostedByComfy;
  updateBridgeControls();
  resultControls();
  generation.refresh(documentId,preset,presets,selectionMode,Number(strength.value)<100,upscale,conditioning.contextLayers(),lang.value);
  updateNegativePromptHint();
  conditioning.setDocument(documentId,!upscale && generation.editing(preset));
  renderPromptTranslation();
  const effective = !upscale && generation.editing(preset) ? presets.find(p=>p.id===preset?.edit_style) || preset : preset;
  conditioning.setModes(effective?.controls,lang.value,!!effective?.edit);
  if (upscale) el("generateLabel").textContent=tr("放大","Upscale");
  else if (preferences.value<boolean>("show_steps",false) && effective && !inGraph() && !inAnimation()) {
    const current = Number(strength.value) / 100;
    const steps = Math.max(1,Math.round(effective.steps * current));
    el("generateLabel").textContent += " · " + steps + tr(" 步"," steps");
  }
  source.disabled = busy;
  drawStrength(Number(strength.value));
  if (document.activeElement!==el("strengthNumber")) el<HTMLInputElement>("strengthNumber").value = String(strength.value);
  el("strengthNumber").setAttribute("aria-valuenow",String(strength.value));
  animation.refresh(documentId,animationRevision,readTargetPreview);
  const sampling=inLive() || (inAnimation() && animation.fast) ? effective?.live_sampling : effective;
  el("sampling").textContent = sampling ? [sampling.sampler, sampling.scheduler, sampling.steps + tr(" 步", " steps"), "CFG " + sampling.cfg].join(" · ") : "";
  const connectionLabel = bridgeStarting ? tr("正在启动本地中转服务…", "Starting the local bridge…")
    : link === "catalog" ? tr("已连接", "Connected")
    : link === "comfyError" || (link === "offline" && el("connectionError").textContent) ? tr("错误", "Error")
    : busy ? tr("正在连接", "Connecting") : tr("已断开连接", "Disconnected");
  el("performanceProfile").textContent = performanceProfile ?
    tr("最大像素数","Maximum Pixels") + " " + performanceProfile.maxPixels + " MP · " +
    tr("分块 VAE", "Tiled VAE") + " " + (performanceProfile.tiledVae ? tr("开启","Enabled") : tr("关闭","Disabled")) : "";
  const mb = (bytes:number) => (bytes / 1024**2).toFixed(1) + " MB";
  el("historyUsage").textContent = preferences.ready
    ? tr("会话历史","Session History") + " · " + mb(retainedHistory) + "  /  PSD · " + mb(historyDocuments.usage(documentId)) : "";
  connect.textContent = mainConnect.textContent = bridgeStarting ? tr("正在启动…", "Starting…") : tr("连接", "Connect");
  el("connectionNotice").style.display = link === "catalog" ? "none" : "flex";
  el("connectionNoticeText").textContent = tr("暂未连接", "Not connected yet");
  el("connection").textContent = connectionLabel +
    (link === "catalog" ? " · " + comfyUrl + (connectionCheckedAt ? " · " + connectionCheckedAt : "") +
     "\n" + modelCount + tr(" 个模型", " models") + " · " + loraCount + " LoRA · " + presets.length + tr(" 个风格", " styles") : "");
  el("documentState").textContent = documentError || (!documentId ? tr("请打开 Photoshop 文档", "Open a Photoshop document") :
    link === "catalog" && style.value && !preset ? tr("所选风格的模型不可用", "Style checkpoint is unavailable") : "");
  showLive(preset);
  if (inAnimation()) {
    if (link==="catalog" && !canAnimate) {
      generate.disabled=true; el("documentState").textContent=tr("请重启项目的新版 Bridge","Restart the updated project Bridge");
    }
  } else generate.title="";
  graph.update(documentId,link==="catalog" && canGraph,comfyUrl,presets,
    inGraph() && documentId && host.app.documents.length ? animationLayers(host.app.activeDocument.layers)
      .filter(e=>!canvasPreview.owns(documentId!,e.layer.id)).map(e=>({id:e.layer.id,name:e.layer.name})):[],
    lang.value,graphLive.active,graphResults.has(documentId!));
  if(graphLive.active && (!inGraph() || graph.mode!=="live" || documentId!==graphLiveDoc || !graph.valid))graphLive.stop();
  const historyVisible=showsHistoryOnCanvas();
  if (historyVisible!==historyOnCanvas) {
    historyOnCanvas=historyVisible;
    if (!historyVisible) void hideCanvasPreview();
    else if (pending) showCanvasPreview(pending);
  }
  if(inGraph()){
    generate.disabled=busy || !documentId || !!documentError || !graph.valid;
    if(!canGraph && link==="catalog")el("documentState").textContent=tr("请重启项目的新版 Bridge","Restart the updated project Bridge");
    if(graph.mode==="live"){
      const latest=graphResults.get(documentId!);
      el("panelLayout").setAttribute("data-graph-preview",String(!!latest));
      el("history").style.display="none";
      const preview=el<HTMLImageElement>("graphPreview");
      preview.style.display=latest?"block":"none";
      if(latest && preview.getAttribute("src")!==latest.preview)preview.setAttribute("src",latest.preview);
      refreshPanelPopup();
      return;
    }
  }
  if(wasGraphLive) {
    layout.removeAttribute("data-graph-preview");
    el("graphPreview").style.display="none";
    el("graphPreview").removeAttribute("src");
  }
  if(viewChanged && historyVisible) historyView.restoreScroll();
  refreshPanelPopup();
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
    if (!authorizedExchange(exchange)) return null;
    const bytes=await readLayerPng(host,frame,layerId,path,frame.area);
    return bytes.buffer as ArrayBuffer;
  }
  const {pixels,components}=await readHostPixels(host,frame,frame.area,layerId);
  return (await api("/animation/preview?w="+frame.width+"&h="+frame.height+"&c="+components,"POST",
    pixels.buffer.slice(pixels.byteOffset,pixels.byteOffset+pixels.byteLength) as ArrayBuffer)).arrayBuffer();
}
function labels() {
  for (const [id,zh,en] of [
    ["detectModels","检测模型","Detect Models"], ["refreshModels","刷新模型","Refresh Models"],
    ["copyModelReport","复制检测结果","Copy Model Report"], ["copySystemInfo","复制系统信息","Copy System Information"],
    ["copyLicenseLinks","复制许可和源码地址","Copy License and Source Links"],
    ["promptLanguage","自动翻译","Auto Translate"], ["promptOriginal","使用原文","Use Original"],
    ["continueTranslation","继续试译","Continue"], ["copyTranslation","复制译文","Copy Translation"],
    ["openConnectionLogs","查看日志文件","View log files"], ["openPluginLogs","查看日志文件","View log files"],
    ["openStylesFolder","打开风格文件夹","Open styles folder"], ["openTagsFolder","打开标签文件夹","Open tag folder"],
    ["openPreferencesFolder","打开设置文件夹","Open settings folder"],
  ]) el(id!).textContent = tr(zh!,en!);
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
  el("connectionTabText").textContent = tr("连接", "Connection");
  el("serverConfiguration").textContent = tr("服务器配置", "Server Configuration");
  el("serverMode").textContent = tr("自建服务", "Custom Server");
  el("serverUrlLabel").textContent = tr("服务器网址", "Server URL");
  el("serverUrlHint").textContent = tr("用于连接到正在运行的 ComfyUI 服务器的网址。默认是 127.0.0.1:8188（本地）",
    "URL used to connect to a running ComfyUI server. Default is 127.0.0.1:8188 (local).");
  el("bridgeHeading").textContent = tr("本地中转服务（Bridge）", "Local Bridge");
  el("bridgeStart").textContent = tr("启动", "Start Bridge");
  el("bridgeStop").textContent = tr("停止", "Stop Bridge");
  el("bridgeRestart").textContent = tr("重启", "Restart Bridge");
  el("bridgeChooseFolder").textContent = tr("选择 Bridge 文件夹", "Choose Bridge Folder");
  el("settingsToggle").title = tr("设置","Settings");
  el("settingsToggle").setAttribute("aria-label",el("settingsToggle").title);
  el("queueToggle").setAttribute("aria-label",tr("任务队列","Job Queue"));
  el("addControl").setAttribute("aria-label",tr("添加控制层","Add Control Layer"));
  el("addRegion").setAttribute("aria-label",tr("添加区域","Add Region"));
  for (const [id,zh,en] of [
    ["editStylesText","风格","Styles"], ["diffusionTabText","扩散","Diffusion"], ["interfaceTabText","界面","Interface"],
    ["performanceTabText","性能","Performance"], ["pluginTabText","插件","Plugin"], ["styleHeading","风格预设","Style Presets"],
    ["diffusionHeading","扩散设置","Diffusion Settings"], ["interfaceHeading","界面设置","Interface Settings"],
    ["performanceHeading","性能设置","Performance Settings"], ["pluginHeading","插件","Plugin"],
    ["sourceLabel","图像来源","Image Source"], ["languageLabel","界面语言","Language"],
    ["samplingLabel","当前风格的采样参数","Current Style Sampling"],
    ["settingsRestoreText","恢复默认设置","Restore Defaults"], ["settingsOkText","确定","Ok"],
  ]) el(id!).textContent = tr(zh!,en!);
  for (const id of ["connectionTab","editStyles","diffusionTab","interfaceTab","performanceTab","pluginTab","settingsRestore","settingsOk"])
    el(id).setAttribute("aria-label",el(id+"Text").textContent || "");
  el("version").textContent = tr("插件版本","Plugin version") + " " + require("./manifest.json").version;
  el("licenseNotice").textContent = tr(
    "基于 Acly 和贡献者的 Krita AI Diffusion v1.53.0。依 GNU GPL v3 发布，按现状提供，不附带担保。",
    "Based on Krita AI Diffusion v1.53.0 by Acly and contributors. Released under GNU GPL v3, without warranty.");
  el("negativeLabel").textContent = tr("负面提示词","Negative Prompt");
  el<HTMLTextAreaElement>("positive").placeholder = tr("描述你想看到的内容，也可留空。", "Describe the content you want to see, or leave empty.");
  const negativeHint = tr("描述你想避免的内容。", "Describe content you want to avoid.");
  el("negativePromptHint").textContent = negativeHint;
  el("negative").setAttribute("aria-label", negativeHint);
  el("strengthLabel").textContent = tr("强度", "Strength")+": ";
  if (!presets.length) {
    style.unavailable(link === "catalog" ? tr("没有匹配的风格", "No matching styles") : tr("连接后读取风格", "Connect to load styles"));
  }
  controls();
}
class BridgeResponseError extends Error {}

async function api(path: string, method = "GET", body?: ArrayBuffer | string) {
  const headers:Record<string,string> = {"X-Photoshop-AI":"1"};
  const init:RequestInit = {method,headers};
  if (body !== undefined) {
    headers["Content-Type"] = typeof body === "string" ? "application/json" : "application/octet-stream";
    init.body = body;
  }
  const r = await fetch(bridgeOrigin + path, init);
  if (!r.ok) {
    const text = await r.text();
    let msg = text;
    try { msg = JSON.parse(text).error || text; } catch { /* HTTP text response */ }
    throw new BridgeResponseError("HTTP " + r.status + (msg ? " · " + msg : ""));
  }
  return r;
}
async function run(fn: () => Promise<void>) {
  if (busy) return;
  busy = true; controls();
  try { await fn(); } catch (e) { say(e instanceof Error ? e.message : String(e)); }
  finally { busy = false; controls(); }
}
function hideCanvasPreview() {
  return canvasPreview.clear().catch(error=>say(String(error)));
}
async function placedHistoryBytes(item:ResultItem, format:"pixels"|"png", placement?:HistoryPlacement) {
  if (placement) checkResultArea(placement.frame,{allowOutsideCanvas:true});
  const query=placement?.query ?? "";
  try {
    return await resultBytes(item,query ? "placed-"+format : format,query);
  } catch (error) {
    if (query && error instanceof BridgeResponseError && error.message.startsWith("HTTP 404") &&
        !error.message.includes("Generation expired or unknown"))
      throw new Error(tr("请重启 Bridge，以载入新版历史图像对齐功能。", "Restart Bridge to load history image alignment."));
    throw error;
  }
}

function showCanvasPreview(item: ResultItem) {
  if (!nativePixels || item.upscale || item.graph || item.bindControl ||
      item.frame.id!==documentId || !showsHistoryOnCanvas()) {
    void hideCanvasPreview();
    return;
  }
  if (item.fromDocument && link==="offline") {
    say(tr("请先点「连接」，再预览文档中的生成历史。", "Connect to preview the document's generation history."));
    return;
  }
  const name=tr("[预览]", "[Preview]")+" "+(item.title || item.name).slice(0,77);
  const placement=placementFor(item);
  const sameGeometry=()=>!placement || historyGeometry.current(host.app.activeDocument)===placement.geometry;
  void canvasPreview.show(placement?.frame ?? item.frame,name,
    async()=>new Uint8Array(await placedHistoryBytes(item,"pixels",placement)),sameGeometry)
    .catch(error=>say(error instanceof Error ? error.message : String(error)));
}
el("alignHistory").addEventListener("click",()=>{
  const item=pending;
  const placement=item && placementFor(item);
  if (!item || !placement?.adjustable || busy) return;
  if (placement.aligned) historyFit.delete(item);
  else historyFit.set(item,placement.geometry);
  say("");
  showCanvasPreview(item);
  resultControls();
});
function clearResult() {
  pending=undefined;
  void hideCanvasPreview();
}
const historyView=new HistoryView<ResultItem>(el("history"),el("historyMenu"),s=>tr(s,s),item=>{
  pending=item;
  if (item) showCanvasPreview(item);
  else void hideCanvasPreview();
  resultControls();
},items=>void run(async()=>{
  try {
    for(const item of items) {
      if (item.frame.id !== host.app.activeDocument?.id) break;
      if (item.upscale) {
        const doc = host.app.activeDocument;
        const before = {width:doc.width, height:doc.height};
        const destination = await chooseAction(tr("应用放大结果", "Apply Upscaled Result"),
          tr("请选择放大结果的去向。\n", "Choose where to apply the upscaled result.\n") +
            upscaleSizeNotice(tr, before, item.upscale), [
            ["current", destinationLabel(tr, "current")], ["new", destinationLabel(tr, "new")],
            ["cancel", tr("取消", "Cancel")]
          ]);
        if (!destination || destination === "cancel") break;
        await applyHistoryItem(item, destination, before);
      } else await applyHistoryItem(item);
    }
  } finally { renderHistory(); }
}),
(op,items,confirm)=>void run(async()=>{
  const item=items[0];if(!item || item.frame.id!==documentId)return;
  const data=item.metadata || {};
  if(op==="clear" || op==="discard"){
    if(confirm && !await confirmHistoryDiscard(op==="clear"))return;
    const targets=op==="clear"?history.filter(i=>i.frame.id===item.frame.id):items;
    try{for(const selected of targets)await discardHistoryItem(selected);}finally{renderHistory();}
  }else if(op==="prompt" || op==="evaluated"){
    const positive=String((op==="evaluated"?data.prompt_eval:undefined) ?? data.prompt ?? "");
    if(!conditioning.restoreRegionPrompt(positive)){
      el<HTMLTextAreaElement>("positive").value=positive;
      el<HTMLTextAreaElement>("negative").value=String((op==="evaluated"?data.negative_prompt_eval:undefined) ?? data.negative_prompt ?? "");
      updateNegativePromptHint();
      generation.save();
    }
    if(inGraph())graph.restoreParameters({...data,...(data.workflow_prompts_original as Record<string,string>|undefined)});
    await writeClipboard(positive);
  }else if(op==="translated"){
    const graphPrompts=data.workflow_prompts_translated as Record<string,string>|undefined;
    const regions=data.region_prompts_translated as Record<string,string>|undefined;
    const prompts=[data.prompt_translated && (data.prompt_final ?? data.prompt_translated),
      data.negative_prompt_translated && (data.negative_prompt_final ?? data.negative_prompt_translated),
      ...Object.entries(regions || {}).map(([layer,value])=>tr("区域","Region")+" "+layer+" · "+value),
      ...Object.entries(graphPrompts || {}).map(([label,value])=>label+" · "+value)];
    await writeClipboard(prompts.filter(Boolean).join("\n\n"));
  }
  else if(op==="strength"){setStrength(Math.round(Number(data.strength ?? 1)*100));controls();}
  else if(op==="style"){style.select(String(data.style));generation.setSampling({style:style.value});controls();}
  else if(op==="seed" && item.seed!=null){
    queue.useFixedSeed(item.frame.id,item.seed);controls();
  }else if(op==="info"){
    const s=presets.find(p=>p.id===data.style);
    await writeClipboard(JSON.stringify(s?{...data,style:s.name+" ("+s.id+")"}:data,null,2));
  }else if(op==="save")await saveHistoryImages(items);
}),(op,item)=>op==="save"?!!sourcePath():op==="style"?presets.some(s=>s.id===item.metadata?.style):op==="seed"?item.seed!=null:
  op==="translated"?!!(item.metadata?.prompt_translated || item.metadata?.negative_prompt_translated ||
    item.metadata?.workflow_prompts_translated || item.metadata?.region_prompts_translated):true,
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
  let frame:Capture|undefined;
  if(items.some(item=>!item.upscale)){
    if(!nativePixels)await chooseExchange(exchange);
    frame=await canvasPreview.withoutPreview(()=>nativePixels
      ? capture(host,true,false,undefined,true)
      : capturePng(host,true,false,true));
    if(frame.id!==id || !frame.pixels)throw Error("无法读取当前画布");
  }
  const names=new Set((await directory.getEntries()).map(e=>e.name.toLowerCase()));
  const pad=(n:number)=>String(n).padStart(2,"0");
  const format=preferences.value<string>("save_image_format","png");
  const extension=format.startsWith("webp") ? ".webp" : format==="jpeg" ? ".jpg" : ".png";
  const metadata=extension===".png" && preferences.value<boolean>("save_image_metadata",false);
  for(const item of items){
    if(item.frame.id!==id)throw Error("源文档已切换");
    const index=item.graph?.index || 0;
    const d=new Date(item.timestamp ?? Date.now());
    const stamp=d.getFullYear()+pad(d.getMonth()+1)+pad(d.getDate())+"-"+pad(d.getHours())+pad(d.getMinutes())+pad(d.getSeconds());
    const prompt=(item.title || "no prompt").slice(0,40).replace(/[^\p{L}\p{N} _-]/gu,"");
    const base=path.slice(slash+1).replace(/\.[^.]+$/,"")+"-generated-"+stamp+"-"+index+"-"+prompt;
    let name=base+extension;for(let n=1;names.has(name.toLowerCase());n++)name=base+"-"+n+extension;
    const options="?format="+encodeURIComponent(format);
    const bytes=item.upscale ? await resultBytes(item,"export",options) :
      await resultBytes(item,"history-image",options+"&w="+frame!.width+"&h="+frame!.height+"&c="+frame!.components+
        "&x="+item.frame.area.left+"&y="+item.frame.area.top+(item.graph?"&index="+index:""),frame!.pixels!.buffer);
    await writePng(directory,name,metadata ? addPngMetadata(bytes,{...item.metadata,seed:item.seed}) : bytes);
    names.add(name.toLowerCase());
  }
}
function renderHistory() {
  const entries=history.filter(item=>item.frame.id===documentId);
  el("panelLayout").setAttribute("data-has-history",String(!!entries.length));
  historyView.show(entries,pending?.frame.id===documentId?pending:undefined);
}
let documentRevision = 0;
let inputRevision = 0;
let animationRevision="";
let refreshTimer: ReturnType<typeof setTimeout>;
function scheduleDocumentRefresh() {
  const revision = ++documentRevision;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    if (writingHistoryResize) return;
    let id: number | undefined;
    let width = 0, height = 0;
    let selection: typeof selectionMode;
    let error = "";
    let timeKey="";
    try {
      if (host.app.documents.length) {
        const {frame, selected, doc} = await frameBounds(host);
        id = frame.id;
        await Promise.all([generation.load(id),conditioning.load(id)]);
        if (id!==documentId) {
          try {
            const settings=await historyDocuments.geometry(id);
            if (revision!==documentRevision || host.app.activeDocument?.id!==id) return;
            historyGeometry.restore(doc,settings);
          } catch (e) { say(String(e)); }
        }
        width = frame.docWidth; height = frame.docHeight;
        if (inAnimation()) {
          const position = await frameAnimation(host) ?? await timeline(host);
          timeKey=[id,position.current,host.app.activeDocument.activeHistoryState?.id,width,height].join(":");
        }
        if (selected) selection = frame.width >= frame.docWidth || frame.height >= frame.docHeight ? "expand" : "fill";
      }
    } catch (e) { error = String(e); }
    if (revision !== documentRevision) return;
    const changedDocument=documentId!==id;
    if (changedDocument) clearAnimationProgress();
    if (changedDocument && pending && pending.frame.id!==id) clearResult();
    const geometry=id!==undefined && host.app.activeDocument?.id===id
      ? historyGeometry.current(host.app.activeDocument) : undefined;
    const changedGeometry=geometry!==observedHistoryGeometry;
    observedHistoryGeometry=geometry;
    documentId = id; selectionMode = selection; documentError = error;
    animationRevision=timeKey;
    documentWidth = width; documentHeight = height;
    const saved=generation.settingsFor(id);
    style.setDocument(id,saved?.style);
    if(changedDocument) {
      strength.value=saved?.strength ?? 100;
      source.value=saved?.imageSource ?? "canvas";
    }
    conditioning.setDocument(id);
    controls();
    if (!changedDocument && changedGeometry && pending && !busy) showCanvasPreview(pending);
    if(changedDocument){
      historyView.resetScroll();
      const open=new Set(Array.from(host.app.documents,d=>d.id));
      generation.releaseClosed(open);
      conditioning.releaseClosed(open);
      historyDocuments.releaseClosed(open);
      historyGeometry.releaseClosed(open);
      history=history.filter(item=>open.has(item.frame.id));
      renderHistory();
      if(id!==undefined){
        try{
          if (nativePixels) await canvasPreview.recover(id);
          const restored=await historyDocuments.read(id);
          if(documentId!==id)return;
          for(const row of restored)if(!history.some(item=>item.frame.id===id && item.id===row.id && item.graph?.index===row.graph?.index))history.push(row);
          renderHistory();
        }catch(e){say(String(e));}
      }
    }
  }, 120);
}
function watch(item: QueuedResult) {
  if (observing.has(item.id)) return;
  observing.add(item.id);
  void observe(item).catch(error => say(String(error))).finally(() => { observing.delete(item.id); controls(); });
}
async function awaitJob(item:ResultItem, animationOwner?:symbol) {
  const path = "/jobs/" + item.id;
  for (;;) {
    const status: { state: string; progress: number; error: string } = await (await api(path)).json();
    item.state = status.state;
    if (status.state === "error" || status.state === "cancelled") {
      outstanding.delete(item.id);
      throw new Error(status.error || tr("任务已取消","Job cancelled"));
    }
    const visible = item.frame.id === documentId && (!animationOwner || inAnimation());
    if (visible && status.state !== "queued") {
      animationProgressOwner = animationOwner;
      el("progress").setAttribute("value", String(Math.round(status.progress * 100)));
    }
    if (status.state === "done") {
      const result=status as typeof status & {workflow?:GraphOutput;metadata?:JobMetadata;timestamp?:number};
      if(result.metadata){
        item.metadata=result.metadata;
        if(!item.upscale && !item.bindControl && typeof result.metadata.prompt_eval==="string")item.title=result.metadata.prompt_eval;
      }
      if(result.timestamp)item.timestamp=result.timestamp;
      return result;
    }
    if (visible && status.state === "running") say(tr("正在生成", "Generating"));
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
async function encodeArchive(buffer:ArrayBuffer){
  // Each piece ends on a base64 triplet. Yield between large chunks so a preview click can run.
  const chunk=192*1024, parts:string[]=[];
  for(let offset=0;offset<buffer.byteLength;offset+=chunk){
    if(offset)await delay(0);
    parts.push(encodeImage(buffer.slice(offset,offset+chunk)));
  }
  return parts.join("");
}
async function archiveResults(items:ResultItem[]){
  const item=items[0];
  if(!item || item.bindControl || !storageLimit)return;
  const images:Record<string,string>={};
  const count=item.graph?.output.images.length ?? 1;
  for(let i=0;i<count;i++){
    const response=await api("/jobs/"+item.id+"/archive"+(item.graph?"?index="+i:""));
    const buffer = await response.arrayBuffer();
    if (item.upscale && buffer.byteLength > storageLimit) return;
    images[String(i)]=await encodeArchive(buffer);
  }
  const doc=host.app.activeDocument;
  await historyDocuments.add(items,images,storageLimit,doc?.id===item.frame.id ? historyGeometry.current(doc) : undefined);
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
async function observe(item:QueuedResult) {
  await awaitJob(item);
  item.preview = pngUrl(await (await api("/jobs/"+item.id+"/preview")).arrayBuffer());
  outstanding.delete(item.id);
  history.push(item);
  if (item.frame.id === documentId) {
    if ((item.finished ?? "preview") === "preview" && historyView.followsResult(item)) {
      pending=item;
      showCanvasPreview(item);
      resultControls();
    }
    say("");
  }
  renderHistory();
  try {
    await storeResults([item]);
  } finally {
    const destination = item.destination;
    if ((destination || item.finished==="apply") && !item.used && history.includes(item) &&
        item.frame.id === documentId && item.frame.id === host.app.activeDocument?.id) {
      await run(async () => {
        try {
          await applyHistoryItem(item, destination, {width:item.frame.docWidth, height:item.frame.docHeight});
        } finally { renderHistory(); }
      });
    }
  }
  await syncHistory();
}
async function syncHistory(online = true) {
  const known = new Set([...history.map(i => i.id), ...outstanding.keys(), ...Array.from(liveResults.values(),r=>r.id),
    ...Array.from(graphResults.values(),r=>r.id)]);
  const {ids} = online ? await (await api("/jobs")).json() as {ids: string[]} : {ids: []};
  const current = new Set(ids);
  const expired = (id: string) => known.has(id) && !current.has(id);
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

function comfyAddress(value: string) {
  const match = /^(?:http:\/\/)?(?:127\.0\.0\.1|localhost):([0-9]{1,5})\/?$/i.exec(value.trim());
  const port = Number(match?.[1]);
  if (!match || port < 1 || port > 65535 || port === 7823)
    throw new Error(tr("请输入本机 ComfyUI 的网址，例如 127.0.0.1:8188", "Enter a local ComfyUI URL, e.g. 127.0.0.1:8188"));
  return "127.0.0.1:" + port;
}

function missingBridge(error: unknown) {
  return !(error instanceof BridgeResponseError) && !/Manifest entry not found|Permission denied/i.test(String(error));
}

class BridgeProbeTimeout extends Error {}

type BridgeHealth = {
  bridge?:string;
  preferences?:boolean;
  historyBytes?:number;
  comfy?: string;
  exchange?: string;
  animation_snapshot_limit?: number;
  history_storage?: number;
  managed_shutdown?: boolean;
  managed_by_comfy?: boolean;
  stopping?: boolean;
};

async function withBridgeTimeout<T>(request: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([request, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new BridgeProbeTimeout(tr("中转服务请求超时", "Bridge request timed out"))), 2500);
    })]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

let healthProbeSequence = 0;
function probeBridge(fresh = false) {
  const path = fresh ? "/health?probe=" + Date.now() + "-" + ++healthProbeSequence : "/health";
  return withBridgeTimeout(api(path).then(r => r.json() as Promise<BridgeHealth>));
}

function applyBridgeHealth(health: BridgeHealth) {
  if (typeof health.bridge==="string") {
    const version=preferences.comfyVersion();
    el("bridgeVersionInfo").textContent="Bridge " + health.bridge + (version ? " · ComfyUI " + version : "");
  }
  if (typeof health.historyBytes==="number") retainedHistory=health.historyBytes;
  bridgeManaged = health.managed_shutdown === true;
  bridgeHostedByComfy = health.managed_by_comfy === true;
  bridgeProvidesSettings = health.preferences === true;
  if (!bridgeProvidesSettings) preferences.unavailable();
  if (typeof health.exchange === "string") exchange = health.exchange;
  const limit = health.animation_snapshot_limit ?? 0;
  animationSnapshotLimit = Number.isSafeInteger(limit) && limit > 0 ? limit : 0;
  const storage = health.history_storage ?? -1;
  if (Number.isFinite(storage) && storage >= 0) storageLimit = storage * 1024**2;
}

function bridgeRunning() {
  return link === "bridge" || link === "catalog" || link === "comfyError";
}

function updateBridgeControls() {
  const running = bridgeRunning();
  const checking = link === "untried";
  el("bridgeStatus").textContent = bridgeAction === "restart" ? tr("正在重启…", "Restarting…")
    : bridgeAction === "stop" ? tr("正在停止…", "Stopping…")
    : bridgeAction === "start" || bridgeStarting ? tr("正在启动…", "Starting…")
    : running ? tr("运行中", "Running") : checking ? tr("正在检查…", "Checking…") : tr("未运行", "Stopped");
  el<HTMLButtonElement>("bridgeStart").disabled = busy || checking || running || bridgeHostedByComfy;
  el<HTMLButtonElement>("bridgeStop").disabled = el<HTMLButtonElement>("bridgeRestart").disabled =
    busy || !running || !bridgeManaged;
  const chooseFolder = el<HTMLButtonElement>("bridgeChooseFolder");
  chooseFolder.style.display = bridgeCanLaunch && !bridgeHostedByComfy ? "" : "none";
  chooseFolder.disabled = busy;
  el("bridgeControlHint").textContent = bridgeHostedByComfy
    ? tr("Bridge 随 ComfyUI 启动和退出。", "Bridge starts and stops with ComfyUI.")
    : running && !bridgeManaged
    ? tr("当前 Bridge 需要手动重启一次，才能使用面板里的停止和重启。", "Restart this Bridge manually once to enable the Stop and Restart controls.")
    : tr("停止或重启会清除仅保存在 Bridge 会话中的结果。", "Stopping or restarting clears results stored only in the Bridge session.");
  el("preferenceStatus").textContent = preferences.available ? ""
    : checking ? tr("正在检查设置服务…","Checking settings service…")
    : !running ? tr("请在「连接」页启动 Bridge，以读取和编辑设置。","Start Bridge on the Connection page to read and edit settings.")
    : !bridgeProvidesSettings ? tr("当前 Bridge 版本不支持新版设置。请重启项目中的 Bridge。","This Bridge version does not support these settings. Restart the project Bridge.")
    : tr("正在读取设置，或暂时无法读取。","Settings are loading or could not be retrieved.");
  const modelCheckAvailable = running && bridgeProvidesSettings && !busy;
  for (const id of ["detectModels","refreshModels"])
    el<HTMLButtonElement>(id).disabled = !modelCheckAvailable;
  el<HTMLButtonElement>("copyModelReport").disabled = !preferences.hasModelReport;
  el<HTMLButtonElement>("settingsRestore").disabled = !preferences.available;
}

function bridgeOffline(error: unknown) {
  link = "offline";
  bridgeManaged = false;
  bridgeProvidesSettings = false;
  preferences.unavailable();
  const reason = (error as Error | undefined)?.message || String(error);
  const hint = reason.includes("Manifest entry not found")
    ? tr("Photoshop 拒绝了插件访问本地中转服务。请确认当前安装包的网络权限。", "Photoshop denied access to the local bridge. Check the installed plugin's network permissions.")
    : tr("无法访问本地中转服务。请启动已安装 Bridge 扩展的 ComfyUI，再点「连接」。",
         "The local bridge is unavailable. Start ComfyUI with the Bridge extension installed and connect again.");
  el("connectionError").textContent = hint + "\n" + reason;
}

let preferenceLoad: Promise<void> | undefined;
function loadBridgePreferences() {
  if (!bridgeProvidesSettings) return;
  if (!preferenceLoad) preferenceLoad = preferences.load().then(() => {
    el("preferenceError").textContent = "";
  }).catch(error => {
    preferences.unavailable();
    el("preferenceError").textContent = tr("读取设置失败","Could not read settings") + " · " +
      ((error as Error).message || String(error));
  }).finally(() => {
    preferenceLoad = undefined;
    controls();
  });
  return preferenceLoad;
}

function scheduleBridgeCheck(interval = bridgeCheckInterval, checkOffline = false) {
  clearTimeout(bridgeCheckTimer);
  const revision = ++connectionRevision;
  if (panelDestroyed || (!bridgeRunning() && !checkOffline)) return;
  bridgeCheckTimer = setTimeout(async () => {
    if (!busy) {
      try {
        const health = await probeBridge();
        if (panelDestroyed || revision !== connectionRevision) return;
        applyBridgeHealth(health);
        if (link === "offline" && !health.stopping) {
          link = "bridge";
          el("connectionError").textContent = "";
        }
        if (!health.stopping && !preferences.available) await loadBridgePreferences();
        controls();
      } catch (error) {
        if (panelDestroyed || revision !== connectionRevision) return;
        if (bridgeRunning()) {
          bridgeOffline(error);
          controls();
        }
      }
    }
    if (revision === connectionRevision) scheduleBridgeCheck();
  }, interval);
}

class BridgeLauncherError extends Error {}

async function launcherIn(folder:BridgeFolder) {
  if (folder.isFolder) {
    const entry = await folder.getEntry("start-bridge.cmd");
    if (entry.isFile && entry.nativePath) return entry.nativePath;
  }
  throw new Error("Missing launcher");
}

async function bridgeLauncher(choose = false) {
  if (!bridgeCanLaunch || !bridgeFs)
    throw new BridgeLauncherError(tr("当前宿主无法启动本地中转服务。", "This host cannot launch the local bridge."));
  if (!choose) {
    try {
      const token = bridgeFolder ? undefined : localStorage.getItem(bridgeFolderKey);
      const saved = bridgeFolder ?? (token ? await bridgeFs.getEntryForPersistentToken(token) : undefined);
      if (saved) {
        const launcher = await launcherIn(saved);
        bridgeFolder = saved;
        return launcher;
      }
    } catch { /* A moved folder or revoked permission needs a fresh selection. */ }
  }
  say(tr("请选择包含 start-bridge.cmd 的 Bridge 文件夹。", "Choose the Bridge folder containing start-bridge.cmd."));
  const folder = await bridgeFs.getFolder();
  if (!folder) throw new BridgeLauncherError(tr("已取消选择 Bridge 文件夹。", "Bridge folder selection cancelled."));
  let launcher: string;
  try { launcher = await launcherIn(folder); }
  catch { throw new BridgeLauncherError(tr("所选文件夹中找不到 start-bridge.cmd，请选择 Bridge 项目目录。",
    "The selected folder has no start-bridge.cmd. Choose the Bridge project directory.")); }
  bridgeFolder = folder;
  try { localStorage.setItem(bridgeFolderKey, await bridgeFs.createPersistentToken(folder)); }
  catch (error) { console.warn("Bridge folder permission could not be saved", error); }
  return launcher;
}

async function readyBridge(manual: boolean, restartLauncher?: string) {
  const afterStop = restartLauncher !== undefined;
  if (!afterStop) {
    try {
      const health = await probeBridge();
      if (!health.stopping) return health;
      if (!manual) throw new BridgeResponseError(tr("Bridge 正在停止。", "Bridge is stopping."));
      await waitForBridgeStop(true);
    } catch (error) {
      if (!manual || !missingBridge(error) || !bridgeCanLaunch || bridgeHostedByComfy ||
          !(bridgeFolder || localStorage.getItem(bridgeFolderKey)))
        throw error;
    }
  }
  const launcher = restartLauncher ?? await bridgeLauncher();
  bridgeStarting = true;
  controls();
  say(tr("正在启动本地中转服务…", "Starting the local bridge…"));
  try {
    const detail = await bridgeShell!.openPath!(launcher, tr("启动你选择的本地中转服务。", "Start the local bridge you selected."));
    if (detail) throw new BridgeLauncherError(tr("中转服务未能启动", "Could not launch the bridge") + " · " + detail);
    const deadline = Date.now() + 25000;
    do {
      await delay(350);
      try {
        const health = await probeBridge(afterStop);
        if (!health.stopping) return health;
      } catch (probeError) {
        if (!missingBridge(probeError)) throw probeError;
      }
    } while (Date.now() < deadline);
    throw new BridgeLauncherError(tr("中转服务未在 25 秒内就绪，请查看启动日志。", "The bridge did not become ready within 25 seconds. Check the launcher log."));
  } finally { bridgeStarting = false; }
}

async function connectToComfy(preferred?: string, manual = false, reconnectAddress?: string, restartLauncher?: string) {
  ++connectionRevision;
  const error = el("connectionError");
  error.textContent = "";
  let requested = reconnectAddress ?? savedServerUrl;
  if (manual && reconnectAddress === undefined) {
    try { requested = comfyAddress(serverUrl.value); }
    catch (e) { error.textContent = (e as Error).message; return; }
  }
  connectionCheckedAt = "";
  const wasOffline=link==="offline";
  const origin = documentId;
  const old = preferred || style.value;
  presets = [];
  link = "untried";
  labels();
  say(tr("正在连接本地 Bridge…", "Connecting to local Bridge…"));
  try {
    const health = await readyBridge(manual,restartLauncher);
    applyBridgeHealth(health);
    await loadBridgePreferences();
    if (health.managed_by_comfy && health.comfy) {
      requested = comfyAddress(health.comfy);
      serverUrl.value = requested;
    } else if (!manual && !savedServerUrl && health.comfy) {
      serverUrl.value = health.comfy.replace(/^http:\/\//, "");
    }
  } catch (e) {
    bridgeOffline(e);
    say(e instanceof BridgeLauncherError ? e.message : "");
    return;
  }
  link = "bridge"; controls();
  say(tr("正在检查 ComfyUI 节点、模型和风格…", "Checking ComfyUI nodes, models and styles…"));
  if(wasOffline && pending?.fromDocument)showCanvasPreview(pending);
  let data: {styles: Preset[]; models: string[]; loras: string[]; upscalers: string[];
    promptLines?:number; promptLinesLive?:number; defaultUpscaler?:string; settings?:boolean;
    performance?:{maxPixels:number; tiledVae:boolean};
    recording?:boolean; large_canvas?:boolean; animation_sampling?:boolean; custom_workflows?:boolean; multi_layer_regions?:boolean; generation_region?:boolean; comfy:string; recentStyles:string[]; recentStylesCount:number; initialStyle:PickerStyle};
  try {
    data = await (await api("/connect", "POST",
      requested ? JSON.stringify({server_url: requested}) : undefined)).json();
    if (requested && data.comfy !== "http://" + requested)
      throw new Error(tr("中转服务未使用填写的网址。请启动项目的新版中转服务。", "The bridge did not use this URL. Start the updated project bridge."));
    if (!("live" in data) || !("generation_modes" in data) || !data.initialStyle?.id || !Array.isArray(data.recentStyles) || !Array.isArray(data.upscalers)
        || !data.styles.every(s => s.controls?.reference && s.icon))
      throw new Error(tr("请重启项目的新版 Bridge", "Restart the updated project Bridge"));
  } catch (e) {
    link = "comfyError";
    error.textContent = (requested || serverUrl.value) + "\n" + ((e as Error).message || String(e));
    say("");
    return;
  }
  if (manual && reconnectAddress === undefined) {
    connectionCheckedAt = new Date().toLocaleTimeString();
    if (!bridgeHostedByComfy) {
      serverUrl.value = savedServerUrl = requested;
      try { localStorage.setItem(serverUrlKey, savedServerUrl); } catch { /* Keep the address for this session. */ }
    }
  }
  canLargeCanvas=data.large_canvas===true;
  canGenerateRegion=data.generation_region===true;
  canUseRegionLinks=data.multi_layer_regions===true;
  canGraph=data.custom_workflows===true;comfyUrl=data.comfy;
  canRecord = data.recording === true;
  canAnimate = data.animation_sampling === true;
  link = "catalog"; presets = data.styles; modelCount = data.models.length; loraCount = data.loras.length;
  performanceProfile=data.performance;
  defaultPromptLines=data.promptLines;
  defaultLivePromptLines=data.promptLinesLive;
  if (data.settings && !bridgeProvidesSettings) {
    bridgeProvidesSettings = true;
    await loadBridgePreferences();
  }
  refreshPromptLines();
  loadUpscalers(data.upscalers, tr, data.defaultUpscaler);
  style.load(presets,data.recentStyles,data.recentStylesCount,data.initialStyle,origin === documentId ? old : undefined);
  style.configure(preferences.value<number>("recent_styles_count",data.recentStylesCount),
    preferences.value<boolean>("show_builtin_styles",true));
  labels();
  await syncHistory();
  for (const item of outstanding.values()) watch(item);
  say(presets.length ? "" : tr("当前模型没有匹配的风格", "No style matches the installed models"));
}

function connectPanel(preferred?: string, manual = false) {
  el("bridgeControlError").textContent = "";
  return run(() => connectToComfy(preferred, manual)).finally(() => scheduleBridgeCheck());
}

async function waitForBridgeStop(acknowledged: boolean) {
  const deadline = Date.now() + 12000;
  let disconnected = 0;
  do {
    try {
      const state = await probeBridge(true);
      if (state.stopping) acknowledged = true;
      disconnected = 0;
    }
    catch (error) {
      if (error instanceof BridgeProbeTimeout && !acknowledged) disconnected = 0;
      else if (!missingBridge(error)) throw error;
      else if (++disconnected === 2) return;
    }
    await delay(350);
  } while (Date.now() < deadline);
  throw new BridgeResponseError(tr("等待 Bridge 退出超时，请稍后再试。", "Timed out waiting for the bridge to stop. Try again shortly."));
}

async function requestBridgeStop() {
  let acknowledged = false;
  try {
    const reply = await withBridgeTimeout(api("/shutdown", "POST")
      .then(response => response.json() as Promise<{stopping?: boolean;listener_closed?: boolean}>));
    if (reply.stopping !== true)
      throw new BridgeResponseError(tr("Bridge 未确认停止请求。", "The bridge did not acknowledge the stop request."));
    if (reply.listener_closed === true) return;
    acknowledged = true;
  } catch (error) {
    if (!missingBridge(error)) throw error;
    let health: BridgeHealth | undefined;
    try { health = await probeBridge(true); }
    catch (probeError) {
      if (probeError instanceof BridgeProbeTimeout || !missingBridge(probeError)) throw error;
    }
    if (health && !health.stopping)
      throw new Error(tr("未收到停止回执，Bridge 仍在运行。请再试一次。", "The stop request was not acknowledged and the bridge is still running. Try again."));
    acknowledged = !!health?.stopping;
  }
  await waitForBridgeStop(acknowledged);
}

function manageBridge(action: BridgeAction) {
  return run(async () => {
    ++connectionRevision;
    const error = el("bridgeControlError");
    error.textContent = "";
    const restartAddress = action === "restart" && link === "catalog" ? comfyAddress(comfyUrl) : undefined;
    const preferred = style.value;
    bridgeAction = action;
    updateBridgeControls();
    try {
      let restartLauncher: string | undefined;
      if (action === "start" && !bridgeFolder && !localStorage.getItem(bridgeFolderKey)) {
        await bridgeLauncher(true);
      } else if (action !== "start") {
        if (outstanding.size || observing.size || live.active || graphLive.active || recording || startingRecord || importing.size)
          throw new Error(tr("请先结束生成、实时预览或录制，再停止或重启 Bridge。", "Finish generation, live preview or recording before stopping or restarting the bridge."));
        if (action === "restart") restartLauncher = await bridgeLauncher();
        await requestBridgeStop();
        link = "offline";
        bridgeManaged = false;
        bridgeProvidesSettings = false;
        preferences.unavailable();
        presets = [];
        connectionCheckedAt = "";
        el("connectionError").textContent = "";
        await syncHistory(false);
        labels();
        say("");
      }
      if (restartAddress) {
        await connectToComfy(preferred, true, restartAddress, restartLauncher);
      } else if (action !== "stop") {
        const health = await readyBridge(true, restartLauncher);
        applyBridgeHealth(health);
        link = "bridge";
        el("connectionError").textContent = "";
        await loadBridgePreferences();
        say("");
      }
    } catch (e) {
      error.textContent = (e as Error).message || String(e);
      say("");
    } finally {
      bridgeAction = undefined;
    }
  }).finally(() => scheduleBridgeCheck());
}

for (const button of [connect, mainConnect]) button.addEventListener("click", () => connectPanel(undefined, true));
for (const [id, action] of [["bridgeStart", "start"], ["bridgeStop", "stop"], ["bridgeRestart", "restart"]] as const)
  el<HTMLButtonElement>(id).addEventListener("click", () => manageBridge(action));
el("bridgeChooseFolder").addEventListener("click", () => run(async () => {
  const status = el("bridgeControlError");
  try {
    await bridgeLauncher(true);
    status.textContent = tr("已选择 Bridge 文件夹。", "Bridge folder selected.");
  } catch (e) { status.textContent = (e as Error).message || String(e); }
  finally { say(""); }
}));
serverUrl.addEventListener("keydown", event => {
  if (event.key === "Enter") void connectPanel(undefined, true);
});

const settings = el<HTMLDialogElement & {uxpShowModal?(options:object):Promise<string>}>("settingsDialog");
const pages = [
  ["connectionTab","connectionSettings"], ["editStyles","styleSettings"], ["diffusionTab","diffusionSettings"],
  ["interfaceTab","interfaceSettings"], ["performanceTab","performanceSettings"], ["pluginTab","pluginSettings"],
] as const;
const styleSettings = bindStyleEditor(el("styleEditor"), api, tr, () => style.value, connectPanel,
  () => preferences.value<boolean>("show_builtin_styles",true));
let settingsSession:Promise<unknown>|undefined;
let styleSettingsLoaded = false;
let confirmingSettings = false;
type SettingsPage = typeof pages[number][1];
let activeSettingsPage:SettingsPage = "connectionSettings";

function showSettingsPage(page:SettingsPage) {
  activeSettingsPage = page;
  for (const [button,id] of pages) {
    el(id).style.display = id === page ? "block" : "none";
    el(button).setAttribute("aria-current",String(id === page));
  }
  el("settingsScroll").scrollTop = 0;
  if (link === "offline" && !busy) scheduleBridgeCheck(0, true);
  if (page === "styleSettings" && !styleSettingsLoaded) {
    styleSettingsLoaded = true;
    void styleSettings.load().then(loaded=>{ if (!loaded) styleSettingsLoaded = false; });
  }
  if (page==="performanceSettings" || !preferences.available) void loadBridgePreferences();
}

function openSettings(page:SettingsPage = activeSettingsPage) {
  if (settingsSession) return;
  closePanelPopup();
  if (settings.parentElement !== document.body) document.body.appendChild(settings);
  styleSettingsLoaded = false;
  preferences.open();
  showSettingsPage(page);
  if (settings.uxpShowModal) {
    settingsSession = settings.uxpShowModal({
      title:tr("配置图像扩散","Configure Image Diffusion"), resize:"both", size:{width:1050,height:660},
      minSize:{width:720,height:450}
    }).catch(error => {
      if (error?.code !== "cancel") console.warn("Settings dialog",error);
    }).finally(() => { settingsSession = undefined; preferences.close(); });
  } else if (settings.showModal) {
    settingsSession = new Promise<void>(resolve => settings.addEventListener("close",() => resolve(),{once:true}))
      .finally(() => { settingsSession = undefined; preferences.close(); });
    settings.showModal();
  }
}

async function closeSettings() {
  if (!settingsSession) return;
  settings.close();
  await settingsSession;
}

for (const [button,page] of pages) el(button).addEventListener("click",()=>showSettingsPage(page));
for (const id of ["settingsToggle","graphSettings"]) el(id).addEventListener("click",()=>openSettings());
el<HTMLButtonElement>("settingsOk").addEventListener("click",async()=>{
  const session=settingsSession;
  if (!session || confirmingSettings) return;
  confirmingSettings=true;
  const ok=el<HTMLButtonElement>("settingsOk");
  ok.disabled=true;
  try {
    const saved=!styleSettingsLoaded || await styleSettings.save();
    if (settingsSession!==session) return;
    if (saved) {
      await preferences.save();
      await closeSettings();
    }
    else showSettingsPage("styleSettings");
  } catch (error) {
    el("preferenceError").textContent = String(error);
  } finally {
    ok.disabled=false;
    confirmingSettings=false;
  }
});
el("settingsRestore").addEventListener("click",async()=> {
  if (!preferences.available) return;
  if (await confirmAction(tr("恢复默认设置","Restore Defaults"),
    tr("将全局生成、界面和性能偏好恢复为默认值。点「确定」后保存。","Restore global generation, interface and performance preferences. Use OK to save."))) preferences.restore();
});
const applyDefaultPromptLines = bindPrompt(() => { if (!inLive() && !inUpscale() && !generate.disabled) void run(primary); }, () => {
  updateNegativePromptHint();
  generation.save();
});
function refreshPromptLines() {
  applyDefaultPromptLines(inLive() ? defaultLivePromptLines : defaultPromptLines);
}
function applyPreferences(values: Record<string, string | boolean | number | string[]>, manual:boolean, historyBytes?:number) {
  if (historyBytes!==undefined) retainedHistory=historyBytes;
  el("legacyInterface").style.display = "none";
  lang.value = values.language==="en" ? "en" : "zh";
  if (manual) saveInterfaceLanguage();
  const negative = el<HTMLInputElement>("showNegative");
  negative.checked = values.show_negative_prompt===true;
  defaultPromptLines = Number(values.prompt_line_count);
  defaultLivePromptLines = Number(values.prompt_line_count_live);
  storageLimit = Number(values.history_storage) * 1024**2;
  performanceProfile = {maxPixels:Number(values.max_pixel_count),tiledVae:values.tiled_vae===true};
  style.configure(Number(values.recent_styles_count), values.show_builtin_styles===true);
  if (manual) {
    applyDefaultPromptLines(inLive() ? defaultLivePromptLines : defaultPromptLines, true);
    labels();
  }
}
async function detectModels(refresh:boolean) {
  const status = el("modelReportStatus");
  status.textContent = tr("正在检测模型…","Detecting models…");
  try {
    await preferences.detect(refresh);
    const bridgeInfo=el("bridgeVersionInfo");
    const version=preferences.comfyVersion();
    if (version && !(bridgeInfo.textContent || "").includes("ComfyUI"))
      bridgeInfo.textContent = (bridgeInfo.textContent || "Bridge") + " · ComfyUI " + version;
    if (refresh) await connectPanel();
    status.textContent = "";
    controls();
  } catch (error) { status.textContent = String(error); }
}
el("detectModels").addEventListener("click", () => void detectModels(false));
el("refreshModels").addEventListener("click", () => void detectModels(true));
el("copyModelReport").addEventListener("click", () => run(() => writeClipboard(preferences.diagnosticText())));
el("copyLicenseLinks").addEventListener("click", () => run(() => writeClipboard([
  "https://www.gnu.org/licenses/gpl-3.0.en.html",
  `https://github.com/NemuriCo/PhotoshopAIDiffusion/tree/v${require("./manifest.json").version}`,
].join("\n"))));
el("copySystemInfo").addEventListener("click", () => run(() => writeClipboard(
  [el("version").textContent,el("hostVersion").textContent,el("bridgeVersionInfo").textContent,comfyUrl,
    preferences.diagnosticText()].join("\n"))));
for (const [id,folder] of [["openConnectionLogs","logs"],["openPluginLogs","logs"],["openStylesFolder","styles"],
  ["openTagsFolder","tags"],["openPreferencesFolder","settings"]] as const) {
  el(id).addEventListener("click", async () => {
    try { await api("/project-folder/"+folder,"POST"); }
    catch (error) { el("preferenceError").textContent=String(error); }
  });
}
function translationInput() {
  const regional=el<HTMLTextAreaElement>("regionalPositive");
  const isRegion=regional.style.display==="block";
  const prompt=(isRegion ? regional.value : el<HTMLTextAreaElement>("positive").value).trim();
  const negative=el<HTMLInputElement>("showNegative").checked && !isRegion ? el<HTMLTextAreaElement>("negative").value.trim() : "";
  const key=JSON.stringify([documentId,el<HTMLButtonElement>("workspace").value,isRegion,prompt,negative]);
  return {key,prompt,negative};
}

function renderPromptTranslation() {
  const enabled=preferences.value<string>("prompt_translation","")==="zh" && documentId!==undefined;
  const automatic=!!promptLanguage(documentId);
  const input=translationInput();
  if (!automatic || translationPreview?.key!==input.key) translationPreview=undefined;
  const preview=translationPreview;
  const toggle=el<HTMLButtonElement>("previewTranslation");
  el("promptTranslationTools").style.display=enabled ? "flex" : "none";
  el("promptLanguage").setAttribute("aria-pressed",String(automatic));
  el("promptLanguage").setAttribute("data-tooltip",tr("生成前把中文提示词译成英文，保留输入框中的原文。","Translate Chinese to English before generation. Keep the original text in the editor."));
  el("promptOriginal").setAttribute("aria-pressed",String(!automatic));
  el("promptOriginal").setAttribute("data-tooltip",tr("生成时直接使用输入的文字。","Use the prompt exactly as entered."));
  toggle.textContent=preview ? tr("收起译文","Hide Translation") : tr("查看译文","View Translation");
  toggle.setAttribute("aria-expanded",String(!!preview));
  toggle.disabled=!preview && (link!=="catalog" || !automatic || !(input.prompt || input.negative));
  toggle.setAttribute("data-tooltip",!automatic ? tr("选择「自动翻译」后可查看译文。","Select Auto Translate to view the translation.")
    : link!=="catalog" ? tr("连接 ComfyUI 后可查看译文。","Connect to ComfyUI to view the translation.")
    : !(input.prompt || input.negative) ? tr("请先输入提示词。","Enter a prompt first.") : "");
  el("translationPreview").style.display=preview ? "block" : "none";
  el("translationActions").style.display=preview?.phase==="confirm" || preview?.phase==="result" ? "flex" : "none";
  const confirm=el<HTMLButtonElement>("continueTranslation");
  confirm.style.display=preview?.phase==="confirm" ? "block" : "none";
  confirm.disabled=link!=="catalog";
  el("copyTranslation").style.display=preview?.phase==="result" ? "block" : "none";
  const text={
    translationStatus:preview?.message ?? "",
    translatedPositive:preview?.positive ?? "",
    translatedNegative:preview?.negative ?? "",
    translatedNegativeLabel:preview?.negative ? tr("负面提示词译文","Negative Prompt Translation") : "",
  };
  for (const [id,value] of Object.entries(text)) {
    if (el(id).textContent!==value) el(id).textContent=value;
  }
}

async function requestTranslation(input: ReturnType<typeof translationInput>, prepare = false) {
  const request:TranslationPreview={key:input.key,phase:"loading",message:tr("正在翻译…","Translating…")};
  translationPreview=request;
  renderPromptTranslation();
  const stillCurrent=()=>translationPreview===request && !!promptLanguage(documentId) && translationInput().key===input.key;
  try {
    if (!prepare) {
      const status=await (await api("/translation-status")).json();
      if (!stillCurrent()) return;
      if (!status.available)
        throw Error(tr("中文翻译不可用，请在「连接」中检测翻译节点和 Argos 依赖。",
          "Check the translation node and Argos on the Connection page."));
      if (status.languagePack!=="verified") {
        request.phase="confirm";
        request.message=tr("首次试译时，ComfyUI 可能需要下载 Argos 中文语言包。",
          "ComfyUI may download the Argos Chinese language pack on first use.");
        renderPromptTranslation();
        return;
      }
    }
    const {prompt,negative}=input;
    const data=await (await api("/translate","POST",JSON.stringify({language:"zh",prompt,negative,prepare}))).json();
    if (!stillCurrent()) return;
    if (!data.prompt && !data.negative)
      throw Error(tr("翻译服务未返回译文。","The translation service returned no text."));
    Object.assign(request,{phase:"result",message:"",positive:data.prompt,negative:data.negative});
  } catch (error) {
    if (!stillCurrent()) return;
    request.phase="error";
    request.message=(error as Error).message || String(error);
  }
  renderPromptTranslation();
}

for (const [id,automatic] of [["promptLanguage",true],["promptOriginal",false]] as const) {
  el(id).addEventListener("click", () => {
    if (documentId===undefined || !!promptLanguage(documentId)===automatic) return;
    generation.setSampling({originalPrompt:!automatic});
    inputRevision++;
    controls();
  });
}
el<HTMLButtonElement>("previewTranslation").addEventListener("click", () => {
  if (translationPreview) {
    translationPreview=undefined;
    renderPromptTranslation();
  } else if (!el<HTMLButtonElement>("previewTranslation").disabled) {
    return requestTranslation(translationInput());
  }
});
el("continueTranslation").addEventListener("click", () => {
  if (translationPreview?.phase==="confirm" && link==="catalog") return requestTranslation(translationInput(),true);
});
el("copyTranslation").addEventListener("click", async () => {
  const preview=translationPreview;
  if (preview?.phase!=="result") return;
  try {
    await writeClipboard([preview.positive,preview.negative].filter(Boolean).join("\n\n"));
    preview.message=tr("已复制译文","Translation copied");
  } catch (error) {
    preview.message=(error as Error).message || String(error);
  }
  if (translationPreview===preview) renderPromptTranslation();
});
source.addEventListener("change", () => generation.setSampling({imageSource:source.value==="layer" ? "layer" : "canvas"}));
let tagRequest = 0;
let tagTimer: ReturnType<typeof setTimeout> | undefined;
function promptSuggestions(input:HTMLTextAreaElement) {
  const list=el("promptSuggestions"), request=++tagRequest;
  clearTimeout(tagTimer);
  list.style.display="none";
  const caret=input.selectionStart ?? input.value.length;
  const text=input.value;
  const prefix=text.slice(0,caret).match(/[A-Za-z0-9_]{2,80}$/)?.[0];
  if (!prefix || link!=="catalog" || !preferences.value<string[]>("tag_files",[]).length) return;
  tagTimer=setTimeout(async () => {
    try {
      const tags=await (await api("/prompt-tags?prefix="+encodeURIComponent(prefix))).json() as string[];
      if (request!==tagRequest || input.value!==text || document.activeElement!==input) return;
      list.innerHTML="";
      for (const name of tags) {
        const tag=createPanelButton();
        tag.textContent=name;
        tag.addEventListener("click", () => {
          if (input.value!==text) return;
          const next=text.slice(0,caret-prefix.length)+name+text.slice(caret);
          input.value=next;
          input.focus();
          input.selectionStart=input.selectionEnd=caret-prefix.length+name.length;
          input.dispatchEvent(new Event("input",{bubbles:true}));
          ++tagRequest;
          clearTimeout(tagTimer);
          list.style.display="none";
        });
        list.appendChild(tag);
      }
      list.style.display=tags.length ? "flex" : "none";
    } catch (error) { console.warn("Prompt tags",error); }
  },200);
}
for (const id of ["positive","negative","regionalPositive"]) {
  const input=el<HTMLTextAreaElement>(id);
  input.addEventListener("input", () => {
    if (id === "negative") updateNegativePromptHint();
    renderPromptTranslation();
    promptSuggestions(input);
  });
}
bindUpscale(()=>{refreshPromptLines(); controls();},()=>{
  if (!inAnimation()) clearAnimationProgress();
  scheduleDocumentRefresh();
});
type Preprocessor = {mode:string; bind:(id:number)=>void; fromRegions?:boolean};
function buildPacket(preprocessor?:Preprocessor, replace = false, liveJob = false, anim?:FrameRequest, directory?:Folder) {
  return canvasPreview.withoutPreview(()=>capturePacket(preprocessor,replace,liveJob,anim,directory));
}
async function capturePacket(preprocessor:Preprocessor|undefined, replace: boolean, liveJob: boolean, anim?:FrameRequest, directory?:Folder) {
  const upscale = !preprocessor && inUpscale() ? upscaleSettings() : undefined;
  const origin = documentId!;
  const originDoc = host.app.activeDocument;
  const geometry = !upscale && !preprocessor && !liveJob && !anim && originDoc?.id === origin
    ? historyGeometry.current(originDoc) : undefined;
  const language = promptLanguage(origin) || undefined;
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
  if (!directory && !nativePixels && (/<layer:[^>]+>/i.test(el<HTMLTextAreaElement>("positive").value) || read || (useLayers && documentId && conditioning.hasLayers(documentId)))) await chooseExchange(exchange);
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
  const canvasPlan:CanvasPlan|undefined=normal?async f=>{
    if (!canLargeCanvas) throw Error(tr("请重启项目的新版 Bridge","Restart the updated project Bridge"));
    const request={full_canvas:true,width:f.docWidth,height:f.docHeight,strength:amount,style:styleId,editing,
      resolution:queueSettings.resolution};
    return (await api("/context","POST",JSON.stringify(request))).json();
  }:undefined;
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
  }, wholeCanvas,regionContext,canvasPlan) : await capturePng(host, read && !isolated, layerOnly, wholeCanvas,regionContext,canvasPlan,directory);
  if (frame.id !== origin) throw new Error(tr("源文档已改变", "Source document changed"));
  if (geometry && frame.docWidth===geometry.width && frame.docHeight===geometry.height) frame.geometry=geometry;
  if (isolated && anim?.source) {
    frame.pixels=await readLayerPng(host,frame,anim.source.id,anim.source.path,frame.area,undefined,directory);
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
  const attachments = useLayers ? await conditioning.capture(frame, nativePixels, fromRegions, wholeCanvas && !anim ? undefined : prompt,scope,directory) : [];
  const mask = frame.mask ? [frame.area.left-context.left, frame.area.top-context.top, frame.width, frame.height] : undefined;
  const metadata = { width: frame.inputSize?.width ?? context.right-context.left,
    height: frame.inputSize?.height ?? context.bottom-context.top,canvas:frame.inputSize?[frame.width,frame.height]:undefined,
    components: frame.components, encoding: frame.encoding, mask, mode, editing, animation_quality:anim?.quality, live:liveJob || undefined, live_region:liveRegion, generation_region:scope || undefined, custom:mode==='custom'?options.custom:undefined, selection_size:frame.selectionSize, style: styleId, prompt, upscale, ...queueSettings,
    preprocessor: fromRegions ? undefined : preprocessor?.mode, selection,
    negative, prompt_language:language, strength: amount, layers: attachments.map(a => a.meta) };
  const body=packPixels(metadata,frame,attachments);
  delete frame.pixels;
  if (frame.selectionSize) delete frame.mask;
  return {body,frame,location:JSON.stringify([frame.id,frame.docWidth,frame.docHeight,frame.area]),
    styleId,mode,prompt,negative,amount,queueSettings,upscale,fromRegions,submittedRegion:scope || undefined};
}
async function submitJob(preprocessor?:Preprocessor,replace=false) {
  const destination = !preprocessor && inUpscale() ? upscaleDestination() : undefined;
  if (inUpscale() && !preprocessor) {
    clearAnimationProgress();
    el("progress").setAttribute("value", "0");
    say(tr("正在读取画布，准备放大…", "Reading the canvas for upscaling…"));
  }
  const {body,frame,styleId,mode,prompt,negative,amount,queueSettings,upscale,fromRegions,submittedRegion} = await buildPacket(preprocessor,replace);
  if (fromRegions && preprocessor) {
    const output = await (await api("/segmentation/" + (nativePixels ? "pixels" : "png"), "POST", body.buffer)).arrayBuffer();
    const name = "[Control] " + tr("分割", "Segment");
    const layer = nativePixels ? await apply(host, frame, new Uint8Array(output), name) : await applyPng(host, frame, output, name, await chooseExchange(exchange));
    preprocessor.bind(layer); say(tr("已从区域建立分割图层", "Created segmentation layer from regions")); return;
  }
  const {jobs} = await (await api("/jobs", "POST", body.buffer)).json() as {
    jobs: {id:string; width:number; height:number; seed:number|null}[]
  };
  const batchId=jobs[0]?.id, createdAt=Date.now();
  for (const [order,{id,width,height,seed}] of jobs.entries()) {
    const settings = [preprocessor?.mode || (upscale ? upscale.model + " " + upscale.factor + "×" : mode),
      styleId, prompt, negative, amount * 100 + "%", width + "×" + height, queueSettings.resolution + "×",
      seed === null ? "" : tr("种子","Seed") + " " + seed].filter(Boolean).join(" · ");
    const name = preprocessor ? "[Control] " + preprocessor.mode : upscale ? tr("放大", "Upscale") + " " + upscale.factor + "×" :
      "AI · " + (prompt.slice(0, 72) || "Generation");
    const item: QueuedResult = {frame,id,name,title:preprocessor || upscale?name:prompt,timestamp:createdAt,batch:{id:batchId!,order,createdAt},seed,thumbWidth:width,thumbHeight:height,
      metadata:{prompt,negative_prompt:negative,strength:amount,style:styleId,region:submittedRegion},groupKey:JSON.stringify([mode,frame.area,frame.context,upscale,preprocessor?.mode]),settings,state:"queued",preview:"",upscale:upscale ? {width,height} : undefined,
      bindControl:preprocessor?.bind, destination:upscale ? destination : undefined,
      finished:!preprocessor && !upscale ? preferences.value<"none" | "preview" | "apply">("generation_finished_action","preview") : undefined};
    outstanding.set(id,item);
    watch(item);
  }
  say(tr("已加入队列", "Queued") + " · " + jobs.length);
  if (!preprocessor && jobs.length) style.used(styleId);
}
async function submitAnimation() {
  if (!canAnimate || !documentId) throw new Error(tr("请重启项目的新版 Bridge","Restart the updated project Bridge"));
  const progressOwner = Symbol();
  const settings=queue.settings(documentId,false,[...outstanding.values()]);
  const preset=presets.find(p=>p.id===style.value),editing=generation.editing(preset);
  const prompt=el<HTMLTextAreaElement>("positive").value;
  const needsImage=Number(strength.value)<100 || editing;
  const signature=()=>JSON.stringify([documentId,style.value,strength.value,el<HTMLTextAreaElement>("positive").value,
    el<HTMLTextAreaElement>("negative").value,generation.editing(preset),conditioning.liveState(),inAnimation()]);
  const initial=signature();
  await animation.generate(async ()=>{
    say(tr("请选择动画帧保存目录。", "Choose a folder for the animation frames."));
    const folder=await chooseAnimationFolder();
    say("");
    return folder;
  },needsImage,Number(strength.value)===100,
    settings.seed ?? Math.floor(Math.random()*2**32),settings.replace,prompt,async (request,directory)=>{
      if (signature()!==initial) throw new Error("生成期间动画设置已改变");
      const packet=await buildPacket(undefined,false,false,request,directory);
      return {submit:async()=>{
        if (signature()!==initial) throw new Error("生成期间动画设置已改变");
        const {id}=await (await api("/jobs","POST",packet.body.buffer)).json();
        const item:ResultItem={frame:packet.frame,id,name:prompt,settings:"",state:"queued",preview:""};
        observing.add(id);outstanding.set(id,item);style.used(packet.styleId);
        const download=(async()=>{
          try {
            await awaitJob(item,progressOwner);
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
    },{limit:animationSnapshotLimit,shared:async oversized=>{
      say(oversized ? tr("动画快照过大。请授权项目交换目录读取关键帧，结果仍会保存到已选的输出目录。",
        "The snapshot is large. Authorize the project exchange folder for keyframe reading. Results still go to the chosen output folder.")
        : tr("当前 Bridge 需要项目交换目录读取关键帧。重启新版 Bridge 后即可直接使用动画输出目录。",
          "This Bridge needs the project exchange folder to read keyframes. Restart the updated Bridge to use the animation output folder directly."));
      const folder=await chooseExchange(exchange);
      say("");
      return folder;
    }},()=>clearAnimationProgress(progressOwner)).catch(error=>{
      clearAnimationProgress(progressOwner);
      throw error;
    });
}
async function buildGraphPacket() {
  const spec=graph.request, def=graph.definition!, id=documentId!;
  const prefs=queue.settings(id,spec.mode!=="live",[...outstanding.values()]);
  if(spec.mode==="live")Object.assign(prefs,{seed:queue.liveSeed(id),batches:1,replace:[]});
  const prompt=el<HTMLTextAreaElement>("positive").value, negative=el<HTMLTextAreaElement>("negative").value;
  const settings={...prefs,style:style.value || "",strength:Number(strength.value)/100,prompt,negative,
    prompt_language:def.style_prompt || def.parameters.some(p=>p.kind==="prompt_positive" || p.kind==="prompt_negative")
      ? promptLanguage(id) || undefined : undefined};
  const packet=await canvasPreview.withoutPreview(()=>captureGraph(host,nativePixels,()=>chooseExchange(exchange),
    api,spec,def.parameters,!!def.selection,settings,spec.source==="document"?def.graph:undefined));
  if(!inGraph() || documentId!==id || JSON.stringify(graph.request)!==JSON.stringify(spec))throw Error("读取期间工作流或文档已改变");
  return {...packet,spec};
}
async function sendGraph(packet:Awaited<ReturnType<typeof buildGraphPacket>>,liveFrame?:LiveFrame) {
  const receipt=await (await api("/jobs","POST",packet.body.buffer)).json() as {jobs:{id:string;seed:number|null}[]};
  const batchId=receipt.jobs[0]?.id, createdAt=Date.now();
  const observeGraph=async(id:string,seed:number|null,batch:HistoryBatch)=>{
    const {frame,spec}=packet, path="/jobs/"+id;
    const item:ResultItem={id,frame,name:spec.id,title:spec.id,timestamp:createdAt,batch,seed,state:"queued",preview:"",settings:[spec.id,JSON.stringify(spec.params),
      tr("种子","Seed")+" "+seed].join(" · ")};
    observing.add(id);outstanding.set(id,item);
    try {
      const status=liveFrame ? await waitLiveJob(id,liveFrame,state=>{
        item.state=state.state;
        el("progress").setAttribute("value",String(Math.round(state.progress*100)));
        say(state.state==="running" ? tr("正在生成", "Generating") : tr("正在排队", "Queued"));
      }) : await awaitJob(item);
      if (!status) return;
      const output=status.workflow;
      if(!output)throw Error("服务未返回工作流结果");
      if(liveFrame && !liveFrame.current()){await releaseLive(id);return;}
      graph.output(frame.id,output.text);
      const result:ResultItem[]=[];
      for(const [index] of output.images.entries()){
        const preview=pngUrl(await (await api(path+"/preview?index="+index)).arrayBuffer());
        const [w,h]=output.images[index]!;
        result.push({...item,preview,name:output.name,title:output.name,thumbWidth:w,thumbHeight:h,graph:{output,index,mode:spec.mode}});
        if(liveFrame || output.batch_mode==="layers")break;
      }
      if(liveFrame){
        if(!liveFrame.current()){await releaseLive(id);return;}
        const previous=graphResults.get(frame.id);
        if(result[0])graphResults.set(frame.id,result[0]);else graphResults.delete(frame.id);
        if(previous)await releaseLive(previous.id);
        if(!result.length)await releaseLive(id);
        say("");
      }else{
        history.push(...result);
        if(result[0] && documentId===frame.id && historyView.followsResult(result[0]))pending=result[0];
        if(!result.length)await releaseLive(id);
        renderHistory();
        await storeResults(result);
      }
    }finally{outstanding.delete(id);observing.delete(id);controls();}
  };
  const pendingJobs=receipt.jobs.map((job,order)=>observeGraph(job.id,job.seed,{id:batchId!,order,createdAt}));
  if(liveFrame)await Promise.all(pendingJobs);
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
generate.addEventListener("click", event => {
  if (!generate.disabled) return run(() => primary(event.ctrlKey));
});
async function applyHistoryItem(selected?:ResultItem, destination?:UpscaleDestination, before?:Size) {
  if (selected?.state !== "done" || selected.frame.id !== documentId) return;
  if (selected.upscale && !destination) return;
  await storing.get(selected);
  await canvasPreview.clear();
  if(selected.graph){await applyGraphItem(selected);selected.used=true;await historyDocuments.update(selected,false);return;}
  const placement=placementFor(selected);
  const frame=placement?.frame ?? selected.frame;
  const validate=()=>{
    const doc=host.app.activeDocument;
    if (doc?.id!==frame.id || placement && historyGeometry.current(doc)!==placement.geometry)
      throw new Error(tr("画布刚刚发生变化，请重新预览后再应用。", "The canvas changed. Preview the result again before applying."));
  };
  const regionId = Number(selected.metadata?.region) || undefined;
  const targetLayer = placement?.changed ? {layerId:undefined, skip:false, layout:{top:true,allowOutsideCanvas:true,validate}} :
    !selected.upscale && !selected.bindControl && preferences.ready ? resultLayout(frame,false,false,regionId) : undefined;
  if (targetLayer?.skip) return;
  if (selected.upscale && destination) {
    const base = {source:selected.frame.id, size:selected.upscale, name:selected.name};
    const doc = host.app.activeDocument;
    const previousGeometry=destination==="current" && doc?.id===base.source ? historyGeometry.current(doc) : undefined;
    const placed = previousGeometry && (doc.width!==base.size.width || doc.height!==base.size.height)
      ? historyGeometry.upscaled(doc,base.size) : undefined;
    const target: UpscaleTarget = destination === "current"
      ? {...base, destination, before:before ?? {width:doc.width, height:doc.height},
        validate:previousGeometry ? ()=>{
          if (historyGeometry.current(doc)!==previousGeometry)
            throw new Error(tr("画布刚刚发生变化，请重新应用放大结果。", "The canvas changed. Apply the upscale again."));
          writingHistoryResize=!!placed;
        } : undefined,
        onResize:placed ? resized=>historyGeometry.saveInModal(resized,placed) : undefined}
      : {...base, destination};
    const data = await resultBytes(selected,nativePixels?"pixels":"png");
    const directory = nativePixels ? undefined : await chooseExchange(exchange);
    try {
      if (nativePixels) await writeUpscaledPixels(host, new Uint8Array(data), target);
      else await writeUpscaledPng(host, data, target, directory!);
      if (placed) historyGeometry.commit(doc,placed);
    } finally {
      writingHistoryResize=false;
      scheduleDocumentRefresh();
    }
  } else if (nativePixels) {
    const rgba = new Uint8Array(await placedHistoryBytes(selected,"pixels",placement));
    validate();
    const id = targetLayer ? await apply(host,frame,rgba,selected.name,targetLayer.layerId,undefined,undefined,targetLayer.layout)
      : await apply(host, frame, rgba, selected.name);
    selected.bindControl?.(id);
  } else {
    const directory=await chooseExchange(exchange);
    const png = await placedHistoryBytes(selected,"png",placement);
    validate();
    if (targetLayer?.layerId) throw new Error(tr("修改图层需要 Photoshop Imaging 接口","Replacing a layer requires Photoshop Imaging"));
    const id = await applyPng(host, frame, png, selected.name, directory, targetLayer?.layout);
    selected.bindControl?.(id);
  }
  selected.used=true;
  const doc=host.app.activeDocument;
  await historyDocuments.update(selected,false,doc?.id===selected.frame.id ? historyGeometry.current(doc) : undefined);
  if (pending===selected) clearResult();
  say(destination === "new" ? tr("已打开放大文档", "Opened upscaled document") :
    destination === "current" ? tr("已将放大结果应用到当前文档", "Applied upscaled result to the current document") :
    placement?.offCanvas ? tr("已写入新图层。图像在画布外，可用移动工具将其移入。",
      "Applied to a new layer outside the canvas. Use the Move tool to bring it into view.") :
    tr("已写入新图层", "Applied to a new layer"));
}
el("apply").addEventListener("click", () => run(async () => {
  const selected = pending, doc = host.app.activeDocument;
  try {
    await applyHistoryItem(selected, selected?.upscale ? "current" : undefined, doc && {width:doc.width, height:doc.height});
  } finally { renderHistory(); }
}));
el("applyNewDocument").addEventListener("click", () => run(async () => {
  try {
    if (pending?.upscale) await applyHistoryItem(pending, "new");
  } finally { renderHistory(); }
}));
async function discardHistoryItem(selected?:ResultItem){
  if (!selected || selected.frame.id !== documentId) return;
  await storing.get(selected);
  if (!selected.fromDocument && !history.some(item=>item!==selected && item.frame.id===selected.frame.id && item.id===selected.id)) {
    const r = await fetch(bridgeOrigin + "/jobs/" + selected.id, {
      method: "DELETE", headers: { "X-Photoshop-AI": "1" }
    });
    if (!r.ok && r.status !== 404) throw new Error(await r.text());
  }
  await historyDocuments.update(selected,true);
  history = history.filter(item => item !== selected);
  if (pending === selected) {
    await canvasPreview.clear();
    pending=undefined;
  }
  say("");
}
el("discard").addEventListener("click", () => run(async () => {
  const selected = pending;
  if (!selected || !await confirmHistoryDiscard()) return;
  try {
    await discardHistoryItem(selected);
  } finally {
    renderHistory();
  }
}));
const languageKey = "krita.interfaceLanguage";
function saveInterfaceLanguage() {
  try { localStorage.setItem(languageKey,lang.value); } catch { /* Keep the language for this session. */ }
}
let language = "zh";
try { if (localStorage.getItem(languageKey) === "en") language = "en"; } catch { /* Use the default. */ }
lang.setAttribute("value", language);
lang.value = language;
lang.addEventListener("change", ()=>{saveInterfaceLanguage(); labels();});
el("hostVersion").textContent = "Photoshop " + runtime.version + (nativePixels ? " · Imaging" : " · PNG");
labels();
scheduleDocumentRefresh();
document.addEventListener("pointerenter", scheduleDocumentRefresh);
if (host.action.addNotificationListener) {
  const geometryEvents=["imageSize","canvasSize","crop","trim","rotateEvent","flip"];
  Promise.resolve().then(() => host.action.addNotificationListener!(["select", "set", "make", "open", "close", "delete",
    "historyStateChanged",...geometryEvents], (event,details={})=>{
    if (!writingHistoryResize && host.app.documents.length) {
      const doc=host.app.activeDocument;
      if (geometryEvents.includes(event)) {
        const target=(details._target as {_ref?:string;_id?:number}[]|undefined);
        const id=details.documentID ?? (Array.isArray(target)?target.find(ref=>ref._ref==="document")?._id:undefined);
        if (id===undefined || doc.id===id) historyGeometry.action(doc,event,details);
      } else if (event==="historyStateChanged" || event==="select") historyGeometry.historyChanged(doc);
    }
    inputRevision++;
    scheduleDocumentRefresh();
  }))
    .catch(error => console.warn("AI Diffusion: document notifications", error));
}
async function hidePanel() {
  closePanelPopup();
  resetPanelButtons();
  await Promise.all([live.stop(),graphLive.stop(),hideCanvasPreview()]);
}
require("uxp").entrypoints?.setup({panels:{diffusion:{
  show() {
    panelDestroyed = false;
    scheduleDocumentRefresh();
    scheduleBridgeCheck(0);
    if(pending)showCanvasPreview(pending);
  },
  hide: hidePanel,
  destroy() {
    panelDestroyed = true;
    ++connectionRevision;
    clearTimeout(bridgeCheckTimer);
    return hidePanel();
  },
}}});
void connectPanel();
