import {backgroundWrite, type Capture, type Host} from "./host.js";
import type {HistoryEntry} from "./history.js";
import type {GraphOutput} from "./graph-host.js";
import type {GraphMode} from "./graph.js";

export type HistoryResult=HistoryEntry & {frame:Capture;state:string;
  graph?:{output:GraphOutput;index:number;mode:GraphMode};
  upscale?:{width:number;height:number};bindControl?:(id:number)=>void;fromDocument?:boolean};
type Row=Omit<HistoryResult,"fromDocument"|"bindControl"|"state">;
type Slot={id:string;rows:Row[];images:Record<string,string>};
type Snapshot={version:1;slots:Slot[]};
const property="photoshopAIDiffusionHistory";
const target=(id:number)=>[{_property:"generatorSettings"},{_ref:"document",_id:id}];
const bytes=(base64:string)=>base64.length/4*3-(base64.endsWith("==")?2:base64.endsWith("=")?1:0);
const index=(row:Row)=>String(row.graph?.index ?? 0);

export function encodeImage(buffer:ArrayBuffer){
  const data=new Uint8Array(buffer);
  let binary="";
  for(let i=0;i<data.length;i+=8192)binary+=String.fromCharCode(...data.subarray(i,i+8192));
  return btoa(binary);
}
export function archivedBody(image:string,canvas?:ArrayBuffer){
  const binary=atob(image), data=new Uint8Array(binary.length+(canvas?.byteLength || 0));
  for(let i=0;i<binary.length;i++)data[i]=binary.charCodeAt(i);
  if(canvas)data.set(new Uint8Array(canvas),binary.length);
  return {length:binary.length,data:data.buffer};
}

export class HistoryDocuments {
  private cache=new Map<number,Snapshot>();
  private pending=new Map<number,Promise<void>>();
  constructor(private host:Host){}
  private async load(id:number):Promise<Snapshot>{
    const cached=this.cache.get(id);
    if(cached)return cached;
    const [reply]=await this.host.action.batchPlay([{_obj:"get",_target:target(id)}],{});
    if(!reply || reply._obj==="error")throw Error(String(reply?.message || "无法读取生成历史"));
    const section=(reply.generatorSettings as Record<string,{json:string}>|undefined)?.[property];
    const state:Snapshot=section?JSON.parse(section.json):{version:1,slots:[]};
    if(state.version!==1 || !Array.isArray(state.slots) || state.slots.some(slot=>
      !slot || typeof slot.id!=="string" || !Array.isArray(slot.rows) || !slot.images ||
      Object.values(slot.images).some(data=>typeof data!=="string" || !data.length || data.length%4!==0) ||
      slot.rows.some(row=>!row || row.id!==slot.id || !row.frame?.area || !row.preview?.startsWith("data:image/png;base64,") ||
        !(index(row) in slot.images))))throw Error("无法读取此版本的文档生成历史");
    // Another load can finish while Photoshop is handling this read.
    if(!this.cache.has(id))this.cache.set(id,state);
    return this.cache.get(id)!;
  }
  async read(id:number):Promise<HistoryResult[]>{
    await this.pending.get(id);
    const state=await this.load(id);
    return state.slots.flatMap(s=>s.rows.map(row=>({...row,frame:{...row.frame,id},fromDocument:true,state:"done"})));
  }
  image(item:HistoryResult,i=item.graph?.index ?? 0){
    return this.cache.get(item.frame.id)?.slots.find(s=>s.id===item.id)?.images[String(i)];
  }
  private async selectDocument(id:number){
    const [reply]=await this.host.action.batchPlay([{_obj:"select",_target:[{_ref:"document",_id:id}]}],{});
    if(!reply || reply._obj==="error")throw Error(String(reply?.message || "无法切换 Photoshop 文档"));
  }
  private change(id:number,edit:(slots:Slot[])=>Slot[]){
    const write=async()=>{
      const old=await this.load(id),slots=edit(old.slots);
      if(slots===old.slots)return;
      const state:Snapshot={version:1,slots};
      const json=JSON.stringify(state);
      await backgroundWrite(this.host,"保存生成历史",async()=>{
        // Photoshop only accepts generatorSettings writes on the active document.
        const activeId=this.host.app.activeDocument?.id;
        const restore=activeId!==undefined && activeId!==id ? activeId : undefined;
        if(restore!==undefined)await this.selectDocument(id);
        try {
          const [reply]=await this.host.action.batchPlay([{_obj:"set",_target:target(id),property,
            to:{_obj:"null",json}}],{});
          if(!reply || reply._obj==="error")throw Error(String(reply?.message || "无法保存文档生成历史"));
          this.cache.set(id,state);
        } finally {
          if(restore!==undefined && this.host.app.activeDocument?.id===id)await this.selectDocument(restore);
        }
      });
    };
    const previous=this.pending.get(id),job=previous?previous.then(write,write):write();
    this.pending.set(id,job);
    const clear=()=>{if(this.pending.get(id)===job)this.pending.delete(id);};
    job.then(clear,clear);
    return job;
  }
  add(items:HistoryResult[],images:Record<string,string>,limit:number){
    const first=items[0]!;
    const rows:Row[]=items.map(item=>{
      const {frame,id,name,preview,settings,timestamp,seed,metadata,used,title,groupKey,batch,thumbWidth,thumbHeight,graph,upscale}=item;
      const {area,width,height,docWidth,docHeight,components,context,selectionSize,inputSize}=frame;
      return {id,name,preview,settings,timestamp,seed,metadata,used,title,groupKey,batch,thumbWidth,thumbHeight,graph,upscale,
        frame:{id:frame.id,area,width,height,docWidth,docHeight,components,context,selectionSize,inputSize}};
    });
    return this.change(first.frame.id,old=>{
      const slots=[...old.filter(s=>s.id!==first.id),{id:first.id,images,rows}];
      const size=(s:Slot)=>Object.values(s.images).reduce((n,data)=>n+bytes(data),0);
      let total=slots.reduce((n,s)=>n+size(s),0);
      while(total>limit && slots.length)total-=size(slots.shift()!);
      return slots;
    });
  }
  update(item:HistoryResult,remove:boolean){
    return this.change(item.frame.id,old=>{
      const slot=old.find(s=>s.id===item.id);
      if(!slot || !slot.rows.some(r=>index(r)===index(item)))return old;
      const rows=remove?slot.rows.filter(r=>index(r)!==index(item)):
        slot.rows.map(r=>index(r)===index(item)?{...r,used:true}:r);
      const images={...slot.images};
      const graph=item.graph,needsAll=graph && (graph.output.batch_mode==="layers" || graph.output.batch_mode==="animation" ||
        graph.output.batch_mode==="default" && graph.mode==="animation");
      if(remove && !needsAll)delete images[index(item)];
      return old.flatMap(s=>s!==slot?[s]:rows.length?[{...s,rows,images}]:[]);
    });
  }
  releaseClosed(open:Set<number>){
    for(const id of this.cache.keys())if(!open.has(id) && !this.pending.has(id))this.cache.delete(id);
  }
}
