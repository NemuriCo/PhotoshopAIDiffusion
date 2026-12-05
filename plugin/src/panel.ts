import { apply, inverseBounds, MaskPlan, capture, Capture, frameBounds, imagingAPI, openUpscaledPixels } from "./host.js";
import { applyPng, capturePng, chooseExchange, openUpscaledPng, PngHost } from "./png-host.js";
import { bindUpscale, inUpscale, loadUpscalers, updateUpscale, upscaleLabels, upscaleSettings, upscaleStrength } from "./upscale.js";
import { bindStyleEditor } from "./style-editor.js";
import { PickerStyle, StylePicker } from "./style-picker.js";
import { bindPrompt } from "./prompt.js";
import { ConditioningLayers, Modes } from "./conditioning.js";
import { GenerationModes, ModeStyle } from "./generation.js";
import { QueueOptions } from "./queue.js";
declare function require(name: "photoshop"): PngHost;
declare function require(name: "uxp"): {host: {version: string; uiLocale?: string}};
declare function require(name: "./zh-cn.json"): {translations: Record<string, string>};
const host = require("photoshop");
const runtime = require("uxp").host;
const translations = require("./zh-cn.json").translations;
let nativePixels = true;
try { imagingAPI(host); } catch { nativePixels = false; }
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const style = new StylePicker(controls), source = el<HTMLSelectElement>("source");
const lang = el<HTMLSelectElement>("lang");
const strength = el<HTMLElement & { value: number }>("strength");
const generate = el<HTMLButtonElement>("generate"), connect = el<HTMLButtonElement>("connect");
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
let busy = false;
type Preset = ModeStyle & PickerStyle & { checkpoint: string; sampler: string; scheduler: string; steps: number; cfg: number; edit: boolean; unblur: boolean; controls: Modes };
let presets: Preset[] = [];
let link: "untried" | "bridge" | "catalog" | "offline" | "comfyError" = "untried";
let modelCount = 0, loraCount = 0;
let exchange = "";
type ResultItem = { frame: Capture; id: string; name: string; state: string; preview: string; settings: string;
  upscale?: {width: number; height: number}; bindControl?: (id: number) => void };
let pending: ResultItem | undefined;
let history: ResultItem[] = [];
const outstanding = new Map<string,ResultItem>();
const observing = new Set<string>();
let documentId: number | undefined;
let documentWidth = 0, documentHeight = 0;
let selectionMode: "fill" | "expand" | undefined;
let documentError = "";
const say = (s: string) => { el("status").textContent = s; };
const tr = (zh: string, en: string) => lang.value === "zh" ? translations[en] || zh : en;
const generation = new GenerationModes(tr,controls);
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
}, say);

function option(menu: HTMLSelectElement, value: string, label: string) {
  const e = document.createElement("option");
  e.setAttribute("value", value); e.textContent = label; menu.appendChild(e);
}
function controls() {
  const preset = presets.find(s => s.id === style.value);
  const upscale = inUpscale();
  const canUpscale = updateUpscale(preset, tr, documentWidth, documentHeight);
  queue.refresh(documentId,lang.value,!upscale,[...outstanding.values()]);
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
  conditioning.setModes(effective?.controls,lang.value);
  if (upscale) el("generateLabel").textContent=tr("放大","Upscale");
  source.disabled = busy;
  el<HTMLInputElement>("strengthNumber").value = String(strength.value);
  el("sampling").textContent = effective ? [effective.sampler, effective.scheduler, effective.steps + tr(" 步", " steps"), "CFG " + effective.cfg].join(" · ") : "";
  const unknown = tr("待检查", "unchecked");
  const available = tr("已连接", "connected");
  const offline = tr("不可用", "unavailable");
  const bridgeState = link === "untried" ? unknown : link === "offline" ? offline : available;
  const comfyState = link === "catalog" ? available : link === "comfyError" ? offline : unknown;
  el("connection").textContent = "Bridge: " + bridgeState + " · ComfyUI: " + comfyState +
    (link === "catalog" ? "\n" + modelCount + tr(" 个模型", " models") + " · " + loraCount + " LoRA · " + presets.length + tr(" 个风格", " styles") : "");
  el("documentState").textContent = documentError || (!documentId ? tr("请打开 Photoshop 文档", "Open a Photoshop document") :
    link === "catalog" && style.value && !preset ? tr("所选风格的模型不可用", "Style checkpoint is unavailable") : "");
}
function labels() {
  upscaleLabels(tr);
  const selected = source.value;
  source.innerHTML = "";
  option(source, "canvas", tr("合成画布", "Canvas")); option(source, "layer", tr("当前图层", "Active Layer"));
  source.setAttribute("value", selected || "canvas");
  el("connect").textContent = tr("连接", "Connect");
  el("settingsToggle").title = el("workspaceSettings").textContent = tr("设置","Settings");
  el("editStyles").textContent = tr("风格预设","Style Presets");
  el("negativeLabel").textContent = tr("负面提示词","Negative Prompt");
  el<HTMLTextAreaElement>("positive").placeholder = tr("描述你想看到的内容，也可留空。", "Describe the content you want to see, or leave empty.");
  el<HTMLTextAreaElement>("negative").placeholder = tr("描述你想避免的内容。", "Describe content you want to avoid.");
  el("strengthLabel").textContent = tr("强度", "Strength");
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
function renderHistory() {
  const list = el("history");
  list.innerHTML = "";
  for (const item of history.filter(result => result.frame.id === documentId)) {
    const button = document.createElement("button");
    button.className = "history-item" + (item === pending ? " history-selected" : "");
    button.title = item.settings;
    const thumbnail = document.createElement("img");
    thumbnail.setAttribute("src", item.preview);
    thumbnail.setAttribute("alt", item.name);
    button.appendChild(thumbnail);
    button.addEventListener("click", () => {
      if (busy) return;
      pending = item;
      const preview = el<HTMLImageElement>("preview");
      preview.src = item.preview; preview.style.display = "block";
      say(item.settings); controls(); renderHistory();
    });
    list.appendChild(button);
  }
}
let documentRevision = 0;
let refreshTimer: ReturnType<typeof setTimeout>;
function scheduleDocumentRefresh() {
  const revision = ++documentRevision;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    let id: number | undefined;
    let width = 0, height = 0;
    let selection: typeof selectionMode;
    let error = "";
    try {
      if (host.app.documents.length) {
        const {frame, selected} = await frameBounds(host);
        id = frame.id;
        width = frame.docWidth; height = frame.docHeight;
        if (selected) selection = frame.width >= frame.docWidth || frame.height >= frame.docHeight ? "expand" : "fill";
      }
    } catch (e) { error = String(e); }
    if (revision !== documentRevision) return;
    documentId = id; selectionMode = selection; documentError = error;
    documentWidth = width; documentHeight = height;
    style.setDocument(id);
    conditioning.setDocument(id);
    const preview = el<HTMLImageElement>("preview");
    preview.style.display = pending && pending.preview && pending.frame.id === id ? "block" : "none";
    controls(); renderHistory();
  }, 120);
}
function watch(item: ResultItem) {
  if (observing.has(item.id)) return;
  observing.add(item.id);
  void observe(item).catch(error => say(String(error))).finally(() => { observing.delete(item.id); controls(); });
}
async function observe(item: ResultItem) {
  const path = "/jobs/" + item.id;
  for (;;) {
    const status: { state: string; progress: number; error: string } = await (await api(path)).json();
    item.state = status.state;
    if (status.state === "error" || status.state === "cancelled") {
      outstanding.delete(item.id);
      say(status.error || tr("任务已取消","Job cancelled")); return;
    }
    if (item.frame.id === documentId && status.state !== "queued")
      el("progress").setAttribute("value", String(Math.round(status.progress * 100)));
    if (status.state === "done") break;
    if (item.frame.id === documentId && status.state === "running") say(tr("正在生成", "Generating"));
    controls();
    await delay(600);
  }
  const bytes = new Uint8Array(await (await api(path + "/preview")).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const img = el<HTMLImageElement>("preview");
  item.preview = "data:image/png;base64," + btoa(binary);
  outstanding.delete(item.id);
  history.push(item);
  if (item.frame.id === documentId) {
    pending = item;
    img.src = item.preview; img.style.display = "block";
    say(item.settings);
  }
  renderHistory();
  await syncHistory();
}
async function syncHistory() {
  const known = new Set([...history.map(i => i.id), ...outstanding.keys()]);
  const {ids} = await (await api("/jobs")).json() as {ids: string[]};
  const expired = (id: string) => known.has(id) && !ids.includes(id);
  history = history.filter(item => !expired(item.id));
  for (const id of outstanding.keys()) if (expired(id)) outstanding.delete(id);
  if (pending && expired(pending.id)) clearResult();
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
  } catch (e) {
    link = "offline";
    el("preferences").style.display = "block";
    throw new Error(tr("无法连接 Bridge。请在项目目录启动 .venv\\Scripts\\python.exe -m bridge.server。", "Bridge unavailable. Start .venv\\Scripts\\python.exe -m bridge.server in the project directory.") + " " + String(e));
  }
  link = "bridge"; controls();
  say(tr("正在检查 ComfyUI 节点、模型和风格…", "Checking ComfyUI nodes, models and styles…"));
  let data: {styles: Preset[]; models: string[]; loras: string[]; upscalers: string[];
    recentStyles:string[]; recentStylesCount:number; initialStyle:PickerStyle};
  try {
    data = await (await api("/connect", "POST")).json();
    if (!("generation_modes" in data) || !data.initialStyle?.id || !Array.isArray(data.recentStyles) || !Array.isArray(data.upscalers)
        || !data.styles.every(s => s.controls?.reference && s.icon))
      throw new Error(tr("请重启项目的新版 Bridge", "Restart the updated project Bridge"));
  } catch (e) {
    link = "comfyError";
    el("preferences").style.display = "block";
    throw e;
  }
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
bindPrompt(() => { if (!inUpscale() && !generate.disabled) void run(() => submitJob()); });
bindStyleEditor(el("editStyles"), el("styleEditor"), api, tr, () => style.value, connectPanel);
bindUpscale(controls);
async function submitJob(preprocessor?: {mode: string; bind: (id: number) => void; fromRegions?: boolean}, replace = false) {
  const upscale = !preprocessor && inUpscale() ? upscaleSettings() : undefined;
  const origin = documentId!;
  const queueSettings = queue.settings(origin, !upscale && !preprocessor, [...outstanding.values()]);
  if (replace) {
    queueSettings.front = false;
    queueSettings.replace = [...outstanding.values()].filter(j => j.frame.id === origin && j.state === "queued").map(j => j.id);
  }
  const styleId = style.value || "";
  const editing = !upscale && !preprocessor && generation.editing(presets.find(p=>p.id===styleId));
  const options = generation.snapshot();
  const negative = el<HTMLTextAreaElement>("negative").value;
  const fromRegions = !!preprocessor?.fromRegions;
  const amount = fromRegions ? 1 : upscale ? upscaleStrength() : Number(strength.value) / 100;
  const wholeCanvas = !!upscale || !!preprocessor;
  const read = !fromRegions && (wholeCanvas || amount < 1 || editing);
  const layerOnly = !wholeCanvas && source.value === "layer";
  const useLayers = fromRegions || (!preprocessor && (!upscale || (upscale.refine && upscale.use_prompt)));
  if (!nativePixels && (/<layer:[^>]+>/i.test(el<HTMLTextAreaElement>("positive").value) || read || (useLayers && documentId && conditioning.hasLayers(documentId)))) await chooseExchange(exchange);
  const prompt = el<HTMLTextAreaElement>("positive").value;
  const frame = nativePixels ? await capture(host, read, layerOnly, async f => {
    const mode=options.mode==="automatic" ? (f.width>=f.docWidth || f.height>=f.docHeight?"expand":"fill") : options.mode;
    const layer=options.layer;
    const left=layer ? Math.max(0,Math.floor(layer.left)) : 0, top=layer ? Math.max(0,Math.floor(layer.top)) : 0;
    const result = await api("/context", "POST", JSON.stringify({width:f.docWidth,height:f.docHeight,plan:true,mode,editing,
      context:options.context,layer_bounds:layer?[left,top,Math.min(f.docWidth,Math.ceil(layer.right))-left,Math.min(f.docHeight,Math.ceil(layer.bottom))-top]:undefined,
      inverse_bounds:mode==="replace_background" && amount===1?inverseBounds(f):undefined,
      mask:[f.area.left,f.area.top,f.width,f.height],strength:amount}));
    return await result.json() as MaskPlan;
  }, wholeCanvas) : await capturePng(host, read, layerOnly, wholeCanvas);
  if (frame.id !== origin) throw new Error(tr("源文档已改变", "Source document changed"));
  let selection: number[] | undefined;
  if (preprocessor?.mode === "hands") {
    const current = await frameBounds(host);
    if (current.frame.id !== frame.id) throw new Error("Source document changed");
    if (current.selected) selection = [current.frame.area.left, current.frame.area.top, current.frame.width, current.frame.height];
  }
  const original=frame.selectionSize || [frame.width,frame.height];
  const mode=frame.mask ? (options.mode==="automatic" ? (original[0]!>=frame.docWidth || original[1]!>=frame.docHeight?"expand":"fill") : options.mode) : "automatic";
  const context = frame.context || frame.area;
  const attachments = useLayers ? await conditioning.capture(frame, nativePixels, fromRegions, wholeCanvas ? undefined : prompt) : [];
  const mask = frame.mask ? [frame.area.left-context.left, frame.area.top-context.top, frame.width, frame.height] : undefined;
  const metadata = JSON.stringify({ width: context.right-context.left, height: context.bottom-context.top,
    components: frame.components, encoding: frame.encoding, mask, mode, editing, custom:mode==='custom'?options.custom:undefined, selection_size:frame.selectionSize, style: styleId, prompt, upscale, ...queueSettings,
    preprocessor: fromRegions ? undefined : preprocessor?.mode, selection,
    negative, strength: amount, layers: attachments.map(a => a.meta) });
  // UXP versions without TextEncoder can still encode Unicode through URI encoding.
  const utf8 = unescape(encodeURIComponent(metadata));
  const pixelCount = frame.pixels?.length || 0;
  if (utf8.length > 65536) throw new Error(tr("提示词和图层设置超过 64 KiB", "Prompts and layer settings exceed 64 KiB"));
  const primarySize = 4 + utf8.length + pixelCount + (frame.mask?.length || 0);
  const body = new Uint8Array(primarySize + attachments.reduce((sum, a) => sum + a.bytes.length, 0));
  new DataView(body.buffer).setUint32(0, utf8.length);
  for (let i = 0; i < utf8.length; i++) body[4 + i] = utf8.charCodeAt(i);
  if (frame.pixels) body.set(frame.pixels, 4 + utf8.length);
  if (frame.mask) body.set(frame.mask, 4 + utf8.length + pixelCount);
  let offset = primarySize;
  for (const a of attachments) { body.set(a.bytes, offset); offset += a.bytes.length; }
  delete frame.pixels;
  if (frame.selectionSize) delete frame.mask;
  if (fromRegions && preprocessor) {
    const output = await (await api("/segmentation/" + (nativePixels ? "pixels" : "png"), "POST", body.buffer)).arrayBuffer();
    const name = "[Control] " + tr("分割", "Segment");
    const layer = nativePixels ? await apply(host, frame, new Uint8Array(output), name) : await applyPng(host, frame, output, name);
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
    const item = {frame,id,name,settings,state:"queued",preview:"",upscale:upscale ? {width,height} : undefined,
      bindControl:preprocessor?.bind};
    outstanding.set(id,item);
    watch(item);
  }
  say(tr("已加入队列", "Queued") + " · " + jobs.length);
  if (!preprocessor && jobs.length) style.used(styleId);
}
generate.addEventListener("click", event => run(() => submitJob(undefined, event.ctrlKey)));
el("apply").addEventListener("click", () => run(async () => {
  const selected = pending;
  if (selected?.state !== "done" || selected.frame.id !== documentId) return;
  const path = "/jobs/" + selected.id;
  const target = selected.upscale;
  if (nativePixels) {
    const rgba = new Uint8Array(await (await api(path + "/pixels")).arrayBuffer());
    if (target) await openUpscaledPixels(host, selected.frame, rgba, target.width, target.height, selected.name);
    else { const id = await apply(host, selected.frame, rgba, selected.name); selected.bindControl?.(id); }
  } else {
    await chooseExchange(exchange);
    const png = await (await api(path + "/png")).arrayBuffer();
    if (target) await openUpscaledPng(host, selected.frame, png, target.width, target.height, selected.name);
    else { const id = await applyPng(host, selected.frame, png, selected.name); selected.bindControl?.(id); }
  }
  say(target ? tr("已打开放大文档", "Opened upscaled document") : tr("已写入新图层", "Applied to a new layer"));
}));
el("discard").addEventListener("click", () => run(async () => {
  const selected = pending;
  if (!selected || selected.frame.id !== documentId) return;
  const r = await fetch("http://127.0.0.1:7823/jobs/" + selected.id, {
    method: "DELETE", headers: { "X-Photoshop-AI": "1" }
  });
  if (!r.ok && r.status !== 404) throw new Error(await r.text());
  history = history.filter(item => item !== selected);
  if (pending === selected) clearResult();
  renderHistory(); say("");
}));
strength.addEventListener("input", controls);
el("strengthNumber").addEventListener("change", () => {
  const value = Number(el<HTMLInputElement>("strengthNumber").value);
  if (Number.isInteger(value) && value >= 1 && value <= 100) strength.value = value;
  controls();
});
strength.addEventListener("change", controls);
lang.setAttribute("value", "zh");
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
