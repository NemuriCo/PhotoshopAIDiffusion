import {createPanelButton} from "./panel-button.js";
export type JobMetadata=Record<string,unknown>;
export type HistoryBatch={id:string;order:number;createdAt:number};
export type HistoryEntry={id:string;name:string;preview:string;settings:string;timestamp?:number;seed?:number|null;
  metadata?:JobMetadata;used?:boolean;title?:string;groupKey?:string;batch?:HistoryBatch;thumbWidth?:number;thumbHeight?:number};
type HistoryGroup<T>={items:T[];time:number};
type HistoryScroll<T>={top:number;anchor?:{item:T;offset:number}};
type Operation="prompt"|"evaluated"|"translated"|"strength"|"style"|"seed"|"info"|"save"|"discard"|"clear";
const menuItems=[
  ["prompt","Copy Prompt"],["evaluated","Copy Prompt (Evaluated)"],["translated","Copy Prompt Translation"],["strength","Copy Strength"],
  ["style","Copy Style"],["seed","Copy Seed"],["info","Info to Clipboard"],
  ["save","Save Image"],["discard","Discard Image"],["clear","Clear History"],
] as const;
const labels:Record<string,string>={prompt:"Prompt",prompt_eval:"Prompt (Evaluated)",negative_prompt:"Negative Prompt",
  negative_prompt_eval:"Negative Prompt (Evaluated)",style:"Style",strength:"Strength",checkpoint:"Model",loras:"LoRA",
  sampler:"Sampler",steps:"Sampler Steps",guidance:"Guidance Strength (CFG Scale)",control:"Control Layers"};
const div=(cls:string)=>{const e=document.createElement("div");e.className=cls;return e;};
const icon=(src:string,size:number)=>{const i=document.createElement("img");i.setAttribute("src","assets/"+src);
  i.setAttribute("width",String(size));i.setAttribute("height",String(size));return i;};
function actionFace(label:string,art:string,fn:()=>void,cls:string){
  const face=div("commandFace "+cls), display=div("commandArt"), hit=createPanelButton("commandHit");hit.setAttribute("aria-label",label);display.appendChild(icon(art+"-dark.png",16));
  if(cls==="historyApply"){const span=document.createElement("span");span.textContent=label;display.appendChild(span);}
  hit.addEventListener("click",e=>{e.stopPropagation();fn();});face.appendChild(hit);face.appendChild(display);return face;
}

const entryTime=(item:HistoryEntry)=>item.batch?.createdAt ?? item.timestamp ?? 0;

function newestGroups<T extends HistoryEntry>(entries:T[]) {
  const groups:HistoryGroup<T>[]=[];
  const batches=new Map<string,HistoryGroup<T>>();
  let legacy: {key:string;group:HistoryGroup<T>} | undefined;
  for(const item of entries){
    const time=entryTime(item);
    let group:HistoryGroup<T> | undefined;
    if(item.batch){
      legacy=undefined;
      group=batches.get(item.batch.id);
      if(!group){
        group={items:[],time};
        batches.set(item.batch.id,group);
        groups.push(group);
      }
    }else{
      // Older PSDs identify consecutive results by their displayed parameters.
      const key=JSON.stringify([item.title ?? item.name,item.metadata || {},item.groupKey]);
      if(legacy?.key===key)group=legacy.group;
      else{
        group={items:[],time};
        legacy={key,group};
        groups.push(group);
      }
    }
    group.items.push(item);
    group.time=Math.max(group.time,time);
  }
  for(const group of batches.values())group.items.sort((a,b)=>a.batch!.order-b.batch!.order);
  return groups.reverse().sort((a,b)=>b.time-a.time);
}

export class HistoryView<T extends HistoryEntry>{
  private selected:T[]=[];
  private previous?:T;
  private anchor?:T;
  private menuItem?:T;
  private lastClick?:{item:T;time:number};
  private entries:T[]=[];
  private groupButtons=new Map<T,HTMLElement>();
  private renderedUse=new Map<T,boolean>();
  private covered:HTMLElement[]=[];
  private savedScroll?:HistoryScroll<T>;
  private pendingScroll?:HistoryScroll<T>;
  private scrollTimer?:ReturnType<typeof setTimeout>;
  constructor(private root:HTMLElement,private menu:HTMLElement,private t:(s:string)=>string,
    private preview:(item?:T)=>void,private apply:(items:T[])=>void,private command:(op:Operation,items:T[],confirm:boolean)=>void,
    private enabled:(op:Operation,item:T)=>boolean,
    private styleName:(id:string)=>string){
    root.addEventListener("keydown",e=>{
      if(e.key==="Delete"){e.preventDefault();if(this.selected.length)this.command("discard",[...this.selected],false);}
      if(e.key===" "){e.preventDefault();this.set(this.selected.length?[]:this.previous&&this.entries.includes(this.previous)?[this.previous]:[]);}
      if(e.key==="Escape")this.close();
    });
    document.addEventListener("pointerdown",e=>{if(this.menuItem && !menu.contains(e.target as Node))this.close();});
    root.addEventListener("scroll",()=>{if(this.menuItem)this.close();});
  }
  private set(items:T[]){
    this.selected=items;if(items[0])this.previous=items[0];
    this.decorate();this.preview(items[0]);this.root.focus();
  }
  private close(){
    this.menuItem=undefined;this.menu.style.display="none";
    for(const field of this.covered)field.removeAttribute("data-history-covered");
    this.covered=[];
  }
  private open(item:T,face:HTMLElement){
    if(!this.selected.includes(item))this.set([item]);
    this.close();this.menuItem=item;this.menu.innerHTML="";
    for(const [op,label] of menuItems){
      if(op==="save" || op==="clear")this.menu.appendChild(div("historySeparator"));
      const row=div("historyMenuRow"),caption=document.createElement("span");
      const b=createPanelButton("historyHit");b.textContent=this.t(label);b.setAttribute("data-history-command",op);b.disabled=!this.enabled(op,item);
      caption.textContent=b.textContent;if(b.disabled)row.className+=" disabled";
      if(op==="save" && b.disabled)b.title=this.t("Save as separate image to the same folder as the document.\nMust save the document first!");
      b.addEventListener("click",()=>{const items=[...this.selected];this.close();this.command(op,items,true);});
      row.appendChild(b);row.appendChild(caption);this.menu.appendChild(row);
    }
    this.menu.style.display="flex";
    const r=face.getBoundingClientRect(),m=this.menu.getBoundingClientRect();
    const parent=document.getElementById("panelLayout") || document.body, viewport=parent.getBoundingClientRect();
    const left=Math.max(0,Math.min(r.left,viewport.right-m.width));
    const top=Math.max(0,Math.min(r.bottom,viewport.bottom-m.height));
    this.menu.style.left=left+"px";this.menu.style.top=top+"px";
    // UXP native text editors paint above ordinary overlays, even with a higher z-index.
    for(const field of Array.from(parent.querySelectorAll<HTMLElement>("input,textarea"))){
      const b=field.getBoundingClientRect();
      if(b.width && b.height && b.left<left+m.width && b.right>left && b.top<top+m.height && b.bottom>top){
        field.setAttribute("data-history-covered","true");this.covered.push(field);
      }
    }
  }
  private decorate(){
    for(const [item,face] of this.groupButtons){
      const pressed=String(this.selected.includes(item)), hit=face.children[0]!;
      if(hit.getAttribute("aria-pressed")!==pressed){
        face.className="historyThumb"+(pressed==="true"?" historySelected":"");
        hit.setAttribute("aria-pressed",pressed);
      }
      const actions=face.children[face.children.length-1] as HTMLElement;
      const display=item===this.selected[0]?"flex":"none";
      if(actions.style.display!==display)actions.style.display=display;
    }
  }
  followsResult(item:T) {
    const top=this.savedScroll?.top ?? this.pendingScroll?.top ?? this.root.scrollTop ?? 0;
    return top<5 && this.entries.every(entry=>entryTime(entry)<=entryTime(item));
  }
  rememberScroll() { this.savedScroll ??= this.pendingScroll ?? this.readScroll(); }
  restoreScroll() {
    if(!this.savedScroll)return;
    const position=this.savedScroll;
    this.savedScroll=undefined;
    this.restoreAfterLayout(position);
  }
  resetScroll() {
    if(this.savedScroll)this.savedScroll={top:0};
    this.restoreAfterLayout({top:0});
  }
  private readScroll(remaining?:Set<T>):HistoryScroll<T> {
    const top=this.root.scrollTop || 0;
    if(top<5)return {top:0};
    const viewportTop=this.root.getBoundingClientRect().top;
    for(const [item,face] of this.groupButtons){
      if(remaining && !remaining.has(item))continue;
      const rect=face.getBoundingClientRect();
      if(rect.bottom>viewportTop)return {top,anchor:{item,offset:rect.top-viewportTop}};
    }
    return {top};
  }
  private restoreAfterLayout(position:HistoryScroll<T>) {
    clearTimeout(this.scrollTimer);
    if(position.top===0){
      this.pendingScroll=undefined;
      this.root.scrollTop=0;
      return;
    }
    this.pendingScroll=position;
    // Photoshop updates the thumbnail rectangles after it lays out the rebuilt grid.
    this.scrollTimer=setTimeout(()=>{
      this.pendingScroll=undefined;
      if(this.savedScroll)return;
      const anchor=position.anchor;
      const face=anchor && this.groupButtons.get(anchor.item);
      const top=face && anchor
        ? this.root.scrollTop+face.getBoundingClientRect().top-this.root.getBoundingClientRect().top-anchor.offset
        : position.top;
      this.root.scrollTop=Math.max(0,Math.min(top,this.root.scrollHeight-this.root.clientHeight));
    },40);
  }
  show(entries:T[],active?:T){
    const unchanged=entries.length===this.entries.length &&
      entries.every((item,index)=>item===this.entries[index] && !!item.used===this.renderedUse.get(item));
    this.entries=entries;
    this.selected=this.selected.filter(e=>entries.includes(e));
    if(this.selected[0]!==active)this.selected=active?[active]:[];
    if(unchanged){this.decorate();return;}
    this.close();
    this.renderedUse.clear();
    const position=this.savedScroll ?? this.pendingScroll ?? this.readScroll(new Set(entries));
    this.root.innerHTML="";this.groupButtons.clear();
    const groups=newestGroups(entries), ordered=groups.flatMap(group=>group.items);
    for(const {items} of groups){
      const first=items[0]!;
      const data=first.metadata || {},title=first.title ?? first.name, amount=Number(data.strength ?? 1);
      const h=div("historyHeader"),text=document.createElement("span");
      const d=new Date(first.batch?.createdAt ?? first.timestamp ?? Date.now()),time=[d.getHours(),d.getMinutes()].map(n=>String(n).padStart(2,"0")).join(":");
      text.textContent=time+" - "+(amount===1?"":Math.round(100*amount)+"% - ")+(title || "<no prompt>");
      h.title=String(data.prompt ?? "");h.appendChild(text);this.root.appendChild(h);
      for(const item of items)this.addEntry(item,ordered);
    }
    this.decorate();
    if(!this.savedScroll)this.restoreAfterLayout(position);
  }
  private addEntry(item:T,ordered:T[]){
    this.renderedUse.set(item,!!item.used);
    const title=item.title ?? item.name;
    const face=div("historyThumb"), hit=createPanelButton("historyHit"), picture=document.createElement("img");
    const ratio=(item.thumbWidth || 1)/(item.thumbHeight || 1);
    face.style.width=Math.round(100*Math.min(ratio,1)+6)+"px";
    face.style.height=Math.round(Math.max(48,100*Math.min(1/ratio,1))+5)+"px";
    hit.title=this.info(item);hit.setAttribute("aria-label",title||"<no prompt>");
    picture.className="historyImage";picture.setAttribute("src",item.preview);picture.setAttribute("alt",title);
    picture.style.width=Math.round(100*Math.min(ratio,1))+"px";picture.style.height=Math.round(100*Math.min(1/ratio,1))+"px";
    const tint=div("historyTint");
    tint.style.width=picture.style.width;tint.style.height=picture.style.height;
    face.appendChild(hit);face.appendChild(picture);face.appendChild(tint);
    if(item.used){const star=icon("star.png",14);star.className="historyStar";face.appendChild(star);}
    const actions=div("historyActions");
    actions.appendChild(actionFace(this.t("Apply"),"apply",()=>this.apply([...this.selected]),"historyApply"));
    if(parseInt(face.style.width)>=58)actions.appendChild(actionFace(this.t("Context"),"context",()=>this.open(item,face),"historyContext"));
    face.appendChild(actions);this.groupButtons.set(item,face);
    hit.addEventListener("click",e=>{
      this.close();
      if(!e.shiftKey && !e.ctrlKey && (e.detail===2 || this.lastClick?.item===item && Date.now()-this.lastClick.time<300)){
        this.lastClick=undefined;this.set([item]);this.apply([item]);return;
      }
      this.lastClick={item,time:Date.now()};
      if(e.shiftKey && this.anchor && ordered.includes(this.anchor)){
        const a=ordered.indexOf(this.anchor),b=ordered.indexOf(item);this.set(ordered.slice(Math.min(a,b),Math.max(a,b)+1));
      }else{
        this.anchor=item;
        this.set(e.ctrlKey?(this.selected.includes(item)?this.selected.filter(i=>i!==item):[...this.selected,item]):
          this.selected.includes(item)?[]:[item]);
      }
    });
    const context=(e:Event)=>{e.preventDefault();this.open(item,face);};
    hit.addEventListener("contextmenu",context);
    hit.addEventListener("pointerup",e=>{if(e.button===2)context(e);});
    this.root.appendChild(face);
  }
  private info(item:T){
    const data=item.metadata || {},title=item.title || item.name || "<no prompt>", amount=Number(data.strength ?? 1);
    const lines=[(title.length>70?title.slice(0,66)+"...":title)+(amount!==1?" @ "+Math.round(amount*100)+"%":""),"",
      this.t("Click to toggle preview, double-click to apply."),""];
    for(const [k,value] of Object.entries(data)){
      if(!labels[k] || Array.isArray(value)&&!value.length)continue;
      let formatted=value;
      if(k==="style")formatted=this.styleName(String(value));
      if(k==="loras" && Array.isArray(value))formatted=value.filter(v=>v.enabled!==false).map(v=>v.name+" ("+(v.weight ?? v.strength ?? "?")+")").join(" | ");
      if(k==="control" && Array.isArray(value))formatted=value.map(v=>v.mode+": "+String(v.image ?? "").slice(0,30)+" @"+(v.strength ?? "?")).join(" | ");
      lines.push(this.t(labels[k]!)+": "+formatted);
    }
    if(item.seed!=null)lines.push(this.t("Seed")+": "+item.seed);
    return lines.join("\n");
  }
}
