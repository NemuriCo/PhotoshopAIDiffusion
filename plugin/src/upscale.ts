type Translator = (zh: string, en: string) => string;
type StyleCapability = {edit: boolean; unblur: boolean};
const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => get<HTMLInputElement>(id);
const select = (id: string) => get<HTMLSelectElement>(id);

function choices(id: string, entries: [string, string][], fallback: string) {
  const menu = select(id), old = menu.value;
  menu.innerHTML = "";
  for (const [value, label] of entries) {
    const option = document.createElement("option");
    option.setAttribute("value", value); option.textContent = label; menu.appendChild(option);
  }
  menu.setAttribute("value", entries.some(([value]) => value === old) ? old : fallback);
}
export function upscaleLabels(tr: Translator) {
  choices("workspace", [["generation", tr("生成", "Generation")], ["upscale", tr("放大", "Upscaling")]], "generation");
  choices("overlapMode", [["auto", tr("自动", "Automatic")], ["custom", tr("自定义", "Custom")]], "auto");
  for (const [id, zh, en] of [
    ["scaleLabel", "倍率", "Scale"], ["refineLabel", "细化放大后的图像", "Refine upscaled image"],
    ["detailLabel", "强度", "Strength"], ["guidanceLabel", "图像引导", "Image guidance"],
    ["overlapLabel", "分块重叠", "Tile Overlap"], ["usePromptLabel", "使用提示词", "Use Prompt"]
  ] as const) get(id).textContent = tr(zh, en);
}
export function loadUpscalers(names: string[], tr: Translator) {
  choices("upscaler", names.length ? names.map(name => [name, name]) : [["", tr("无放大模型", "No upscale models")]], names[0] || "");
}
export const inUpscale = () => select("workspace").value === "upscale";
export function upscaleSettings() {
  return {model: select("upscaler").value, factor: Number(input("factor").value),
    refine: input("refineUpscale").checked, overlap: select("overlapMode").value === "custom" ? Number(input("overlap").value) : -1,
    guidance: Number(input("guidance").value) / 100, use_prompt: input("usePrompt").checked};
}
export const upscaleStrength = () => Number(input("upStrength").value) / 100;
export function updateUpscale(preset: StyleCapability | undefined, tr: Translator, width: number, height: number) {
  const active = inUpscale(), settings = upscaleSettings(), tiled = active && settings.refine;
  for (const [id, visible, display] of [
    ["upscaleOptions", active, "flex"], ["upscaler", active, "flex"], ["tileOptions", tiled, "flex"],
    ["styleRow", !active || tiled, "flex"], ["sampling", !active || tiled, "block"],
    ["prompts", !active || (tiled && settings.use_prompt), "block"], ["strengthRow", !active, "flex"],
    ["sourceRow", !active, "flex"]
  ] as const) get(id).style.display = visible ? display : "none";
  input("upStrength").disabled = !!preset?.edit;
  input("guidance").disabled = !preset?.unblur || !!preset?.edit;
  input("overlap").disabled = select("overlapMode").value !== "custom";
  get("upStrengthValue").textContent = preset?.edit ? "100%" : input("upStrength").value + "%";
  get("guidanceValue").textContent = input("guidance").disabled ? "—" : input("guidance").value + "%";
  // Match Python round() used by the upstream Extent, including half-pixel ties.
  function dimension(n: number) {
    const value = n * settings.factor, whole = Math.floor(value);
    return value - whole === .5 ? whole + whole % 2 : Math.round(value);
  }
  const w = dimension(width), h = dimension(height);
  const valid = settings.factor >= 1 && settings.factor <= 4 && w*h <= 32*1024*1024;
  get("targetSize").textContent = !width ? "" : valid ? tr("目标尺寸", "Target size") + " · " + w + " × " + h :
    tr("请使用 1–4 倍，输出最多 32 Mi 像素", "Use 1–4× with at most 32 Mi pixels");
  return valid && (!!settings.model || (settings.refine && settings.factor === 1)) && (!settings.refine || !!preset);
}
export function bindUpscale(changed: () => void) {
  for (const id of ["workspace", "upscaler", "refineUpscale", "upStrength", "guidance", "overlapMode", "usePrompt"])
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
