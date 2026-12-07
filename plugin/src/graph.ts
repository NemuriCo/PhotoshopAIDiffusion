import {createPanelButton} from "./panel-button.js";
import {PopupMenu,popupItem} from "./popup-menu.js";
import type {PickerStyle} from "./style-picker.js";
import type {GraphDocuments,GraphRef as Reference,GraphValues} from "./graph-document.js";

type Value = string | boolean | number;
type Parameter = {name:string; label:string; group:string; kind:string; default:Value|null;
  min:number|null; max:number|null; choices:string[]|null};
export type GraphMode = "regular" | "live" | "animation";
type Definition = {id:string; graph:object; revision:string; parameters:Parameter[]; style_prompt:boolean;
  selection:object|null; validation:string; duplicates:string[]};
export type GraphRequest = Reference & {revision:string; params:Record<string,Value>; mode:GraphMode};
type Api = (url:string, method?:string, body?:string)=>Promise<Response>;
type LayerChoice = {id:number; name:string};
type Texts = Record<string,{name:string; text:string; mime:string}>;
type State = {selected?:Reference; embedded?:{id:string;graph:object}; loaded?:boolean;
  params:Map<string,GraphValues>; mode:GraphMode; height:number; outputs:Texts};
type Tr = (zh:string,en:string)=>string;
type Uxp = {storage:{localFileSystem:{getFileForOpening(options:{types:string[]}):Promise<null|{name:string;read():Promise<string>}>}};
  shell:{openExternal(url:string,description:string):Promise<string>}};
declare function require(name:"uxp"):Uxp;
const el = <T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const select = (id:string)=>el<HTMLSelectElement>(id);
const button = (id:string)=>el<HTMLButtonElement>(id);
export const inGraph = ()=>button("workspace").value==="custom";
const key = (ref:Reference)=>JSON.stringify([ref.source,ref.id]);
const newState = ():State=>({params:new Map(),mode:"regular",height:139,outputs:{}});
const modes = [["regular","Generate","generate"],["live","Generate Live","workspace-live"],
  ["animation","Generate Animation","workspace-animation"]] as const;
function option(menu:HTMLSelectElement,value:string,label:string) {
  const o=document.createElement("option"); o.setAttribute("value",value); o.textContent=label; menu.appendChild(o);
}
function visible(id:string,on:boolean,display="flex") { el(id).style.display=on?display:"none"; }
function icon(name:string,size:number) {
  const img=document.createElement("img");
  img.setAttribute("src","assets/"+name+"-dark.png"); img.setAttribute("width",String(size)); img.setAttribute("height",String(size));
  return img;
}
function tip(control:HTMLElement,text:string) {control.title=text;control.setAttribute("aria-label",text);}

export class GraphWorkspace {
  private docs=new Map<number,State>();
  private state=newState();
  private doc?:number;
  private active=false;
  private online=false;
  private serial=0;
  private items:Reference[]=[];
  private documentEntry?:{id:string;graph:object};
  private formKey="";
  private outputKey="";
  private edit=false;
  private popup=new PopupMenu(el("mode"),el("graphModeMenu"),{anchor:el("modeFace"),minWidth:168,enabled:()=>inGraph()});
  private collapsed=new Map<string,boolean>();
  private outputOpen=true;
  private layers:LayerChoice[]=[];
  private styles:PickerStyle[]=[];
  private locale="";
  private comfy="";
  definition?:Definition;

  constructor(private api:Api,private tr:Tr,private changed:()=>void,private error:(s:string)=>void,
      private generate:()=>void,private confirm:(title:string,message:string)=>Promise<boolean>,private documents?:GraphDocuments) {
    const action=(id:string,fn:()=>Promise<void>)=>button(id).addEventListener("click",()=>void fn().catch(e=>this.error(String(e))));
    select("workflow").addEventListener("change",()=>void this.choose(this.items[Number(select("workflow").value)],true).catch(e=>this.error(String(e))));
    action("importWorkflow",async()=>{
      const file=await require("uxp").storage.localFileSystem.getFileForOpening({types:["json"]});
      if (!file) return;
      const graph=JSON.parse((await file.read()).replace(/^\uFEFF/,""));
      await this.save(file.name.replace(/\.json$/i,""),graph,false);
    });
    button("saveWorkflow").addEventListener("click",()=>{
      this.edit=true; el<HTMLInputElement>("graphName").value=this.state.selected?.id || "";
      this.changed(); el("graphName").focus();
    });
    button("graphSaveNo").addEventListener("click",()=>{this.edit=false;this.changed();});
    const save=async()=>{
      const name=el<HTMLInputElement>("graphName").value.trim(), graph=this.definition;
      if (!name || !graph) return;
      let overwrite=false;
      if (this.state.selected?.source==="remote" && this.items.some(r=>r.source==="local" && r.id===name)) {
        overwrite=await this.confirm(this.t("Overwrite Workflow"),this.t("A workflow named '{name}' already exists. Do you want to overwrite it?").replace("{name}",name));
        if(!overwrite)return;
      }
      await this.save(name,graph.graph,overwrite);
    };
    action("graphSaveYes",save);
    el("graphName").addEventListener("keydown",e=>{
      if (e.key==="Enter") void save().catch(err=>this.error(String(err)));
      if (e.key==="Escape") {this.edit=false;this.changed();}
    });
    action("deleteWorkflow",async()=>{
      const ref=this.state.selected;
      if (ref?.source!=="local" || !await this.confirm(this.t("Delete Workflow"),this.t("Are you sure you want to delete the current workflow?")+"\n"+ref.id)) return;
      const state=this.state;
      await this.api("/workflows","DELETE",JSON.stringify(ref));
      if(this.state!==state)return;
      state.embedded=undefined;state.selected=undefined;await this.reload(undefined,true);
    });
    action("openComfy",async()=>{
      if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/i.test(this.comfy)) throw Error("仅支持打开本机 ComfyUI 地址");
      const reply=await require("uxp").shell.openExternal(this.comfy,this.t("Open Web UI to create custom workflows"));
      if (reply) throw Error(reply);
      const known=new Set(this.items.filter(r=>r.source==="remote").map(key)), epoch=this.serial;
      for (let i=0;i<150 && this.active && this.serial===epoch;i++) {
        await new Promise(resolve=>setTimeout(resolve,2000));
        if (!this.active || this.serial!==epoch) break;
        const entries=await (await this.api("/workflows")).json() as Reference[];
        const next=entries.find(r=>r.source==="remote" && !known.has(key(r)));
        if (next) {await this.reload(next,true); break;}
      }
    });
    const split=el("graphSplitter");
    let drag:{y:number;height:number}|undefined;
    split.addEventListener("pointerdown",e=>{drag={y:e.clientY,height:this.state.height};split.setPointerCapture?.(e.pointerId);});
    split.addEventListener("pointermove",e=>{if(drag)this.resize(drag.height+e.clientY-drag.y);});
    for (const event of ["pointerup","pointercancel"]) split.addEventListener(event,()=>{if(drag)this.persist();drag=undefined;});
    split.addEventListener("keydown",e=>{if(e.key==="ArrowUp"||e.key==="ArrowDown"){e.preventDefault();this.resize(this.state.height+(e.key==="ArrowUp"?-10:10));this.persist();}});
  }
  private t(s:string) {return this.tr(s,s);}
  private resize(height:number) {
    this.state.height=Math.max(26,Math.min(height,Math.max(52,document.body.clientHeight-120)));
    el("graphParams").style.height=this.state.height+"px";
  }
  get mode() {return this.state.mode;}
  restoreParameters(metadata:Record<string,unknown>){
    const ref=this.state.selected;
    if(!ref || !this.definition)return;
    const values=this.state.params.get(key(ref));
    if(!values)return;
    for(const p of this.definition.parameters){
      const v=metadata[p.name];
      if(typeof v===typeof values[p.name] && (typeof v==="string" || typeof v==="boolean" || typeof v==="number"))values[p.name]=v;
    }
    this.renderForm();this.persist();
  }
  private persist() {
    if(!this.documents || this.doc===undefined || !this.state.loaded)return;
    const {selected,params,mode,height,embedded}=this.state;
    if(selected && selected.id!==embedded?.id)return;
    void this.documents.write(this.doc,{version:1,selected,graph:embedded?.graph,params:Object.fromEntries(params),mode,height})
      .catch(e=>this.error(String(e)));
  }
  get valid() {return this.online && !!this.definition && !this.definition.validation;}
  get request():GraphRequest {
    if (!this.valid || !this.state.selected) throw Error("请选择有效的工作流");
    const ref=this.state.selected;
    return {...ref,revision:this.definition!.revision,params:{...this.state.params.get(key(ref))},mode:this.mode};
  }
  output(doc:number,text:Texts) {const state=this.docs.get(doc);if(state) state.outputs=text;this.changed();}
  private async save(id:string,graph:object,overwrite:boolean) {
    const state=this.state;
    const result=await (await this.api("/workflows","POST",JSON.stringify({id,graph,overwrite}))).json();
    if(this.state!==state || !this.active)return;
    this.edit=false; await this.reload({source:"local",id:result.id},true);
  }
  private async reload(preferred?:Reference,save=false) {
    const epoch=++this.serial;
    this.definition=undefined;this.formKey="";this.changed();
    const state=this.state;
    if(!state.loaded && this.documents && this.doc!==undefined){
      const stored=await this.documents.read(this.doc);
      if(epoch!==this.serial)return;
      if(stored){
        state.selected=stored.selected;state.mode=stored.mode;state.height=stored.height;
        state.params=new Map(Object.entries(stored.params));
        if(stored.graph && stored.selected)state.embedded={id:stored.selected.id,graph:stored.graph};
      }
    }
    state.loaded=true;preferred??=state.selected;
    const items:Reference[]=await (await this.api("/workflows")).json();
    if(epoch!==this.serial)return;
    let matching=items.find(r=>preferred && key(r)===key(preferred)) || items.find(r=>r.id===preferred?.id);
    this.documentEntry=undefined;
    if(!matching && preferred && state.embedded?.id===preferred.id){
      this.documentEntry=state.embedded;
      matching={source:"document",id:preferred.id};items.push(matching);
    }
    if(matching && preferred && key(matching)!==key(preferred)){
      const saved=state.params.get(key(preferred));
      if(saved)state.params.set(key(matching),saved);
    }
    this.items=items;
    const selectBox=select("workflow");selectBox.innerHTML="";
    items.forEach((r,i)=>option(selectBox,String(i),r.source==="document" ? "Embedded Workflow ("+this.documents?.name(this.doc!)+")" : r.id));
    await this.choose(matching || items[0],save);
  }
  private async choose(ref?:Reference,save=false) {
    const epoch=++this.serial;
    this.definition=undefined;this.formKey="";this.state.selected=ref;this.changed();
    if (!ref) {if(save)this.persist();return;}
    const request=ref.source==="document"?{...ref,graph:this.documentEntry?.graph}:ref;
    const def:Definition=await (await this.api("/workflows/describe","POST",JSON.stringify(request))).json();
    if (this.serial!==epoch) return;
    // The library definition can change while the document is closed. Only restore
    // parameters still declared by the current graph with a compatible value.
    const saved=this.state.params.get(key(ref));
    if(saved){
      const values:GraphValues=Object.create(null);
      for(const p of def.parameters){
        const v=saved[p.name];
        if(v!==undefined && (p.default===null || typeof v===typeof p.default))
          values[p.name]=typeof v==="number" && p.kind.startsWith("number_") ?
            Math.max(p.min!,Math.min(p.max!,p.kind==="number_int"?Math.round(v):v)) : v;
      }
      this.state.params.set(key(ref),values);
    }
    this.definition=def;this.state.embedded={id:ref.id,graph:def.graph};
    const selectedIndex=this.items.findIndex(i=>key(i)===key(ref));
    select("workflow").value=String(selectedIndex);
    this.changed();if(save)this.persist();
  }
  update(doc:number|undefined,online:boolean,comfy:string,styles:PickerStyle[],layers:LayerChoice[],
      lang:string,live:boolean,hasLive:boolean) {
    const entering=inGraph() && (!this.active || doc!==this.doc || online!==this.online);
    if (!inGraph()) {
      if(this.active){this.serial++;this.edit=false;this.popup.close();this.definition=undefined;this.formKey="";}
      if(this.active){
        for(const id of ["graphToolbar","graphEdit","graphParams","graphSplitter","graphModeMenu","graphOutputs","graphStyleSlot","graphApplyLive"])visible(id,false);
        el("livePromptRow").style.display="flex";
      }
      this.active=false;return;
    }
    this.active=true;this.online=online;this.comfy=comfy;this.styles=styles;this.layers=layers;
    if(doc!==this.doc || entering){
      if(doc!==undefined && !this.docs.has(doc))this.docs.set(doc,newState());
      this.state=this.docs.get(doc!) || newState();this.doc=doc;this.edit=false;this.popup.close();
    }
    if (entering && online) {void this.reload().catch(e=>this.error(String(e)));return;}
    if(entering && !online){this.serial++;this.definition=undefined;this.items=[];select("workflow").innerHTML="";}
    visible("graphToolbar",!this.edit);visible("graphEdit",this.edit);
    for(const [id,label] of Object.entries({importWorkflow:"Import workflow from file",saveWorkflow:"Save workflow to file",
      deleteWorkflow:"Delete the currently selected workflow",openComfy:"Open Web UI to create custom workflows",
      graphSettings:"Open settings",graphSaveYes:"Apply",graphSaveNo:"Cancel",graphApplyLive:"Create a new layer with the current result"}))tip(el(id),this.t(label));
    button("importWorkflow").disabled=!online;button("openComfy").disabled=!online;
    button("saveWorkflow").disabled=!this.definition;button("deleteWorkflow").disabled=!this.definition || this.state.selected?.source!=="local";
    const synced=!!this.definition?.style_prompt;
    visible("mainStyleSlot",false);visible("graphStyleSlot",synced);if(synced)el("graphStyleSlot").appendChild(el("styleRow"));
    visible("livePromptRow",synced);visible("modeFace",true);
    visible("graphApplyLive",this.mode==="live");button("graphApplyLive").disabled=!hasLive;
    const label=this.mode==="animation"?"Generate Animation":this.mode==="regular"?"Generate":live?"Stop Generating":"Start Generating";
    el("generateLabel").textContent=this.t(label);
    const image=el("generateIcon"), src="assets/"+(this.mode==="animation"?"workspace-animation":this.mode==="regular"?"generate":live?"pause":"play")+"-dark.png";
    if(image.getAttribute("src")!==src)image.setAttribute("src",src);
    if(lang!==this.locale || !el("graphModeMenu").children.length){
      this.locale=lang;
      const menu=el("graphModeMenu");menu.innerHTML="";
      for(const [mode,label,art] of modes){
        const b=popupItem(this.t(label),art,this.mode===mode,()=>{
          this.state.mode=mode;this.popup.close(true);this.changed();this.persist();
        });
        b.setAttribute("data-mode",mode);menu.appendChild(b);
      }
    }
    for (const item of Array.from(el("graphModeMenu").children))
      item.setAttribute("aria-selected",String(item.getAttribute("data-mode")===this.mode));
    const formKey=JSON.stringify([doc,this.state.selected,this.definition?.revision,lang,layers,styles.map(s=>[s.id,s.name])]);
    if(formKey!==this.formKey){this.formKey=formKey;this.renderForm();}
    const outputs=this.state.outputs, outputKey=JSON.stringify([outputs,this.outputOpen,lang]);
    visible("graphOutputs",Object.keys(outputs).length>0,"block");
    if(this.outputKey!==outputKey){
      this.outputKey=outputKey;
      const root=el("graphOutputs");root.innerHTML="";
      if(Object.keys(outputs).length){
        const toggle=createPanelButton();toggle.textContent=(this.outputOpen?"▾ ":"▸ ")+this.t("Text Output");
        toggle.addEventListener("click",()=>{this.outputOpen=!this.outputOpen;this.changed();});root.appendChild(toggle);
        if(this.outputOpen)for(const out of Object.values(outputs)){
          const name=document.createElement("label");name.textContent=out.name;root.appendChild(name);
          const value=document.createElement("textarea");value.readOnly=true;value.value=out.text;root.appendChild(value);
        }
      }
    }
    if(this.definition?.validation)el("documentState").textContent=this.t(this.definition.validation).replace("{names}",this.definition.duplicates.join(", "));
  }
  private renderForm() {
    const root=el("graphParams"), def=this.definition;
    root.innerHTML="";visible("graphParams",!!def?.parameters.length,"block");visible("graphSplitter",!!def?.parameters.length);
    if(!def || !def.parameters.length || !this.state.selected)return;
    root.style.height=this.state.height+"px";
    const refKey=key(this.state.selected);
    const values=this.state.params.get(refKey) || Object.create(null) as Record<string,Value>;
    this.state.params.set(refKey,values);
    const reset=(group?:string)=>{
      for(const p of def.parameters)if((group===undefined || group===p.group) && p.default!==null && p.kind!=="style")delete values[p.name];
      this.renderForm();this.persist();
    };
    const header=(group?:string)=>{
      const row=document.createElement("div");row.className="graphHeader";
      const name=group ? createPanelButton() : document.createElement("span");const stateKey=JSON.stringify([this.doc,refKey,group]);
      const groupEnd=def.parameters.findIndex((p,i)=>p.group===group && def.parameters[i+1]?.group!==group)+1;
      const collapsed=this.collapsed.get(stateKey) ?? groupEnd>=7;
      name.textContent=group ? (collapsed?"▸ ":"▾ ")+group : this.t("Workflow Parameters");row.appendChild(name);
      if(group)name.addEventListener("click",()=>{this.collapsed.set(stateKey,!collapsed);this.renderForm();});
      if(!group || !collapsed){
        const face=document.createElement("div");face.className="commandFace";
        const b=createPanelButton("commandHit graphReset");
        const art=document.createElement("div");art.className="commandArt";art.setAttribute("aria-hidden","true");art.appendChild(icon("reset",16));
        tip(b,this.t(group?"Reset all parameters in this group":"Reset all parameters to their default values"));
        b.addEventListener("click",()=>reset(group));face.appendChild(b);face.appendChild(art);row.appendChild(face);
      }
      root.appendChild(row);return collapsed;
    };
    header();
    let previous="",hidden=false;
    for(const p of def.parameters){
      if(p.group!==previous){previous=p.group;hidden=header(p.group);}
      const row=document.createElement("div");row.className="graphParam"+(p.group?" grouped":"");
      const label=document.createElement("label");label.textContent=p.label;row.appendChild(label);
      const options=p.kind==="style"?this.styles.map(s=>[s.id,s.name]):p.kind.endsWith("_layer")?
        this.layers.map(l=>[String(l.id),l.name]):p.choices?.map(s=>[s,s]);
      let value=values[p.name] ?? p.default ?? "";
      const control=options?document.createElement("select"):p.kind.startsWith("prompt_")?document.createElement("textarea"):document.createElement("input");
      control.setAttribute("data-graph-param",p.name);control.setAttribute("aria-label",p.label);
      if(options){
        options.forEach(([v,title])=>option(control as HTMLSelectElement,v!,title!));
        if(!options.some(([v])=>v===String(value)))value=options[0]?.[0] || "";
      }else if(p.kind==="toggle"){
        (control as HTMLInputElement).type="checkbox";(control as HTMLInputElement).checked=Boolean(value);
      }else if(p.kind.startsWith("number_")){
        const input=control as HTMLInputElement;input.type="number";input.min=String(p.min);input.max=String(p.max);
        const delta=p.max!-p.min!, digits=delta>0?Math.ceil(-Math.log10(delta/20)):0;
        input.step=String(p.kind==="number_int"?1:delta ? Math.round(delta/20*10**digits)/10**digits : 1);
        if((p.kind==="number_int" && delta<=200) || (p.kind==="number_float" && delta>=.1 && delta<=100)){
          const slider=document.createElement("sp-slider") as HTMLInputElement;
          for(const [k,v] of Object.entries({min:input.min,max:input.max,step:p.kind==="number_int"?"1":"0.01",value:String(value)}))slider.setAttribute(k,v);
          slider.addEventListener("input",()=>{input.value=String(slider.value);values[p.name]=Number(slider.value);});
          slider.addEventListener("change",()=>{values[p.name]=Number(slider.value);this.persist();});
          input.addEventListener("change",()=>slider.setAttribute("value",input.value));row.appendChild(slider);
        }
      }else if(p.kind.startsWith("prompt_")){
        control.setAttribute("placeholder",this.t(p.kind==="prompt_positive"?"Describe the content you want to see, or leave empty.":"Describe content you want to avoid."));
        (control as HTMLTextAreaElement).addEventListener("keydown",e=>{if(e.key==="Enter" && e.shiftKey){e.preventDefault();this.generate();}});
      }
      control.value=String(value);values[p.name]=p.kind.endsWith("_layer")?Number(value):value;
      const change=()=>{
        if(p.kind.startsWith("number_")){
          const parsed=Number(control.value);
          if(control.value.trim()!=="" && Number.isFinite(parsed))values[p.name]=Math.max(p.min!,Math.min(p.max!,p.kind==="number_int"?Math.round(parsed):parsed));
        }else values[p.name]=p.kind==="toggle"?(control as HTMLInputElement).checked:p.kind.endsWith("_layer")?Number(control.value):control.value;
      };
      const edit=()=>{change();this.persist();};
      control.addEventListener("input",edit);control.addEventListener("change",edit);
      if(p.kind.startsWith("number_")){
        const box=document.createElement("div");box.className="graphNumber";box.appendChild(control);
        const stepper=document.createElement("div");stepper.className="stepButtons";
        for(const direction of [1,-1]){
          const face=document.createElement("div");face.className="commandFace stepFace";
          const arrow=createPanelButton("commandHit");
          const art=document.createElement("div");art.className="commandArt";art.setAttribute("aria-hidden","true");
          const glyph=document.createElement("span");glyph.className="stepGlyph";
          glyph.textContent=direction===1?"▴":"▾";art.appendChild(glyph);
          arrow.setAttribute("aria-label",p.label+(direction===1?" +":" −"));
          arrow.addEventListener("click",()=>{
            const input=control as HTMLInputElement;
            const next=Number(input.value)+direction*Number(input.step);
            input.value=String(Math.max(p.min!,Math.min(p.max!,Number(next.toPrecision(12)))));
            input.dispatchEvent(new Event("change",{bubbles:true}));
          });
          face.appendChild(arrow);face.appendChild(art);stepper.appendChild(face);
        }
        box.appendChild(stepper);row.appendChild(box);
      }else row.appendChild(control);
      if(hidden)row.style.display="none";root.appendChild(row);
    }
  }
}
