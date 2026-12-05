import { Bounds, Capture, imagingAPI, Layer, unpackPixels } from "./host.js";
import { PngHost, readLayerPng } from "./png-host.js";

type Translate = (zh: string, en: string) => string;
type Spec = {label: string; supported: boolean; reference: boolean; preprocessor: boolean; reason: string; presets: [number, number, number][]};
export type Modes = Record<string, Spec>;
type Region = {layer: number; prompt: string; weight: number};
type Control = {layer: number; mode: string; region?: Region; preset: number; custom: boolean;
  strength: number; start: number; end: number};
type Bindings = {regions: Region[]; controls: Control[]};
type StackItem = {layer: Layer; path: number[]; name: string};
type Attachment = {meta: Record<string, unknown>; bytes: Uint8Array};

function stack(layers: Layer[], prefix: number[] = []): StackItem[] {
  const entries: StackItem[] = [];
  // Photoshop exposes siblings top first. Keep that order for the picker.
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!, path = [...prefix, i];
    entries.push({layer, path, name: "  ".repeat(prefix.length) + layer.name});
    if (layer.kind === "group" && layer.layers) entries.push(...stack(layer.layers, path));
  }
  return entries;
}
function intersection(a: Bounds, b: Bounds) {
  return {left: Math.ceil(Math.max(a.left, b.left)), top: Math.ceil(Math.max(a.top, b.top)),
    right: Math.floor(Math.min(a.right, b.right)), bottom: Math.floor(Math.min(a.bottom, b.bottom))};
}
function hasArea(b: Bounds) { return b.right > b.left && b.bottom > b.top; }

export class ConditioningLayers {
  private documents = new Map<number, Bindings>();
  private editDocuments = new Map<number, Bindings>();
  private editing = false;
  private get activeDocuments() { return this.editing ? this.editDocuments : this.documents; }
  private id?: number;
  private entries: StackItem[] = [];
  private signature = "";
  private modes: Modes = {};
  private locale = "";
  constructor(private host: PngHost, private tr: Translate,
    private preprocess: (docId: number, mode: string, bind: (id: number) => void, fromRegions?: boolean) => void,
    private report: (message: string) => void, createLayerForRegion = () => false) {
    const createRegion = async () => {
      const bound = this.bindings(), id = this.id;
      if (!bound || id === undefined) return;
      try {
        const layer = await this.host.core.executeAsModal(async () => {
          const doc = this.host.app.activeDocument;
          if (doc.id !== id) throw new Error("Source document changed");
          return doc.createLayer({name: this.tr("区域", "Region") + " " + (bound.regions.length + 1)});
        }, {commandName: this.tr("新建区域图层", "New region layer")});
        bound.regions.push({layer:layer.id, prompt:"", weight:1});
        this.setDocument(id); this.draw();
      } catch (e) { this.report(String(e)); }
    };
    this.el("newRegionLayer").addEventListener("click", createRegion);
    this.el("addRegion").addEventListener("click", () => {
      if (createLayerForRegion()) { void createRegion(); return; }
      const bound = this.bindings();
      if (!bound) return;
      const id = this.activeLayer();
      const added = this.entries.find(e => e.layer.id === id && !bound.regions.some(r => r.layer === id)) ||
        this.entries.find(e => !bound.regions.some(r => r.layer === e.layer.id));
      if (added) bound.regions.push({layer: added.layer.id, prompt: "", weight: 1});
      this.draw();
    });
    this.el("addControl").addEventListener("click", () => {
      const bound = this.bindings();
      if (bound) bound.controls.push({layer: this.activeLayer(), mode: "reference", preset: 2,
        custom: false, strength: 1, start: 0, end: 1});
      this.draw();
    });
  }
  private el(id: string) { return document.getElementById(id)!; }
  private activeLayer() { return this.host.app.activeDocument.activeLayers[0]?.id || this.entries[0]!.layer.id; }
  private bindings() { return this.id === undefined ? undefined : this.activeDocuments.get(this.id); }
  setDocument(id?: number, editing = this.editing) {
    const doc = id === undefined ? undefined : this.host.app.activeDocument;
    const entries = doc && doc.id === id ? stack(doc.layers) : [];
    const signature = JSON.stringify(entries.map(e => [e.layer.id, e.name]));
    if (id === this.id && signature === this.signature && this.editing === editing) return;
    this.editing = editing;
    this.id = id; this.signature = signature; this.entries = entries;
    if (id !== undefined && !this.activeDocuments.has(id)) this.activeDocuments.set(id, {controls: [], regions: []});
    this.draw();
  }
  setModes(modes: Modes | undefined, locale: string) {
    if ((modes === this.modes || (!modes && !Object.keys(this.modes).length)) && locale === this.locale) return;
    this.locale = locale; this.modes = modes || {}; this.draw();
  }
  private draw() {
    const tr = this.tr, bound = this.bindings();
    const addControl = this.el("addControl") as HTMLButtonElement, addRegion = this.el("addRegion") as HTMLButtonElement;
    addControl.title = tr("添加控制层", "Add Control Layer"); addRegion.title = tr("添加区域", "Add Region");
    addControl.disabled = !this.entries.length;
    const newRegion = this.el("newRegionLayer") as HTMLButtonElement;
    newRegion.disabled = !bound; newRegion.textContent = tr("新建区域图层", "New region layer");
    addRegion.disabled = !this.entries.some(e => !bound?.regions.some(r => r.layer === e.layer.id));
    const box = this.el("conditioning"); box.innerHTML = "";
    if (!bound) return;
    const row = (parent: HTMLElement) => {
      const line = document.createElement("div"); line.className = "row condition-row"; parent.appendChild(line); return line;
    };
    const menu = (parent: HTMLElement, values: [string, string][], current: string, change: (v: string) => void) => {
      const select = document.createElement("select");
      for (const [id, label] of values) {
        const opt = document.createElement("option"); opt.setAttribute("value", id); opt.textContent = label;
        select.appendChild(opt);
      }
      select.setAttribute("value", current);
      select.addEventListener("change", () => change(select.value));
      parent.appendChild(select); return select;
    };
    const number = (parent: HTMLElement, title: string, value: number, min: number, max: number, step: number, change: (v: number) => void) => {
      const label = document.createElement("span"); label.textContent = title; parent.appendChild(label);
      const input = document.createElement("input"); input.setAttribute("type", "number");
      input.setAttribute("min", String(min)); input.setAttribute("max", String(max)); input.setAttribute("step", String(step));
      input.value = String(value); input.addEventListener("change", () => {
        const v = Number(input.value);
        if (input.value.trim() && Number.isFinite(v) && v >= min && v <= max) { change(v); value = v; }
        else input.value = String(value);
      }); parent.appendChild(input);
    };
    const remove = (parent: HTMLElement, fn: () => void) => {
      const button = document.createElement("button"); button.textContent = "×"; button.title = tr("移除绑定", "Remove binding");
      button.addEventListener("click", () => { fn(); this.draw(); }); parent.appendChild(button);
    };
    const layerMenu = (parent: HTMLElement, link: Region | Control) => {
      const choices: [string, string][] = this.entries
        .filter(e => !("prompt" in link) || !bound.regions.some(r => r !== link && r.layer === e.layer.id))
        .map(e => [String(e.layer.id), e.name]);
      if (!choices.some(([id]) => Number(id) === link.layer)) choices.unshift([String(link.layer), tr("图层已删除", "Missing layer") + " #" + link.layer]);
      menu(parent, choices, String(link.layer), v => { link.layer = Number(v); this.draw(); });
    };
    for (const region of bound.regions) {
      const line = row(box); layerMenu(line, region);
      number(line, tr("权重", "Weight"), region.weight, 0, 1, .05, v => region.weight = v);
      remove(line, () => {
        bound.regions.splice(bound.regions.indexOf(region), 1);
        bound.controls = bound.controls.filter(c => c.region !== region);
      });
      const prompt = document.createElement("textarea"); prompt.value = region.prompt;
      prompt.placeholder = tr("区域文本提示词", "Regional text prompt");
      prompt.addEventListener("input", () => region.prompt = prompt.value); box.appendChild(prompt);
    }
    for (const control of bound.controls) {
      const line = row(box);
      const specs = Object.entries(this.modes);
      const options: [string, string][] = specs.map(([id, s]) => [id, tr(s.label, s.label) + (s.supported ? "" : " ⚠")]);
      if (!options.length) options.push([control.mode, control.mode]);
      menu(line, options, control.mode, v => { control.mode = v; this.draw(); }); layerMenu(line, control);
      if (this.modes[control.mode]?.preprocessor) {
        const create = document.createElement("button");
        create.textContent = tr("生成控制图", "Generate control image"); create.disabled = !this.modes[control.mode]?.supported;
        const requestMap = (fromRegions = false) => {
          const docId = this.id!, capturedMode = control.mode, capturedLayer = control.layer;
          this.preprocess(docId, capturedMode, id => {
            if (bound.controls.includes(control) && control.mode === capturedMode && control.layer === capturedLayer) control.layer = id;
            this.setDocument(this.host.app.documents.length ? this.host.app.activeDocument.id : undefined); this.draw();
          }, fromRegions);
        };
        create.addEventListener("click", () => requestMap());
        line.appendChild(create);
        if (control.mode === "segmentation" && bound.regions.length) {
          const fromRegions = document.createElement("button");
          fromRegions.textContent = tr("从区域生成", "Generate from Regions");
          fromRegions.addEventListener("click", () => requestMap(true)); line.appendChild(fromRegions);
        }
      }
      remove(line, () => bound.controls.splice(bound.controls.indexOf(control), 1));
      const spec = this.modes[control.mode];
      if (spec && !spec.supported) {
        const warning = document.createElement("div");
        warning.textContent = tr("当前资源不支持此控制模式", "Control unavailable with installed resources") + " · " + spec.reason;
        box.appendChild(warning);
      }
      const params = row(box);
      if (bound.regions.length) {
        const scopes: [string, string][] = [["0", tr("整张画布", "Entire canvas")],
          ...bound.regions.map((r): [string, string] => [String(r.layer), this.entries.find(e => e.layer.id === r.layer)?.name || "#" + r.layer])];
        menu(params, scopes, String(control.region?.layer || 0), v => control.region = bound.regions.find(r => r.layer === Number(v)));
      }
      const levels: [string, string][] = [0,1,2,3,4].map(i => [String(i), tr("预设", "Preset") + " " + (i+1)]);
      levels.push(["custom", tr("自定义", "Custom")]);
      menu(params, levels, control.custom ? "custom" : String(control.preset), v => {
        if (v === "custom" && !control.custom) {
          [control.strength, control.start, control.end] = this.modes[control.mode]?.presets[control.preset] || [1,0,1];
        } else if (v !== "custom") control.preset = Number(v);
        control.custom = v === "custom"; this.draw();
      });
      if (control.custom) {
        const sliders = row(box);
        number(sliders, tr("强度", "Strength"), control.strength, 0, 4, .05, v => control.strength = v);
        number(sliders, tr("起点", "Start"), control.start, 0, 1, .05, v => control.start = v);
        number(sliders, tr("终点", "End"), control.end, 0, 1, .05, v => control.end = v);
      }
    }
  }
  hasLayers(id: number) {
    const b = this.activeDocuments.get(id); return !!b && !!(b.controls.length || b.regions.length);
  }
  liveState() { return this.bindings(); }
  restoreRegionPrompt(value:string){
    const active=this.host.app.activeDocument.activeLayers[0];
    const region=active && this.bindings()?.regions.find(r=>r.layer===active.id);
    if(!region)return false;
    region.prompt=value;this.draw();return true;
  }
  liveRegion() {
    const layer=this.host.app.activeDocument.activeLayers[0];
    return layer && this.bindings()?.regions.some(r=>r.layer===layer.id) ? layer : undefined;
  }
  contextLayers() {
    return this.entries.map(({layer,name}) => ({id:layer.id, name, bounds:layer.bounds}));
  }
  async capture(frame: Capture, native: boolean, regionsOnly = false, prompt?: string): Promise<Attachment[]> {
    const bindings = this.activeDocuments.get(frame.id);
    if (!bindings || (!this.hasLayers(frame.id) && !prompt?.match(/<layer:[^>]+>/i))) return [];
    const source = this.host.app.activeDocument;
    if (source.id !== frame.id) throw new Error("Source document changed");
    const entries = stack(source.layers), modes = this.modes;
    const regions = bindings.regions.map(r => ({...r}));
    const controls = bindings.controls.map(c => ({...c, scope: c.region?.layer || 0}));
    const find = (id: number) => {
      const item = entries.find(e => e.layer.id === id);
      if (!item) throw new Error(this.tr("绑定的图层已删除", "Bound layer is missing") + " #" + id);
      return item;
    };
    const extent = frame.context || frame.area, results: Attachment[] = [];
    const canvas = {left: 0, top: 0, right: frame.docWidth, bottom: frame.docHeight};
    const included = new Set<number>();
    let allocated = 0;
    const read = async (item: StackItem, bounds: Bounds, mask: boolean, info: Record<string, unknown>) => {
      const width = bounds.right-bounds.left, height = bounds.bottom-bounds.top;
      allocated += mask ? (extent.right-extent.left)*(extent.bottom-extent.top) : width*height*4;
      if (width*height > 8*1024**2 || allocated > 128*1024**2) throw new Error("Conditioning images exceed pixel budget");
      let bytes: Uint8Array, components: number;
      if (native) {
        const result = await imagingAPI(this.host).getPixels({documentID: frame.id, layerID: item.layer.id, sourceBounds: bounds,
          colorSpace: "RGB", colorProfile: "sRGB IEC61966-2.1", componentSize: 8, applyAlpha: false});
        const pixels = await unpackPixels(result, bounds, false);
        components = pixels.components; bytes = pixels.pixels;
        if (mask) {
          const alpha = new Uint8Array(width*height);
          if (components === 3) alpha.fill(255);
          else for (let i=0; i<alpha.length; i++) alpha[i] = bytes[4*i+3]!;
          bytes = alpha; components = 1;
        }
      } else {
        bytes = await readLayerPng(this.host, frame, item.layer.id, item.path, bounds);
        components = mask ? 1 : 4;
      }
      results.push({meta: {...info, layer: item.layer.id, width, height, components,
        encoding: native ? "raw" : "png", bytes: bytes.length}, bytes});
    };
    for (const region of regions) find(region.layer);
    for (const item of entries.slice().reverse()) {
      const region = regions.find(r => r.layer === item.layer.id);
      if (!region) continue;
      const area = intersection(extent, item.layer.bounds);
      if (!hasArea(area)) continue;
      included.add(region.layer);
      await read(item, area, true, {kind:"region", x:area.left-extent.left, y:area.top-extent.top, prompt:region.prompt, weight:region.weight});
    }
    for (const ctrl of regionsOnly ? [] : controls) {
      if (ctrl.scope && !included.has(ctrl.scope)) continue;
      const spec = modes[ctrl.mode];
      if (!spec?.supported) throw new Error(this.tr("当前风格缺少控制资源", "Control unavailable for this style") + ": " + ctrl.mode);
      const item = find(ctrl.layer), area = spec.reference ? intersection(canvas, item.layer.bounds) : extent;
      if (!hasArea(area)) throw new Error(this.tr("控制图层没有像素", "Control layer is empty"));
      const [strength,start,end] = ctrl.custom ? [ctrl.strength,ctrl.start,ctrl.end] : spec.presets[ctrl.preset]!;
      if (start > end) throw new Error("Control start must not exceed end");
      await read(item, area, false, {kind:"control", mode:ctrl.mode, region:ctrl.scope, strength, start, end});
    }
    if (prompt !== undefined && !regionsOnly) {
      const names = new Set<string>();
      for (const text of [prompt,...regions.filter(r => included.has(r.layer)).map(r => r.prompt)]) {
        const pattern = /<layer:([^>]+)>/gi;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(text))) names.add(match[1]!);
      }
      for (const name of names) {
        const item = entries.find(e => e.layer.name === name);
        if (!item) throw new Error(this.tr("找不到图层","Layer not found") + " " + name);
        const spec = modes.reference;
        if (!spec?.supported) throw new Error(this.tr("当前风格缺少参考图资源","Reference unavailable for this style"));
        const area = intersection(canvas,item.layer.bounds);
        if (!hasArea(area)) throw new Error(this.tr("参考图层没有像素","Reference layer is empty"));
        const [strength,start,end] = spec.presets[2]!;
        await read(item,area,false,{kind:"control",mode:"reference",region:0,named:name,strength,start,end});
      }
    }
    if (this.host.app.activeDocument.id !== frame.id) throw new Error("Source document changed during capture");
    return results;
  }
}
