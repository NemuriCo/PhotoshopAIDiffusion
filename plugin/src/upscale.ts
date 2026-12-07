import type {Size, UpscaleDestination} from "./host.js";
import {PopupMenu} from "./popup-menu.js";

type Translator = (zh: string, en: string) => string;
type StyleCapability = {edit: boolean; unblur: boolean};
const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => get<HTMLInputElement>(id);
const select = (id: string) => get<HTMLSelectElement>(id);
const workspaces = [
  ["chooseGeneration","generation","生成","Generate"],
  ["chooseUpscale","upscale","放大","Upscale"],
  ["chooseLive","live","实时","Live"],
  ["chooseAnimation","animation","动画","Animation"],
  ["chooseGraph","custom","节点","Graph"],
] as const;
function selectedValue(menu: HTMLSelectElement) {
  // Photoshop can display the default option before the native control exposes its value.
  return menu.value || menu.selectedOptions?.[0]?.getAttribute("value") || menu.getAttribute("value") || "";
}

function choices(id: string, entries: [string, string][], fallback: string) {
  const menu = select(id), old = selectedValue(menu);
  const value = entries.some(([value]) => value === old) ? old : fallback;
  menu.innerHTML = "";
  for (const [key, label] of entries) {
    const option = document.createElement("option");
    option.setAttribute("value", key);
    if (key === value) option.setAttribute("selected", "");
    option.textContent = label;
    menu.appendChild(option);
  }
  menu.setAttribute("value", value);
}
export function upscaleLabels(tr: Translator) {
  get("workspace").title = tr("切换工作区","Switch between workspaces: image generation, upscaling, live preview and animation.");
  get("workspaceMenu").setAttribute("aria-label",tr("工作区","Workspace"));
  for (const [id,,zh,en] of workspaces) {
    get(id+"Label").textContent=tr(zh,en);
    get(id).setAttribute("aria-label",tr(zh,en));
  }
  get("upscaleDestinations").setAttribute("aria-label", tr("放大结果去向", "Upscale destination"));
  get("upscaleCurrentLabel").textContent = destinationLabel(tr, "current");
  get("upscaleNewLabel").textContent = destinationLabel(tr, "new");
  choices("overlapMode", [["auto", tr("自动", "Automatic")], ["custom", tr("自定义", "Custom")]], "auto");
  for (const [id, zh, en] of [
    ["scaleLabel", "倍率", "Scale"], ["refineLabel", "细化放大后的图像", "Refine upscaled image"],
    ["detailLabel", "强度", "Strength"], ["guidanceLabel", "图像引导", "Image guidance"],
    ["overlapLabel", "分块重叠", "Tile Overlap"], ["usePromptLabel", "使用提示词", "Use Prompt"]
  ] as const) get(id).textContent = tr(zh, en);
}
export function loadUpscalers(names: string[], tr: Translator, preferred?:string) {
  const labels: Record<string,string> = {"4x_NMKD-Superscale-SP_178000_G.pth":"Default",
    "OmniSR_X4_DIV2K.safetensors":"Fast","HAT_SRx4_ImageNet-pretrain.pth":"Quality","Real_HAT_GAN_sharper.pth":"Sharp"};
  choices("upscaler", names.length ? names.map(name => [name, labels[name] ? labels[name] + " (" + name.replace(/\.(pth|safetensors)$/, "") + ")" : name]) : [["", tr("无放大模型", "No upscale models")]], preferred && names.includes(preferred) ? preferred : names[0] || "");
}
export const inUpscale = () => select("workspace").value === "upscale";
export const upscaleDestination = (): UpscaleDestination => input("upscaleCurrent").checked ? "current" : "new";
export function destinationLabel(tr: Translator, destination: UpscaleDestination) {
  return destination === "current" ? tr("应用到当前文档", "Apply to Current Document") : tr("打开为新文档", "Open as New Document");
}
export function upscaleSizeNotice(tr: Translator, from: Size, to: Size) {
  return from.width === to.width && from.height === to.height
    ? tr("在当前文档中添加放大结果图层。", "Add the upscaled result as a layer in the current document.")
    : tr("当前文档将从 {from} 调整为 {to}。", "The current document will resize from {from} to {to}.")
        .replace("{from}", from.width + " × " + from.height).replace("{to}", to.width + " × " + to.height);
}
export function upscaleSettings() {
  return {model: selectedValue(select("upscaler")), factor: Number(input("factor").value),
    refine: input("refineUpscale").checked, overlap: selectedValue(select("overlapMode")) === "custom" ? Number(input("overlap").value) : -1,
    guidance: Number(input("guidance").value) / 100, use_prompt: input("usePrompt").checked};
}
export const upscaleStrength = () => Number(input("upStrength").value) / 100;
export function updateUpscale(preset: StyleCapability | undefined, tr: Translator, width: number, height: number) {
  const active = inUpscale(), settings = upscaleSettings(), tiled = active && settings.refine;
  const slot = get(tiled ? "tileStyleSlot" : "mainStyleSlot"), styleRow = get("styleRow");
  if (styleRow.parentElement !== slot) slot.appendChild(styleRow);
  const gear=get("settingsToggleFace"), gearSlot=active && !tiled ? get("toolbar") : styleRow;
  if (gear.parentElement!==gearSlot) gearSlot.appendChild(gear);
  get("mainStyleSlot").style.display = active ? "none" : "flex";
  get("generateIcon").style.display = active ? "none" : "block";
  for (const [id, visible, display] of [
    ["upscaleOptions", active, "flex"], ["upscaler", active, "flex"], ["tileOptions", tiled, "flex"],
    ["styleRow", !active || tiled, "flex"], ["sampling", !active || tiled, "block"],
    ["prompts", !active || (tiled && settings.use_prompt), "block"], ["strengthRow", !active || (tiled && settings.use_prompt), "flex"],
    ["strength", !active, "flex"], ["strengthValue", !active, "flex"],
    ["sourceRow", !active, "flex"]
  ] as const) get(id).style.display = visible ? display : "none";
  input("upStrength").disabled = !!preset?.edit;
  input("guidance").disabled = !preset?.unblur || !!preset?.edit;
  input("overlap").disabled = selectedValue(select("overlapMode")) !== "custom";
  get("upStrengthValue").textContent = preset?.edit ? "100%" : input("upStrength").value + "%";
  get("guidanceValue").textContent = input("guidance").disabled ? "—" : input("guidance").value + "%";
  // Match Python round() used by the upstream Extent, including half-pixel ties.
  function dimension(n: number) {
    const value = n * settings.factor, whole = Math.floor(value);
    return value - whole === .5 ? whole + whole % 2 : Math.round(value);
  }
  const w = dimension(width), h = dimension(height);
  const valid = settings.factor >= 1 && settings.factor <= 4 && w*h <= 32*1024*1024;
  get("targetSize").textContent = !width ? "" : valid ? upscaleDestination() === "current"
    ? upscaleSizeNotice(tr, {width, height}, {width:w, height:h})
    : tr("目标尺寸", "Target size") + " · " + w + " × " + h :
    tr("请使用 1–4 倍，输出最多 32 Mi 像素", "Use 1–4× with at most 32 Mi pixels");
  return valid && (!!settings.model || (settings.refine && settings.factor === 1)) && (!settings.refine || !!preset);
}
export function bindUpscale(changed: () => void, workspaceChanged: () => void) {
  const trigger=input("workspace");
  const menu=new PopupMenu(trigger,get("workspaceMenu"),{anchor:get("workspaceFace"),minWidth:142});
  for (const [id,value] of workspaces) {
    const item=get(id);
    item.setAttribute("aria-selected",String((trigger.value || "generation")===value));
    item.addEventListener("click", () => {
      input("workspace").value = value;
      get("workspaceIcon").setAttribute("src","assets/workspace-" + (value === "upscale" ? "upscaling" : value) + "-dark.png");
      for (const [option,key] of workspaces) get(option).setAttribute("aria-selected",String(key===value));
      menu.close(true); changed();
      workspaceChanged();
    });
  }
  for (const id of ["workspace", "upscaler", "upscaleCurrent", "upscaleNew", "refineUpscale", "upStrength", "guidance", "overlapMode", "usePrompt"])
    get(id).addEventListener("change", changed);
  for (const id of ["upStrength", "guidance"]) get(id).addEventListener("input", changed);
  input("factor").addEventListener("input", () => {
    get("scaleSlider").setAttribute("value", input("factor").value); changed();
  });
  const slider = input("scaleSlider");
  const sync = () => { input("factor").value = String(slider.value); changed(); };
  slider.addEventListener("input", sync);
  slider.addEventListener("change", sync);
}
