import {createPanelButton} from "./panel-button.js";
import {PopupMenu} from "./popup-menu.js";
import type {Bounds, Host} from "./host.js";
import {DocumentSettings} from "./graph-document.js";

type Translate = (zh:string, en:string) => string;
export type ModeStyle = {id:string; edit:boolean; edit_style:string; can_seamless:boolean; can_focus:boolean};
type ContextLayer = {id:number; name:string; bounds:Bounds};
type Choice = {mode:string; editing?:boolean; key:string; icon:string; disabled?:boolean};
type State = {style?:string; strength?:number; regionOnly?:boolean; imageSource?: "canvas" | "layer"; originalPrompt?:boolean;
  mode:string; editing:boolean; fill:string; seamless:boolean; focus:boolean; context:string};
type Prompts = [string,string];
type SavedGeneration = {version:1; state:State; root:Prompts; edit:Prompts};
const isPair=(value:unknown):value is Prompts=>Array.isArray(value) && value.length===2 && value.every(v=>typeof v==="string");

export function generationSettings(host:Host) {
  return new DocumentSettings<SavedGeneration>(host,"photoshopAIDiffusionGeneration","保存生成设置",value=>{
    const data=value as Partial<SavedGeneration>|null;
    const s=data?.state;
    if(data?.version!==1 || !s || !Object.prototype.hasOwnProperty.call(operations,s.mode) ||
      !["none","neutral","blur","border","inpaint"].includes(s.fill) ||
      typeof s.context!=="string" || !/^(automatic|mask_bounds|entire_image|[1-9]\d*)$/.test(s.context) ||
      ![s.editing,s.seamless,s.focus].every(v=>typeof v==="boolean") ||
      (s.style!==undefined && typeof s.style!=="string") ||
      (s.strength!==undefined && (!Number.isInteger(s.strength) || s.strength<1 || s.strength>100)) ||
      (s.regionOnly!==undefined && typeof s.regionOnly!=="boolean") ||
      (s.imageSource!==undefined && s.imageSource!=="canvas" && s.imageSource!=="layer") ||
      (s.originalPrompt!==undefined && typeof s.originalPrompt!=="boolean") || !isPair(data.root) || !isPair(data.edit))throw Error("无法读取此版本的文档生成设置");
    return {version:1,state:s,root:data.root,edit:data.edit};
  });
}
const field = (id:string) => document.getElementById(id) as HTMLInputElement;
const defaultState = (): State => ({mode:"automatic",editing:false,fill:"neutral",seamless:true,focus:false,context:"automatic"});
const operations: Record<string,string> = {automatic:"Default (Auto-detect)",fill:"Fill",expand:"Expand",
  add_object:"Add Content",remove_object:"Remove Content",replace_background:"Replace Background",custom:"Generate (Custom)"};

export function modeChoices(selection:boolean, refine:boolean, pureEdit:boolean, canEdit:boolean, regionOnly=false): Choice[] {
  const normal = refine ? "Refine" : "Generate";
  if (pureEdit) return [{mode:"automatic",key:"Edit",icon:"edit"}, {mode:"custom",key:"Edit (Custom)",icon:"inpaint-custom"}];
  if(regionOnly){
    const key=normal+" Region";
    return [{mode:"automatic",editing:false,key,icon:refine?"refine-region":"generate-region"},
      {mode:"custom",key:key+" (Custom)",icon:"inpaint-custom",editing:refine?false:undefined}];
  }
  const edit = {mode:selection && !refine ? "add_object" : "automatic",editing:true,key:"Edit",icon:"edit",disabled:!canEdit};
  if (!selection || refine) {
    const items: Choice[] = [{mode:"automatic",editing:false,key:normal,icon:refine?"refine":"workspace-generation"},edit];
    if (selection) items.push({mode:"custom",key:"Refine (Custom)",icon:"inpaint-custom"});
    return items;
  }
  const modes: Choice[] = Object.keys(operations).filter(k=>k!=="custom").map(mode=>({
    mode,key:operations[mode]!,icon:"inpaint-"+mode,editing:false}));
  return [...modes,edit,{mode:"custom",key:"Generate (Custom)",icon:"inpaint-custom"}];
}

export class GenerationModes {
  private docs = new Map<number,State>();
  private state = defaultState();
  private id?:number;
  private loaded=new Set<number>();
  private loading=new Map<number,Promise<void>>();
  private key = "";
  private prompts = new Map<string,[string,string]>();
  private signature = "";
  private modeAvailable = false;
  private popup = new PopupMenu(field("mode"),field("modeMenu"),
    {anchor:field("modeFace"),minWidth:172,enabled:()=>this.modeAvailable});
  private hasRegions=false;
  private linked=false;
  setRegions(hasRegions:boolean,linked:boolean){
    if(hasRegions===this.hasRegions && linked===this.linked)return;
    this.hasRegions=hasRegions;this.linked=linked;
    void Promise.resolve().then(()=>this.changed());
  }
  private layers:ContextLayer[] = [];
  constructor(private tr:Translate, private changed:()=>void, private storage?:DocumentSettings<SavedGeneration>,
    private report:(message:string)=>void=console.error) {
    for(const id of ["positive","negative"])field(id).addEventListener("input",()=>this.save());
    field("regionMask").addEventListener("click",()=>{
      if(!this.linked || !this.hasRegions || this.id===undefined)return;
      this.state.regionOnly=!this.state.regionOnly;
      this.save();this.changed();
    });
    field("fillMethod").addEventListener("change",()=>{this.state.fill=field("fillMethod").value;this.save();});
    field("contextMethod").addEventListener("change",()=>{this.state.context=field("contextMethod").value;this.save();});
    field("seamless").addEventListener("change",()=>{this.state.seamless=field("seamless").checked;this.save();});
    field("focusMask").addEventListener("change",()=>{this.state.focus=field("focusMask").checked;this.save();});
    field("customEdit").addEventListener("change",()=>{this.state.editing=field("customEdit").checked;this.save();this.changed();});
  }
  releaseClosed(open:ReadonlySet<number>) {
    for(const id of this.docs.keys()){
      if(open.has(id))continue;
      this.docs.delete(id);
      this.loaded.delete(id);
      this.prompts.delete(id+"/false");
      this.prompts.delete(id+"/true");
    }
    this.storage?.releaseClosed(open);
  }
  async load(id:number) {
    if(!this.storage || this.loaded.has(id))return;
    const pending=this.loading.get(id);
    if(pending)return pending;
    const read=this.storage.read(id).then(saved=>{
      if(saved){
        this.docs.set(id,saved.state);
        this.prompts.set(id+"/false",saved.root);
        this.prompts.set(id+"/true",saved.edit);
        if(this.id===id){this.key="";this.signature="";}
      }
      this.loaded.add(id);
    });
    this.loading.set(id,read);
    try{await read;}finally{this.loading.delete(id);}
  }
  save() {
    const id=this.id;
    if(id===undefined || !this.key || !this.storage || !this.loaded.has(id))return;
    this.prompts.set(this.key,[field("positive").value,field("negative").value]);
    void this.storage.write(id,{version:1,state:this.state,root:this.prompts.get(id+"/false") || ["",""],
      edit:this.prompts.get(id+"/true") || ["",""]}).catch(error=>this.report(String(error)));
  }
  settingsFor(id?:number){return id===undefined?undefined:this.docs.get(id);}
  setSampling(settings:Pick<State,"style"|"strength"|"imageSource"|"originalPrompt">, persist=true){
    Object.assign(this.state,settings);
    if(persist)this.save();
  }
  editing(base?:ModeStyle) { return !!base && (base.edit || (!!base.edit_style && this.state.editing)); }
  toggleEdit() { this.state.editing = !this.state.editing; this.save(); this.changed(); }
  refresh(id:number|undefined, base:ModeStyle|undefined, styles:ModeStyle[], selection:string|undefined,
          refine:boolean, upscale:boolean, layers:ContextLayer[], locale:string) {
    if (id !== undefined && !this.docs.has(id)) this.docs.set(id,defaultState());
    this.id=id;
    this.state = this.docs.get(id!) || defaultState();
    this.layers=layers;
    const editing=!upscale && this.editing(base);
    const key = String(id) + "/" + editing;
    if (this.key !== key) {
      if (this.key) this.prompts.set(this.key,[field("positive").value,field("negative").value]);
      const saved=this.prompts.get(key);
      field("positive").value=saved?.[0] || ""; field("negative").value=saved?.[1] || "";
      this.key=key;
    }
    const active = editing && base?.edit_style ? styles.find(s=>s.id===base.edit_style) || base : base;
    const canToggle=!!base?.edit_style && !base.edit;
    const workspace=document.body?.getAttribute("data-workspace");
    const regionView=this.hasRegions && workspace==="generation";
    const regionOnly=regionView && this.linked && !!this.state.regionOnly;
    field("regionMaskFace").style.display=regionView?"flex":"none";
    field("regionMask").disabled=!this.linked;
    const tip="Generate the active layer region only (use layer transparency as mask)";
    field("regionMask").title=this.tr(tip,tip);
    field("regionMask").setAttribute("aria-label",field("regionMask").title);
    field("regionMask").setAttribute("aria-pressed",String(!!this.state.regionOnly));
    field("regionMaskIcon").setAttribute("src","assets/region-alpha"+(regionOnly?"-active":"")+"-dark.png");
    const show=!upscale && (!!selection || regionOnly || canToggle);
    this.modeAvailable=show && (!workspace || workspace==="generation");
    if (!this.modeAvailable) this.popup.close();
    const custom=(!!selection || regionOnly) && this.state.mode==="custom" && !upscale;
    field("modeFace").style.display=show?"flex":"none";
    field("customInpaint").style.display=custom?"flex":"none";
    const signature=JSON.stringify([id,base?.id,active?.id,canToggle,base?.edit,active?.can_focus,active?.can_seamless,
      editing,this.state.mode,refine,selection,regionView,regionOnly,this.state.regionOnly,upscale,locale,custom?layers.map(l=>[l.id,l.name]):[]]);
    if (this.signature!==signature) {
      this.signature=signature; this.popup.close();
      const menu=field("modeMenu"); menu.innerHTML="";
      const choices=modeChoices(!!selection,refine,!!base?.edit,!!base?.edit_style,regionView && !!this.state.regionOnly);
      for (const item of choices) {
        const row=document.createElement("div"), art=document.createElement("div");
        row.className="commandFace modeOption";
        art.className="commandArt";
        art.setAttribute("aria-hidden","true");
        const button=createPanelButton("commandHit"), icon=document.createElement("img");
        const label=document.createElement("span");
        label.textContent=this.tr(item.key,item.key);
        button.setAttribute("aria-label",label.textContent);
        icon.setAttribute("src","assets/"+item.icon+"-dark.png");
        icon.setAttribute("alt","");
        icon.setAttribute("width","16px"); icon.setAttribute("height","16px");
        art.appendChild(icon); art.appendChild(label);
        button.disabled=!!item.disabled;
        const selected=item.mode===this.state.mode && (item.editing===undefined || item.editing===editing);
        row.setAttribute("data-selected",String(selected));
        row.appendChild(button); row.appendChild(art);
        button.addEventListener("click",()=>{
          this.state.mode=item.mode;
          if (item.editing!==undefined) this.state.editing=item.editing;
          this.popup.close(true); this.save(); this.changed();
        });
        menu.appendChild(row);
      }
      this.setMenu("fillMethod", [["none","None"],["neutral","Neutral"],["blur","Blur"],["border","Border"],["inpaint","Inpaint"]],this.state.fill);
      const contexts:string[][]=[["automatic","Automatic Context"],["mask_bounds","Selection Bounds"],["entire_image","Entire Image"]];
      this.setMenu("contextMethod",contexts,this.state.context,layers);
      for (const [id,key] of [["seamlessLabel","Seamless"],["focusLabel","Focus"],["customEditLabel","Edit"]])
        field(id!).textContent=this.tr(key!,key!);
      const tips = {
        seamless:"Generate content which blends into the surroundings",
        focusMask:"Use the text prompt to describe the selected region rather than the context area / Use only one regional prompt",
        customEdit:"Edit canvas with text instructions",
        fillMethod:"Pre-fill the selected region before diffusion",
        contextMethod:"Part of the image around the selection which is used as context."
      };
      for (const [id,text] of Object.entries(tips)) field(id).title = this.tr(text,text);
      field("seamless").checked=this.state.seamless; field("focusMask").checked=this.state.focus;
      field("customEdit").checked=editing; field("customEdit").disabled=!canToggle;
      field("fillMethod").disabled=refine || editing; field("seamless").disabled=!active?.can_seamless;
      field("focusOption").style.display=active?.can_focus?"flex":"none";
    }
    if (!upscale && workspace!=="custom" && workspace!=="animation") {
      const mode=this.resolved(selection);
      const label=editing?"Edit":refine?"Refine":regionOnly?"Generate":!selection?"Generate":mode==="custom"?"Generate":operations[mode]!;
      field("generateLabel").textContent=this.tr(label,label)+(regionOnly?" "+this.tr("Region","Region"):"")+(custom?" "+this.tr("（自定义）","(Custom)"):"");
      const icon=field("generateIcon"), src="assets/"+(custom?"inpaint-custom":editing?"edit":regionOnly?(refine?"refine-region":"generate-region"):refine?"refine":
        selection?"inpaint-"+mode:"workspace-generation")+"-dark.png";
      if(icon.getAttribute("src")!==src)icon.setAttribute("src",src);
    }
  }
  private setMenu(id:string, options:string[][], current:string, layers:ContextLayer[] = []) {
    const menu=field(id); menu.innerHTML="";
    for (const [key,label] of [...options.map(([k,v])=>[k!,this.tr(v!,v!)]),...layers.map(l=>[String(l.id),l.name])]) {
      const option=document.createElement("option"); option.setAttribute("value",key!); option.textContent=label!; menu.appendChild(option);
    }
    menu.setAttribute("value",current);
  }
  resolved(selection?:string) { return selection ? this.state.mode==="automatic"?selection:this.state.mode : "automatic"; }
  snapshot() {
    const s=this.state, layer=this.layers.find(l=>String(l.id)===s.context);
    return {mode:s.mode,regionOnly:!!s.regionOnly, custom:{fill:s.fill,seamless:s.seamless,focus:s.focus},
      context:layer?"layer_bounds":Number(s.context)?"automatic":s.context,layer:layer?.bounds};
  }
}
