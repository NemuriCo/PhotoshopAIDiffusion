import { Bounds, Capture, imagingAPI, Layer, unpackPixels } from "./host.js";
import { PngHost, readLayerPng } from "./png-host.js";

import type {DocumentSettings} from "./graph-document.js";

type Translate = (zh: string, en: string) => string;
type Spec = {label: string; supported: boolean; reference: boolean; has_range?: boolean; preprocessor: boolean; reason: string; presets: [number, number, number][]};
export type Modes = Record<string, Spec>;
type Region = {layer: number; prompt: string; weight: number};
type Control = {layer: number; mode: string; region?: Region; preset: number; custom: boolean;
  strength: number; start: number; end: number};
type Bindings = {regions: Region[]; controls: Control[]};
type StoredControl = Omit<Control,"region"> & {region?:number};
type StoredBindings = {regions:Region[]; controls:StoredControl[]};
type SavedBindings = {version:1; normal:StoredBindings; edit:StoredBindings};
const emptyBindings = ():Bindings => ({regions:[],controls:[]});

/** Horizontal control interval, matching Krita's twenty steps and overlapping handles. */
function intervalControl(parent:HTMLElement, control:Control, tr:Translate, save:()=>void) {
  const lowLabel=document.createElement("span"), highLabel=document.createElement("span");
  const track=document.createElement("div"), groove=document.createElement("div"), travel=document.createElement("div");
  const band=document.createElement("div"), low=document.createElement("div"), high=document.createElement("div");
  lowLabel.className="intervalLow"; highLabel.className="intervalHigh";
  track.className="controlTrack intervalTrack";
  groove.className="controlGroove"; travel.className="controlTravel"; band.className="intervalBand";
  low.className="controlHandle intervalStart"; high.className="controlHandle intervalEnd";
  travel.appendChild(band); travel.appendChild(low); travel.appendChild(high);
  track.appendChild(groove); track.appendChild(travel);
  parent.appendChild(lowLabel); parent.appendChild(track); parent.appendChild(highLabel);
  const sync=(start=control.start,end=control.end) => {
    lowLabel.textContent=start.toFixed(2); highLabel.textContent=end.toFixed(2);
    low.style.left=band.style.left=(start*100)+"%";
    high.style.left=(end*100)+"%"; band.style.width=(Math.max(0,end-start)*100)+"%";
    for(const [handle,value,min,max] of [[low,start,0,end],[high,end,start,1]] as const){
      handle.setAttribute("aria-valuenow",String(value)); handle.setAttribute("aria-valuemin",String(min));
      handle.setAttribute("aria-valuemax",String(max)); handle.setAttribute("aria-valuetext",value.toFixed(2));
    }
  };
  const set=(which:"start"|"end",step:number) => {
    if(!control.custom || !Number.isFinite(step))return;
    const value=which==="start" ? Math.min(control.end,Math.max(0,step/20)) : Math.max(control.start,Math.min(1,step/20));
    if(value===control[which])return;
    control[which]=value; sync(); save();
  };
  for(const [handle,which] of [[low,"start"],[high,"end"]] as const){
    handle.setAttribute("role","slider");
    handle.setAttribute("tabindex",control.custom?"0":"-1");
    handle.setAttribute("aria-disabled",String(!control.custom)); handle.setAttribute("aria-label",which==="start"?tr("起点","Start"):tr("终点","End"));
    handle.addEventListener("keydown",event=>{
      const step=Math.round(control[which]*20);
      const keys:Record<string,number>={Home:0,End:20,ArrowLeft:step-1,ArrowDown:step-1,ArrowRight:step+1,ArrowUp:step+1};
      if(control.custom && keys[event.key]!==undefined){event.preventDefault();set(which,keys[event.key]!);}
    });
  }
  let drag:"start"|"end"|"both"|undefined, pointer:number|undefined;
  const move=(event:PointerEvent)=>{
    if(!drag || event.pointerId!==pointer)return;
    const bounds=track.getBoundingClientRect();
    if(bounds.width<=0 || track.isConnected===false)return;
    const step=Math.max(0,Math.min(20,Math.round(20*(event.clientX-bounds.left)/bounds.width)));
    if(drag==="both"){
      if(step/20<control.end)drag="start";
      else if(step/20>control.start)drag="end";
      else return;
    }
    set(drag,step);
  };
  const finish=(event:PointerEvent)=>{
    if(event.pointerId!==pointer)return;
    drag=undefined; pointer=undefined;
    document.removeEventListener("pointermove",move);
    document.removeEventListener("pointerup",finish);
    document.removeEventListener("pointercancel",finish);
  };
  track.addEventListener("pointerdown",event=>{
    if(!control.custom || event.button!==0 || drag)return;
    const hit=(handle:HTMLElement)=>{
      const b=handle.getBoundingClientRect();
      return event.clientX>=b.left && event.clientX<=b.right && event.clientY>=b.top && event.clientY<=b.bottom;
    };
    const left=hit(low), right=hit(high);
    if(!left && !right)return;
    drag=left && right?"both":left?"start":"end"; pointer=event.pointerId;
    event.preventDefault();
    (left?low:high).focus();
    track.setPointerCapture?.(pointer);
    document.addEventListener("pointermove",move);
    document.addEventListener("pointerup",finish);
    document.addEventListener("pointercancel",finish);
  });
  sync();
  return sync;
}

function packBindings(bindings:Bindings):StoredBindings {
  return {regions:bindings.regions,controls:bindings.controls.map(({region,...control})=>({...control,region:region?.layer}))};
}
function unpackBindings(stored:StoredBindings):Bindings {
  const regions=new Map(stored.regions.map(r=>[r.layer,r]));
  return {regions:stored.regions,controls:stored.controls.map(({region,...control})=>
    ({...control,region:region===undefined?undefined:regions.get(region)}))};
}
export function decodeBindings(value:unknown):SavedBindings {
  const state=value as Partial<SavedBindings>|null;
  const number=(n:unknown,min:number,max:number)=>typeof n==="number" && Number.isFinite(n) && n>=min && n<=max;
  const layer=(n:number)=>Number.isSafeInteger(n) && n>0;
  function valid(set:StoredBindings|undefined) {
    if(!set || !Array.isArray(set.regions) || !Array.isArray(set.controls))return false;
    const ids=new Set<number>();
    for(const r of set.regions){
      if(!r || !layer(r.layer) || ids.has(r.layer) || typeof r.prompt!=="string" || !number(r.weight,0,1))return false;
      ids.add(r.layer);
    }
    return set.controls.every(c=>c && layer(c.layer) && typeof c.mode==="string" && c.mode.length>0 &&
      Number.isInteger(c.preset) && number(c.preset,0,4) && typeof c.custom==="boolean" &&
      number(c.strength,0,4) && number(c.start,0,1) && number(c.end,0,1) &&
      (c.region===undefined || ids.has(c.region)));
  }
  if(state?.version!==1 || !valid(state.normal) || !valid(state.edit))throw Error("无法读取此版本的区域与控制层设置");
  return state as SavedBindings;
}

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
  private loaded = new Set<number>();
  private loading = new Map<number,Promise<void>>();
  private editing = false;
  private editModel = false;
  private expanded = new WeakSet<Control>();
  private narrow = false;
  private lastControlMode = new WeakMap<Bindings|Region,string>();
  private get activeDocuments() { return this.editing ? this.editDocuments : this.documents; }
  private id?: number;
  private entries: StackItem[] = [];
  private signature = "";
  private modes: Modes = {};
  private locale = "";
  constructor(private host: PngHost, private tr: Translate,
    private preprocess: (docId: number, mode: string, bind: (id: number) => void, fromRegions?: boolean) => void,
    private report: (message: string) => void, createLayerForRegion = () => false,
    private storage?:DocumentSettings<SavedBindings>) {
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
        this.persist(id);
        if(this.id===id){this.setDocument(id);this.draw();}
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
      if (added) {bound.regions.push({layer: added.layer.id, prompt: "", weight: 1});this.persist(this.id);}
      this.draw();
    });
    this.el("addControl").addEventListener("click", () => {
      const bound = this.bindings();
      if (bound) {
        const layer=this.activeLayer();
        const region=this.regionForLayer(bound,layer);
        const mode=this.editModel?"reference":this.lastControlMode.get(region || bound) || "scribble";
        bound.controls.push({layer,region,mode,preset:2,custom:false,strength:1,start:0,end:1});
        this.persist(this.id);
      }
      this.draw();
    });
  }
  async load(id:number) {
    if(!this.storage || this.loaded.has(id))return;
    const pending=this.loading.get(id);
    if(pending)return pending;
    const read=this.storage.read(id).then(saved=>{
      this.documents.set(id,saved?unpackBindings(saved.normal):emptyBindings());
      this.editDocuments.set(id,saved?unpackBindings(saved.edit):emptyBindings());
      for(const bindings of [this.documents.get(id)!,this.editDocuments.get(id)!]){
        for(const c of bindings.controls)this.lastControlMode.set(c.region || bindings,c.mode);
      }
      this.loaded.add(id);
      if(this.id===id)this.draw();
    });
    this.loading.set(id,read);
    try{await read;}finally{this.loading.delete(id);}
  }
  private persist(id:number|undefined) {
    if(id===undefined || !this.loaded.has(id) || !this.storage)return;
    void this.storage.write(id,{version:1,normal:packBindings(this.documents.get(id)!),
      edit:packBindings(this.editDocuments.get(id)!)}).catch(e=>this.report(String(e)));
  }
  releaseClosed(open:ReadonlySet<number>) {
    for(const map of [this.documents,this.editDocuments,this.loaded]){
      for(const id of map.keys())if(!open.has(id))map.delete(id);
    }
    this.storage?.releaseClosed(open);
  }
  private el(id: string) { return document.getElementById(id)!; }
  private activeLayer() { return this.host.app.activeDocument.activeLayers[0]?.id || this.entries[0]!.layer.id; }
  private regionForLayer(bindings:Bindings,id:number) {
    const entry=this.entries.find(e=>e.layer.id===id);
    if(entry && entry.layer.kind!=="group" && entry.path.length>1){
      const parentPath=entry.path.slice(0,-1);
      const parent=this.entries.find(e=>e.path.length===parentPath.length && e.path.every((value,i)=>value===parentPath[i]));
      const group=bindings.regions.find(r=>r.layer===parent?.layer.id);
      if(group)return group;
    }
    return bindings.regions.find(r=>r.layer===id);
  }
  private bindings() { return this.id === undefined ? undefined : this.activeDocuments.get(this.id); }
  setDocument(id?: number, editing = this.editing) {
    const doc = id === undefined ? undefined : this.host.app.activeDocument;
    const entries = doc && doc.id === id ? stack(doc.layers) : [];
    const signature = JSON.stringify(entries.map(e => [e.layer.id, e.name]));
    const width = this.el("conditioning").getBoundingClientRect?.().width;
    const narrow = width ? width < 420 : this.narrow;
    if (id === this.id && signature === this.signature && this.editing === editing && this.narrow === narrow) return;
    this.narrow = narrow;
    this.editing = editing;
    this.id = id; this.signature = signature; this.entries = entries;
    if (!this.storage && id !== undefined && !this.activeDocuments.has(id)) this.activeDocuments.set(id, emptyBindings());
    this.draw();
  }
  setModes(modes: Modes | undefined, locale: string, editModel=false) {
    if (this.editModel===editModel && ((modes === this.modes || (!modes && !Object.keys(this.modes).length)) && locale === this.locale)) return;
    this.editModel=editModel;
    this.locale = locale; this.modes = modes || {}; this.draw();
  }
  private draw() {
    const tr = this.tr, bound = this.bindings(), docId=this.id;
    const addControl = this.el("addControl") as HTMLButtonElement, addRegion = this.el("addRegion") as HTMLButtonElement;
    addControl.title = tr("添加控制层", "Add Control Layer"); addRegion.title = tr("添加区域", "Add Region");
    addControl.disabled = !bound || !this.entries.length;
    const newRegion = this.el("newRegionLayer") as HTMLButtonElement;
    newRegion.disabled = !bound; newRegion.textContent = tr("新建区域图层", "New region layer");
    addRegion.disabled = !bound || !this.entries.some(e => !bound?.regions.some(r => r.layer === e.layer.id));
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
      parent.appendChild(select);
      select.value = current;
      select.addEventListener("change", () => {change(select.value);this.persist(docId);});
      return select;
    };
    const number = (parent: HTMLElement, title: string, value: number, min: number, max: number, step: number, change: (v: number) => void) => {
      const label = document.createElement("span"); label.textContent = title; parent.appendChild(label);
      const input = document.createElement("input"); input.setAttribute("type", "number");
      input.setAttribute("min", String(min)); input.setAttribute("max", String(max)); input.setAttribute("step", String(step));
      input.value = String(value); input.addEventListener("change", () => {
        const v = Number(input.value);
        if (input.value.trim() && Number.isFinite(v) && v >= min && v <= max) { change(v); value = v; this.persist(docId); }
        else input.value = String(value);
      }); parent.appendChild(input);
    };
    const remove = (parent: HTMLElement, fn: () => void) => {
      const button = document.createElement("button"); button.textContent = "×"; button.title = tr("移除绑定", "Remove binding");
      button.addEventListener("click", () => { fn(); this.persist(docId); this.draw(); }); parent.appendChild(button);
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
      prompt.addEventListener("input", () => {region.prompt = prompt.value;this.persist(docId);}); box.appendChild(prompt);
    }
    const action = (parent: HTMLElement, icon: string, title: string, fn: () => void, caption = "") => {
      const button = document.createElement("button");
      const face = document.createElement("div"), art = document.createElement("div");
      face.className = "commandFace " + (caption ? "controlActionText" : "controlAction");
      art.className = "commandArt";
      art.setAttribute("aria-hidden","true");
      button.className = "commandHit";
      button.title = title;
      button.setAttribute("aria-label", title);
      const image = document.createElement("img");
      image.setAttribute("src", "assets/"+icon+"-dark.png");
      image.setAttribute("alt", "");
      art.appendChild(image);
      if (caption) {
        const text = document.createElement("span");
        text.textContent = caption;
        art.appendChild(text);
      }
      button.addEventListener("click", fn);
      face.appendChild(button); face.appendChild(art); parent.appendChild(face);
      return button;
    };
    for (const control of bound.controls) {
      const line = row(box);
      line.className = "row controlBar";
      const spec = this.modes[control.mode];
      const supported = !!spec?.supported;
      const adjustable = supported && !this.editModel;
      const open = adjustable && this.expanded.has(control);
      const advanced = document.createElement("div");
      advanced.className = "controlAdvanced";
      const actions = row(advanced);
      const specs = Object.entries(this.modes);
      const options: [string, string][] = specs.map(([id, s]) => [id, tr(s.label, s.label)]);
      if (!options.some(([id]) => id===control.mode)) options.push([control.mode, control.mode]);
      menu(line, options, control.mode, v => { control.mode = v; this.lastControlMode.set(control.region || bound,v); this.draw(); });
      if (supported) layerMenu(line, control);
      if (supported) {
        const inDetails = this.narrow && adjustable;
        const target = inDetails ? actions : line;
        const requestMap = (fromRegions = false) => {
          const docId = this.id!, capturedMode = control.mode, capturedLayer = control.layer;
          this.preprocess(docId, capturedMode, id => {
            if (bound.controls.includes(control) && control.mode === capturedMode && control.layer === capturedLayer) {
              control.layer = id; this.persist(docId);
            }
            this.setDocument(this.host.app.documents.length ? this.host.app.activeDocument.id : undefined); this.draw();
          }, fromRegions);
        };
        if (spec.preprocessor) action(target,"control-generate",tr("Generate control layer from current image","Generate control layer from current image"),
          () => requestMap(),inDetails ? tr("From Image","From Image") : "");
        if (control.mode==="segmentation") action(target,"region-prompt",tr("Generate segmentation control layer from current regions","Generate segmentation control layer from current regions"),
          () => requestMap(true),inDetails ? tr("From Regions","From Regions") : "");
      } else {
        const warning = document.createElement("span");
        warning.className = "controlWarning";
        warning.textContent = spec?.reason || tr("当前资源不支持此控制模式","Control unavailable with installed resources");
        warning.title = warning.textContent;
        line.appendChild(warning);
      }
      let syncValues: (()=>void)|undefined;
      if (adjustable) {
        const slider = document.createElement("sp-slider") as HTMLInputElement;
        const track = document.createElement("div"), groove = document.createElement("div");
        const travel = document.createElement("div"), handle = document.createElement("div");
        track.className = "controlTrack";
        groove.className = "controlGroove";
        travel.className = "controlTravel";
        handle.className = "controlHandle";
        handle.style.left = control.preset*25+"%";
        for (let position=0; position<=4; position+=2) {
          const tick = document.createElement("div");
          tick.className = "controlTick";
          tick.style.left = position*25+"%";
          travel.appendChild(tick);
        }
        travel.appendChild(handle); track.appendChild(groove); track.appendChild(travel);
        slider.className = "controlPreset";
        slider.title = tr("Control strength: how much the layer affects the image","Control strength: how much the layer affects the image");
        slider.setAttribute("aria-label",slider.title);
        for (const [key,value] of [["min","0"],["max","4"],["step","1"],["value",String(control.preset)]] as const) slider.setAttribute(key,value);
        slider.disabled = control.custom;
        const setPreset = () => {
          const value = Number(slider.value);
          if (control.custom || value===control.preset || !Number.isInteger(value) || value<0 || value>4) return;
          handle.style.left = value*25+"%";
          control.preset = value;
          [control.strength,control.start,control.end] = spec.presets[value]!;
          syncValues?.();
          this.persist(docId);
        };
        slider.addEventListener("input",setPreset);
        slider.addEventListener("change",setPreset);
        track.appendChild(slider);
        track.style.opacity = control.custom ? ".5" : "1";
        line.appendChild(track);
        const more = action(line,"more",tr("Show/hide advanced settings","Show/hide advanced settings"),() => {
          if (open) this.expanded.delete(control); else this.expanded.add(control);
          this.draw();
        });
        more.className += " controlMore";
        more.setAttribute("aria-expanded",String(open));
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.setAttribute("type","checkbox");
        checkbox.className = "controlCustom";
        checkbox.checked = control.custom;
        const setCustom = () => {
          if (control.custom === checkbox.checked) return;
          control.custom = checkbox.checked;
          [control.strength,control.start,control.end] = spec.presets[control.preset]!;
          this.persist(docId);
          this.draw();
        };
        checkbox.addEventListener("input",setCustom);
        checkbox.addEventListener("change",setCustom);
        const caption = document.createElement("span");
        caption.textContent = tr("Use custom values","Use custom values");
        label.appendChild(checkbox); label.appendChild(caption);
        if (actions.firstChild) actions.insertBefore(label,actions.firstChild);
        else actions.appendChild(label);
      }
      action(line,"remove",tr("Remove control layer","Remove control layer"),() => {
        bound.controls.splice(bound.controls.indexOf(control),1);
        this.persist(docId);
        this.draw();
      });
      if (!open && !(supported && this.editModel && bound.regions.length)) continue;
      box.appendChild(advanced);
      const params = row(advanced);
      if (bound.regions.length) {
        const scopes: [string, string][] = [["0", tr("整张画布", "Entire canvas")],
          ...bound.regions.map((r): [string, string] => [String(r.layer), this.entries.find(e => e.layer.id === r.layer)?.name || "#" + r.layer])];
        menu(params, scopes, String(control.region?.layer || 0), v => control.region = bound.regions.find(r => r.layer === Number(v)));
      }
      if (adjustable) {
        const values=document.createElement("div");
        values.className="controlValues";
        advanced.appendChild(values);
        const valueRow=(key:string)=>{
          const line=row(values); line.className="row controlValueRow";
          const label=document.createElement("span"); label.className="controlValueLabel";
          label.textContent=tr(key,key)+":"; line.appendChild(label); return line;
        };
        const strengthRow=valueRow("Strength");
        const spacer=document.createElement("span"); spacer.className="intervalLow"; strengthRow.appendChild(spacer);
        const track=document.createElement("div"), groove=document.createElement("div"), travel=document.createElement("div");
        track.className="controlTrack"; groove.className="controlGroove"; travel.className="controlTravel";
        const fill=document.createElement("div"), handle=document.createElement("div");
        fill.className="intervalBand"; handle.className="controlHandle";
        travel.appendChild(fill); travel.appendChild(handle); track.appendChild(groove); track.appendChild(travel);
        const slider=document.createElement("sp-slider") as HTMLInputElement;
        slider.className="controlAmount"; slider.disabled=!control.custom;
        slider.setAttribute("aria-label",tr("强度","Strength"));
        slider.setAttribute("min","0"); slider.setAttribute("max","75"); slider.setAttribute("step","1");
        track.appendChild(slider); strengthRow.appendChild(track);
        const output=document.createElement("span"); output.className="intervalHigh"; strengthRow.appendChild(output);
        const syncRange=spec.has_range===false ? undefined : intervalControl(valueRow("Range"),control,tr,()=>this.persist(docId));
        syncValues=()=>{
          const preset=spec.presets[control.preset]!;
          const strength=control.custom?control.strength:preset[0];
          const step=Math.max(0,Math.min(75,Math.round(strength*50)));
          slider.setAttribute("value",String(step));
          handle.style.left=fill.style.width=(step/75*100)+"%";
          output.textContent=strength.toFixed(2);
          if(control.custom)syncRange?.(); else syncRange?.(preset[1],preset[2]);
        };
        const setStrength=()=>{
          const step=Number(slider.value);
          if(!control.custom || !Number.isInteger(step) || step<0 || step>75 || step/50===control.strength)return;
          control.strength=step/50; syncValues!(); this.persist(docId);
        };
        slider.addEventListener("input",setStrength); slider.addEventListener("change",setStrength);
        values.style.opacity=control.custom?"1":".6";
        syncValues();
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
    region.prompt=value;this.persist(this.id);this.draw();return true;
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
