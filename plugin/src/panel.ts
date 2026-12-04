import { apply, Bounds, capture, Capture, imagingAPI } from "./host";
import { applyPng, capturePng, chooseExchange, PngHost } from "./png-host";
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
let pending: { frame: Capture; id: string; name: string; done: boolean } | undefined;
const say = (s: string) => { el("status").textContent = s; };
const tr = (zh: string, en: string) => lang.value === "zh" ? translations[en] || zh : en;

function option(menu: HTMLSelectElement, value: string, label: string) {
  const e = document.createElement("option");
  e.setAttribute("value", value); e.textContent = label; menu.appendChild(e);
}
function controls() {
  generate.disabled = busy || !style.value || !!pending;
  connect.disabled = busy;
  el("result").hidden = !pending;
  el<HTMLButtonElement>("apply").disabled = busy || !pending?.done;
  el<HTMLButtonElement>("discard").disabled = busy;
  el<HTMLButtonElement>("apply").textContent = tr("应用到新图层", "Apply to New Layer");
  el("discard").textContent = tr("丢弃", "Discard");
  el("generate").textContent = Number(strength.value) < 100 ? tr("优化", "Refine") : tr("生成", "Generate");
  source.disabled = busy;
  el("percent").textContent = strength.value + "%";
}
function labels() {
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
  const preview = el<HTMLImageElement>("preview"); preview.hidden = true; preview.removeAttribute("src");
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
  pending.done = true;
  say(tr("生成完成，可以应用到原文档。", "Ready to apply to the source document."));
  const bytes = new Uint8Array(await (await api(path + "/preview")).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const img = el<HTMLImageElement>("preview");
  img.src = "data:image/png;base64," + btoa(binary); img.hidden = false;
}

connect.onclick = () => run(async () => {
  if (pending) { await observe(); return; }
  if (!nativePixels) {
    const {exchange} = await (await api("/health")).json();
    say(tr("请选择项目交换目录 ", "Select the project exchange directory ") + exchange);
    await chooseExchange(exchange);
  }
  const old = style.value;
  style.innerHTML = "";
  say(tr("正在检查 ComfyUI 节点、模型和风格…", "Checking ComfyUI nodes, models and styles…"));
  const data: { styles: { id: string; name: string }[]; models: string[] } = await (await api("/connect", "POST")).json();
  for (const s of data.styles) option(style, s.id, s.name);
  if (data.styles.length) style.setAttribute("value", data.styles.some(s => s.id === old) ? old : data.styles[0]!.id);
  say(data.styles.length ? tr("已连接", "Connected") : tr("当前模型没有匹配的风格", "No style matches the installed models"));
});
generate.onclick = () => run(async () => {
  const amount = Number(strength.value) / 100;
  const prompt = el<HTMLTextAreaElement>("positive").value;
  const frame = nativePixels ? await capture(host, amount < 1, source.value === "layer", async f => {
    const result = await api("/context", "POST", JSON.stringify({width: f.docWidth, height: f.docHeight,
      mask: [f.area.left, f.area.top, f.width, f.height], strength: amount}));
    return await result.json() as Bounds;
  }) : await capturePng(host, amount < 1, source.value === "layer");
  let mode = el<HTMLSelectElement>("mode").value;
  if (!frame.mask && mode !== "automatic") throw new Error(tr("此模式需要选区", "This mode requires a selection"));
  if (frame.mask && mode === "automatic") {
    mode = frame.width >= frame.docWidth || frame.height >= frame.docHeight ? "expand" : "fill";
  }
  const context = frame.context || frame.area;
  const mask = frame.mask ? [frame.area.left-context.left, frame.area.top-context.top, frame.width, frame.height] : undefined;
  const metadata = JSON.stringify({ width: context.right-context.left, height: context.bottom-context.top,
    components: frame.components, encoding: frame.encoding, mask, mode, style: style.value, prompt,
    negative: el<HTMLTextAreaElement>("negative").value, strength: amount });
  // UXP versions without TextEncoder can still encode Unicode through URI encoding.
  const utf8 = unescape(encodeURIComponent(metadata));
  const pixelCount = frame.pixels?.length || 0;
  const body = new Uint8Array(4 + utf8.length + pixelCount + (frame.mask?.length || 0));
  new DataView(body.buffer).setUint32(0, utf8.length);
  for (let i = 0; i < utf8.length; i++) body[4 + i] = utf8.charCodeAt(i);
  if (frame.pixels) body.set(frame.pixels, 4 + utf8.length);
  if (frame.mask) body.set(frame.mask, 4 + utf8.length + pixelCount);
  delete frame.pixels;
  const { id } = await (await api("/jobs", "POST", body.buffer)).json();
  pending = { frame, id, name: "AI · " + (prompt.slice(0, 72) || "Generation"), done: false };
  await observe();
});
el("apply").onclick = () => run(async () => {
  if (!pending?.done) return;
  const path = "/jobs/" + pending.id;
  if (nativePixels) {
    const rgba = new Uint8Array(await (await api(path + "/pixels")).arrayBuffer());
    await apply(host, pending.frame, rgba, pending.name);
  } else {
    const png = await (await api(path + "/png")).arrayBuffer();
    await applyPng(host, pending.frame, png, pending.name);
  }
  clearResult(); say(tr("已写入新图层", "Applied to a new layer"));
  await api(path, "DELETE");
});
el("discard").onclick = () => run(async () => {
  if (!pending) return;
  const r = await fetch("http://127.0.0.1:7823/jobs/" + pending.id, {
    method: "DELETE", headers: { "X-Photoshop-AI": "1" }
  });
  if (!r.ok && r.status !== 404) throw new Error(await r.text());
  clearResult(); say("");
});
strength.addEventListener("input", controls);
strength.addEventListener("change", controls);
lang.setAttribute("value", (runtime.uiLocale || navigator.language || "").startsWith("zh") ? "zh" : "en");
lang.onchange = labels;
el("version").textContent = "Photoshop " + runtime.version + (nativePixels ? " · Imaging" : " · PNG");
labels();
