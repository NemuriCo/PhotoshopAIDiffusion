import type {Host} from "./host.js";

export type GraphRef = {id:string; source:"remote"|"local"|"document"};
export type GraphValues = Record<string,string|boolean|number>;
export type SavedGraph = {version:1; selected?:GraphRef; graph?:object; params:Record<string,GraphValues>;
  mode:"regular"|"live"|"animation"; height:number};

const property="photoshopAIDiffusion";
const target=(id:number)=>[{_property:"generatorSettings"},{_ref:"document",_id:id}];
const record=(value:unknown):value is Record<string,unknown>=>!!value && typeof value==="object" && !Array.isArray(value);

export class GraphDocuments {
  private pending=new Map<number,Promise<void>>();
  private written=new Map<number,string>();
  private latest=new Map<number,string>();
  constructor(private host:Host) {}
  name(id:number) {return (Array.from(this.host.app.documents).find(d=>d.id===id) as {name?:string}|undefined)?.name || String(id);}

  async read(id:number):Promise<SavedGraph|undefined> {
    await this.pending.get(id);
    const [reply]=await this.host.action.batchPlay([{_obj:"get",_target:target(id)}],{});
    if(!reply || reply._obj==="error")throw Error(String(reply?.message || "无法读取工作流文档设置"));
    const all=reply.generatorSettings;
    if(!record(all) || !(property in all))return;
    const section=all[property];
    if(!record(section) || typeof section.json!=="string")throw Error("工作流文档数据格式无效");
    const state=JSON.parse(section.json);
    if(!record(state) || state.version!==1 || !["regular","live","animation"].includes(String(state.mode)) ||
       typeof state.height!=="number" || !Number.isFinite(state.height) || state.height<0 ||
       !record(state.params) || Object.values(state.params).some(p=>!record(p) ||
         Object.values(p).some(v=>!(typeof v==="string" || typeof v==="boolean" || typeof v==="number"))) ||
       (state.selected!==undefined && (!record(state.selected) || typeof state.selected.id!=="string" ||
         !["remote","local","document"].includes(String(state.selected.source)))) ||
       (state.graph!==undefined && !record(state.graph)))throw Error("无法读取此版本的工作流文档设置");
    this.written.set(id,section.json);
    return state as SavedGraph;
  }

  write(id:number,state:SavedGraph):Promise<void> {
    const json=JSON.stringify(state);
    this.latest.set(id,json);
    // Wait for earlier edits to this document, including an edit that failed in the host.
    const previous=this.pending.get(id);
    const write=async()=>{
      if(this.written.get(id)===json || this.latest.get(id)!==json)return;
      await this.host.core.executeAsModal(async()=>{
        if(this.latest.get(id)!==json)return;
        const [reply]=await this.host.action.batchPlay([{_obj:"set",_target:target(id),property,
          to:{_obj:"null",json}}],{});
        if(!reply || reply._obj==="error")throw Error(String(reply?.message || "无法保存工作流文档设置"));
        this.written.set(id,json);
      },{commandName:"保存工作流参数"});
    };
    const job=previous ? previous.then(write,write) : write();
    this.pending.set(id,job);
    const clear=()=>{if(this.pending.get(id)===job)this.pending.delete(id);};
    job.then(clear,clear);
    return job;
  }
}
