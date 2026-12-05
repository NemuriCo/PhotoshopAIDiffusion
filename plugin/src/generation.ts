import {Bounds} from "./host.js";

type Translate = (zh:string, en:string) => string;
export type ModeStyle = {id:string; edit:boolean; edit_style:string; can_seamless:boolean; can_focus:boolean};
type ContextLayer = {id:number; name:string; bounds:Bounds};
type Choice = {mode:string; editing?:boolean; key:string; icon:string; disabled?:boolean};
type State = {mode:string; editing:boolean; fill:string; seamless:boolean; focus:boolean; context:string};
const field = (id:string) => document.getElementById(id) as HTMLInputElement;
const defaultState = (): State => ({mode:"automatic",editing:false,fill:"neutral",seamless:true,focus:false,context:"automatic"});
const operations: Record<string,string> = {automatic:"Default (Auto-detect)",fill:"Fill",expand:"Expand",
  add_object:"Add Content",remove_object:"Remove Content",replace_background:"Replace Background",custom:"Generate (Custom)"};

export function modeChoices(selection:boolean, refine:boolean, pureEdit:boolean, canEdit:boolean): Choice[] {
  const normal = refine ? "Refine" : "Generate";
  if (pureEdit) return [{mode:"automatic",key:"Edit",icon:"edit"}, {mode:"custom",key:"Edit (Custom)",icon:"inpaint-custom"}];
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
  private key = "";
  private prompts = new Map<string,[string,string]>();
  private signature = "";
  private open = false;
  private layers:ContextLayer[] = [];
  constructor(private tr:Translate, private changed:()=>void) {
    field("mode").addEventListener("click",()=>{if (field("workspace").value==="custom") return; this.open=!this.open; this.changed();});
    field("fillMethod").addEventListener("change",()=>{this.state.fill=field("fillMethod").value;});
    field("contextMethod").addEventListener("change",()=>{this.state.context=field("contextMethod").value;});
    field("seamless").addEventListener("change",()=>{this.state.seamless=field("seamless").checked;});
    field("focusMask").addEventListener("change",()=>{this.state.focus=field("focusMask").checked;});
    field("customEdit").addEventListener("change",()=>{this.state.editing=field("customEdit").checked;this.changed();});
  }
  editing(base?:ModeStyle) { return !!base && (base.edit || (!!base.edit_style && this.state.editing)); }
  toggleEdit() { this.state.editing = !this.state.editing; this.changed(); }
  refresh(id:number|undefined, base:ModeStyle|undefined, styles:ModeStyle[], selection:string|undefined,
          refine:boolean, upscale:boolean, layers:ContextLayer[], locale:string) {
    if (id !== undefined && !this.docs.has(id)) this.docs.set(id,defaultState());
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
    const show=!upscale && (!!selection || canToggle);
    const custom=!!selection && this.state.mode==="custom" && !upscale;
    field("modeFace").style.display=show?"flex":"none";
    field("customInpaint").style.display=custom?"flex":"none";
    const signature=JSON.stringify([id,base?.id,active?.id,canToggle,base?.edit,active?.can_focus,active?.can_seamless,
      editing,this.state.mode,refine,selection,upscale,locale,custom?layers.map(l=>[l.id,l.name]):[]]);
    if (this.signature!==signature) {
      this.signature=signature; this.open=false;
      const menu=field("modeMenu"); menu.innerHTML="";
      const choices=modeChoices(!!selection,refine,!!base?.edit,!!base?.edit_style);
      for (const item of choices) {
        const button=document.createElement("button"), icon=document.createElement("img");
        icon.setAttribute("src","assets/"+item.icon+"-dark.png"); icon.setAttribute("width","16"); icon.setAttribute("height","16");
        const label=document.createElement("span"); label.textContent=this.tr(item.key,item.key);
        button.appendChild(icon); button.appendChild(label); button.disabled=!!item.disabled;
        button.addEventListener("click",()=>{
          this.state.mode=item.mode;
          if (item.editing!==undefined) this.state.editing=item.editing;
          this.open=false; this.changed();
        });
        menu.appendChild(button);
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
    field("modeMenu").style.display=show && this.open?"flex":"none";
    if (!upscale) {
      const mode=this.resolved(selection);
      const label=editing?"Edit":refine?"Refine":!selection?"Generate":mode==="custom"?"Generate":operations[mode]!;
      field("generateLabel").textContent=this.tr(label,label)+(custom?" "+this.tr("（自定义）","(Custom)"):"");
      field("generateIcon").setAttribute("src","assets/"+(custom?"inpaint-custom":editing?"edit":refine?"refine":
        selection?"inpaint-"+mode:"workspace-generation")+"-dark.png");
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
    return {mode:s.mode, custom:{fill:s.fill,seamless:s.seamless,focus:s.focus},
      context:layer?"layer_bounds":Number(s.context)?"automatic":s.context,layer:layer?.bounds};
  }
}
