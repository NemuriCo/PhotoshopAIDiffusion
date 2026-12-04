import { apply, Bounds, capture, Capture, frameBounds, imagingAPI, openUpscaledPixels } from "./host.js";
import { applyPng, capturePng, chooseExchange, openUpscaledPng, PngHost } from "./png-host.js";
import { bindUpscale, inUpscale, loadUpscalers, updateUpscale, upscaleLabels, upscaleSettings, upscaleStrength } from "./upscale.js";
import { bindStyleEditor } from "./style-editor.js";
import { ConditioningLayers, Modes } from "./conditioning.js";
declare function require(name: "photoshop"): PngHost;
declare function require(name: "uxp"): {host: {version: string; uiLocale?: string}};
declare function require(name: "./zh-cn.json"): {translations: Record<string, string>};
const host = require("photoshop");
const runtime = require("uxp").host;
const translations = require("./zh-cn.json").translations;
let nativePixels = true;
try { imagingAPI(host); } catch { nativePixels = false; }
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const style = el<HTMLSelectElement>("style"), source = el<HTMLSelectElement>("source");
const lang = el<HTMLSelectElement>("lang");
const strength = el<HTMLElement & { value: number }>("strength");
const generate = el<HTMLButtonElement>("generate"), connect = el<HTMLButtonElement>("connect");
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
let busy = false;
type Preset = { id: string; name: string; checkpoint: string; sampler: string; scheduler: string; steps: number; cfg: number; edit: boolean; unblur: boolean; controls: Modes };
let presets: Preset[] = [];
let link: "untried" | "bridge" | "catalog" | "offline" | "comfyError" = "untried";
let modelCount = 0, loraCount = 0;
let exchange = "";
type ResultItem = { frame: Capture; id: string; name: string; done: boolean; preview: string; settings: string;
  upscale?: {width: number; height: number}; bindControl?: (id: number) => void };
let pending: ResultItem | undefined;
let history: ResultItem[] = [];
let documentId: number | undefined;
let documentWidth = 0, documentHeight = 0;
let selectionMode: "fill" | "expand" | undefined;
let documentError = "";
const say = (s: string) => { el("status").textContent = s; };
const tr = (zh: string, en: string) => lang.value === "zh" ? translations[en] || zh : en;
const conditioning = new ConditioningLayers(host, tr, (docId, mode, bind, fromRegions) => {
  void run(async () => {
    if (pending && !pending.done) throw new Error(tr("请先完成当前任务", "A job is still in progress"));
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
  conditioning.setModes(preset?.controls, lang.value);
  const upscale = inUpscale();
  const canUpscale = updateUpscale(preset, tr, documentWidth, documentHeight);
  generate.disabled = busy || link !== "catalog" || (upscale ? !canUpscale : !preset) || !documentId || !!documentError || (!!pending && !pending.done);
  connect.disabled = busy;
  el("result").style.display = pending?.frame.id === documentId && pending ? "flex" : "none";
  el<HTMLButtonElement>("apply").disabled = busy || !pending?.done;
  el<HTMLButtonElement>("discard").disabled = busy;
  el<HTMLButtonElement>("apply").textContent = pending?.upscale ? tr("打开为新文档", "Open as New Document") : tr("应用到新图层", "Apply to New Layer");
  el("discard").textContent = tr("丢弃", "Discard");
  const mode = el<HTMLSelectElement>("mode");
  const refine = Number(strength.value) < 100;
  const showModes = !upscale && !!selectionMode && !refine;
  mode.style.display = showModes ? "flex" : "none";
  const selectedMode = mode.value || "automatic";
  const activeMode = selectedMode === "automatic" ? selectionMode : selectedMode;
  el("generate").textContent = upscale ? tr("放大", "Upscale") : refine ? tr("优化", "Refine") : !showModes ? tr("生成", "Generate") :
    activeMode === "fill" ? tr("填充", "Fill") : activeMode === "expand" ? tr("扩图", "Expand") :
    activeMode === "add_object" ? tr("添加内容", "Add Content") :
    activeMode === "remove_object" ? tr("移除内容", "Remove Content") : tr("替换背景", "Replace Background");
  source.disabled = busy;
  el("percent").textContent = strength.value + "%";
  el("sampling").textContent = preset ? [preset.sampler, preset.scheduler, preset.steps + tr(" 步", " steps"), "CFG " + preset.cfg].join(" · ") : "";
  const unknown = tr("待检查", "unchecked");
  const available = tr("已连接", "connected");
  const offline = tr("不可用", "unavailable");
  const bridgeState = link === "untried" ? unknown : link === "offline" ? offline : available;
  const comfyState = link === "catalog" ? available : link === "comfyError" ? offline : unknown;
  el("connection").textContent = "Bridge: " + bridgeState + " · ComfyUI: " + comfyState +
    (link === "catalog" ? "\n" + modelCount + tr(" 个模型", " models") + " · " + loraCount + " LoRA · " + presets.length + tr(" 个风格", " styles") : "");
  el("documentState").textContent = documentError || (documentId ? "" : tr("请打开 Photoshop 文档", "Open a Photoshop document"));
}
function labels() {
  upscaleLabels(tr);
  const selected = source.value;
  source.innerHTML = "";
  option(source, "canvas", tr("合成画布", "Canvas")); option(source, "layer", tr("当前图层", "Active Layer"));
  source.setAttribute("value", selected || "canvas");
  const mode = el<HTMLSelectElement>("mode"), previous = mode.value;
  mode.innerHTML = "";
  for (const [id, zh, en] of [
    ["automatic", "自动", "Automatic"], ["fill", "填充", "Fill"], ["expand", "扩图", "Expand"],
    ["add_object", "添加内容", "Add Content"], ["remove_object", "移除内容", "Remove Content"],
    ["replace_background", "替换背景", "Replace Background"]
  ] as const) option(mode, id, tr(zh, en));
  mode.setAttribute("value", previous || "automatic");
  el("connect").textContent = tr("连接", "Connect");
  el<HTMLTextAreaElement>("positive").placeholder = tr("正向提示词", "Positive prompt");
  el<HTMLTextAreaElement>("negative").placeholder = tr("负向提示词", "Negative Prompt");
  el("strengthLabel").textContent = tr("强度", "Strength");
  if (!presets.length) {
    style.innerHTML = "";
    option(style, "", link === "catalog" ? tr("没有匹配的风格", "No matching styles") : tr("连接后读取风格", "Connect to load styles"));
    style.disabled = true;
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
      if (busy || (pending && !pending.done)) return;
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
    conditioning.setDocument(id);
    const preview = el<HTMLImageElement>("preview");
    preview.style.display = pending && pending.preview && pending.frame.id === id ? "block" : "none";
    controls(); renderHistory();
  }, 120);
}
async function observe() {
  if (!pending) return;
  const path = "/jobs/" + pending.id;
  for (;;) {
    const status: { state: string; progress: number; error: string } = await (await api(path)).json();
    if (status.state === "error") {
      await api(path, "DELETE"); clearResult(); throw new Error(status.error);
    }
    el("progress").setAttribute("value", String(Math.round(status.progress * 100)));
    if (status.state === "done") break;
    say(status.state === "queued" ? tr("排队中", "Queued") : tr("正在生成", "Generating"));
    await delay(600);
  }
  say(pending.upscale ? tr("放大完成，可打开为新文档。", "Upscale ready to open as a new document.") :
    tr("生成完成，可以应用到原文档。", "Ready to apply to the source document."));
  const bytes = new Uint8Array(await (await api(path + "/preview")).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const img = el<HTMLImageElement>("preview");
  pending.preview = "data:image/png;base64," + btoa(binary);
  img.src = pending.preview; img.style.display = "block";
  pending.done = true;
  if (!history.some(item => item.id === pending!.id)) history.push(pending);
  renderHistory();
  await syncHistory();
}
async function syncHistory() {
  const {ids} = await (await api("/jobs")).json() as {ids: string[]};
  history = history.filter(item => ids.includes(item.id));
  if (pending?.done && !ids.includes(pending.id)) clearResult();
  renderHistory();
}

function connectPanel(preferred?: string) { return run(async () => {
  if (pending && !pending.done) { await observe(); return; }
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
    throw new Error(tr("无法连接 Bridge。请在项目目录启动 .venv\\Scripts\\python.exe -m bridge.server。", "Bridge unavailable. Start .venv\\Scripts\\python.exe -m bridge.server in the project directory.") + " " + String(e));
  }
  link = "bridge"; controls();
  say(tr("正在检查 ComfyUI 节点、模型和风格…", "Checking ComfyUI nodes, models and styles…"));
  let data: {styles: Preset[]; models: string[]; loras: string[]; upscalers: string[]};
  try {
    data = await (await api("/connect", "POST")).json();
    if (!Array.isArray(data.upscalers) || !data.styles.every(s => s.controls?.reference))
      throw new Error(tr("请重启项目的新版 Bridge", "Restart the updated project Bridge"));
  } catch (e) {
    link = "comfyError";
    throw e;
  }
  link = "catalog"; presets = data.styles; modelCount = data.models.length; loraCount = data.loras.length;
  loadUpscalers(data.upscalers, tr);
  style.innerHTML = "";
  for (const s of presets) option(style, s.id, s.name);
  if (presets.length) style.setAttribute("value", presets.some(s => s.id === old) ? old : presets[0]!.id);
  style.disabled = !presets.length;
  labels();
  await syncHistory();
  say(presets.length ? tr("已连接", "Connected") : tr("当前模型没有匹配的风格", "No style matches the installed models"));
}); }
connect.addEventListener("click", () => connectPanel());
bindStyleEditor(el("editStyles"), el("styleEditor"), api, tr, () => style.value, connectPanel);
style.addEventListener("change", controls);
bindUpscale(controls);
async function submitJob(preprocessor?: {mode: string; bind: (id: number) => void; fromRegions?: boolean}) {
  const upscale = !preprocessor && inUpscale() ? upscaleSettings() : undefined;
  const fromRegions = !!preprocessor?.fromRegions;
  const amount = fromRegions ? 1 : upscale ? upscaleStrength() : Number(strength.value) / 100;
  const wholeCanvas = !!upscale || !!preprocessor;
  const read = !fromRegions && (wholeCanvas || amount < 1);
  const layerOnly = !wholeCanvas && source.value === "layer";
  const useLayers = fromRegions || (!preprocessor && (!upscale || (upscale.refine && upscale.use_prompt)));
  if (!nativePixels && (read || (useLayers && documentId && conditioning.hasLayers(documentId)))) await chooseExchange(exchange);
  const prompt = el<HTMLTextAreaElement>("positive").value;
  const frame = nativePixels ? await capture(host, read, layerOnly, async f => {
    const result = await api("/context", "POST", JSON.stringify({width: f.docWidth, height: f.docHeight,
      mask: [f.area.left, f.area.top, f.width, f.height], strength: amount}));
    return await result.json() as Bounds;
  }, wholeCanvas) : await capturePng(host, read, layerOnly, wholeCanvas);
  let selection: number[] | undefined;
  if (preprocessor?.mode === "hands") {
    const current = await frameBounds(host);
    if (current.frame.id !== frame.id) throw new Error("Source document changed");
    if (current.selected) selection = [current.frame.area.left, current.frame.area.top, current.frame.width, current.frame.height];
  }
  let mode = frame.mask && amount === 1 ? el<HTMLSelectElement>("mode").value || "automatic" : "automatic";
  if (frame.mask && mode === "automatic") {
    mode = frame.width >= frame.docWidth || frame.height >= frame.docHeight ? "expand" : "fill";
  }
  const context = frame.context || frame.area;
  const attachments = useLayers ? await conditioning.capture(frame, nativePixels, fromRegions) : [];
  const mask = frame.mask ? [frame.area.left-context.left, frame.area.top-context.top, frame.width, frame.height] : undefined;
  const metadata = JSON.stringify({ width: context.right-context.left, height: context.bottom-context.top,
    components: frame.components, encoding: frame.encoding, mask, mode, style: style.value || "", prompt, upscale,
    preprocessor: fromRegions ? undefined : preprocessor?.mode, selection,
    negative: el<HTMLTextAreaElement>("negative").value, strength: amount, layers: attachments.map(a => a.meta) });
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
  if (fromRegions && preprocessor) {
    const output = await (await api("/segmentation/" + (nativePixels ? "pixels" : "png"), "POST", body.buffer)).arrayBuffer();
    const name = "[Control] " + tr("分割", "Segment");
    const layer = nativePixels ? await apply(host, frame, new Uint8Array(output), name) : await applyPng(host, frame, output, name);
    preprocessor.bind(layer); say(tr("已从区域建立分割图层", "Created segmentation layer from regions")); return;
  }
  const { id, width, height } = await (await api("/jobs", "POST", body.buffer)).json();
  clearResult();
  const settings = upscale ? [tr("放大", "Upscale"), upscale.model, upscale.factor + "×", width + "×" + height].join(" · ") :
    [style.value, prompt, mode, amount * 100 + "%", frame.width + "×" + frame.height].join(" · ");
  pending = { frame, id, name: upscale ? "Upscale " + upscale.factor + "×" : "AI · " + (prompt.slice(0, 72) || "Generation"),
    done: false, preview: "", settings, upscale: upscale ? {width, height} : undefined, bindControl: preprocessor?.bind };
  if (preprocessor) {
    pending.name = "[Control] " + preprocessor.mode;
    pending.settings = pending.name + " · " + frame.width + "×" + frame.height;
  }
  await observe();
}
generate.addEventListener("click", () => run(() => submitJob()));
el("apply").addEventListener("click", () => run(async () => {
  if (!pending?.done) return;
  const path = "/jobs/" + pending.id;
  const target = pending.upscale;
  if (nativePixels) {
    const rgba = new Uint8Array(await (await api(path + "/pixels")).arrayBuffer());
    if (target) await openUpscaledPixels(host, pending.frame, rgba, target.width, target.height, pending.name);
    else { const id = await apply(host, pending.frame, rgba, pending.name); pending.bindControl?.(id); }
  } else {
    await chooseExchange(exchange);
    const png = await (await api(path + "/png")).arrayBuffer();
    if (target) await openUpscaledPng(host, pending.frame, png, target.width, target.height, pending.name);
    else { const id = await applyPng(host, pending.frame, png, pending.name); pending.bindControl?.(id); }
  }
  say(target ? tr("已打开放大文档", "Opened upscaled document") : tr("已写入新图层", "Applied to a new layer"));
}));
el("discard").addEventListener("click", () => run(async () => {
  if (!pending) return;
  const r = await fetch("http://127.0.0.1:7823/jobs/" + pending.id, {
    method: "DELETE", headers: { "X-Photoshop-AI": "1" }
  });
  if (!r.ok && r.status !== 404) throw new Error(await r.text());
  history = history.filter(item => item.id !== pending!.id);
  clearResult(); renderHistory(); say("");
}));
strength.addEventListener("input", controls);
strength.addEventListener("change", controls);
el("mode").addEventListener("change", controls);
lang.setAttribute("value", (runtime.uiLocale || navigator.language || "").startsWith("zh") ? "zh" : "en");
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
