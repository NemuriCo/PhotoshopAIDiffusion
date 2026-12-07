import {Layer} from "./host.js";
import {Entry, Folder, PngHost, readBinary, writePng} from "./png-host.js";
import {frameAnimation, frameDelay, importFrameAnimation, importTimelineFrames, seekFrameAnimation,
  timeline, TimelineFrame} from "./recording.js";

type Translate=(zh:string,en:string)=>string;
type Api=(path:string,method?:string,body?:ArrayBuffer|string)=>Promise<Response>;
export type FrameRequest={seed:number;quality:"fast"|"quality";source?:{id:number;path:number[]};replace:string[]};
type Job={download:Promise<ArrayBuffer>;saved:()=>Promise<void>;cancel:()=>Promise<void>};
type SnapshotTransport={limit:number;shared:(oversized:boolean)=>Promise<Folder>};
type KeyframeQuery={layers:number[];start:number;end:number;fps:number};
const input=(id:string)=>document.getElementById(id) as HTMLInputElement;
export const inAnimation=()=>input("workspace").value==="animation";
type Preferences={batch:boolean;quality:FrameRequest["quality"];target:number};
const fresh=():Preferences=>({batch:true,quality:"fast",target:0});
export function animationLayers(layers:ArrayLike<Layer>,prefix:number[]=[]):{layer:Layer;path:number[]}[] {
  const result:{layer:Layer;path:number[]}[]=[];
  Array.from(layers).forEach((layer,i)=>{
    const path=[...prefix,i];
    result.push({layer,path});
    if (layer.kind==="group" && layer.layers) result.push(...animationLayers(layer.layers,path));
  });
  return result;
}

function nonce() {
  // Uniqueness is also enforced by the file provider; never overwrite a previous take.
  return Array.from({length:4},()=>Math.floor(Math.random()*2**32).toString(16).padStart(8,"0")).join("");
}

export class AnimationWorkspace {
  private docs=new Map<number,Preferences>();
  private prefs=fresh();
  private targetList="";
  private previews=new Map<number,string>();
  private previewKey="";
  private reading:Promise<void>=Promise.resolve();
  constructor(private host:PngHost,private api:Api,private tr:Translate,private changed:()=>void,
      private error:(message:string)=>void,private pngUrl:(data:ArrayBuffer)=>string) {
    for (const [id,label,batch] of [["animationBatch","batchModeLabel",true],["animationSingle","frameModeLabel",false]] as const) {
      const select=()=>{
        if (this.prefs.batch===batch) return;
        this.prefs.batch=batch;
        if (this.host.app.documents.length) this.previews.delete(this.host.app.activeDocument.id);
        this.changed();
      };
      input(id).addEventListener("change",()=>{if (input(id).checked) select();});
      input(label).addEventListener("click",select);
    }
    input("animationQuality").addEventListener("change",()=>{
      this.prefs.quality=input("animationQuality").value==="quality"?"quality":"fast"; this.changed();
    });
    input("animationTarget").addEventListener("change",()=>{this.prefs.target=Number(input("animationTarget").value);this.changed();});
  }
  get fast() { return this.prefs.quality==="fast"; }
  refresh(id:number|undefined,revision:string,readTarget:(doc:number,id:number,path:number[],group:boolean)=>Promise<ArrayBuffer|null>) {
    if (!inAnimation()) {this.previewKey="";return;}
    if (id && !this.docs.has(id)) this.docs.set(id,fresh());
    this.prefs=id ? this.docs.get(id)! : fresh();
    const p=this.prefs, t=this.tr;
    input("batchCaption").textContent=t("完整动画","Full Animation");
    input("singleCaption").textContent=t("单帧","Single Frame");
    input("fastOption").textContent=t("快速","Fast");
    input("qualityOption").textContent=t("质量","Quality");
    input("animationQuality").value=p.quality;
    input("animationBatch").checked=p.batch; input("animationSingle").checked=!p.batch;
    input("generateLabel").textContent=p.batch?t("生成动画","Generate Animation"):t("生成单帧","Generate Frame");
    const tip=p.batch?"Generate images from the active layer for all keyframes within start and end time. The active layer must contain an animation!":
      "Generate a single frame from the current canvas and insert it into the target layer.";
    input("generate").title=t(tip,tip);
    const layers=id && this.host.app.documents.length && this.host.app.activeDocument.id===id ?
      animationLayers(this.host.app.activeDocument.layers).filter(e=>["pixel","group","smartObject","video"].includes(e.layer.kind)):[];
    if (!layers.some(e=>e.layer.id===p.target)) p.target=layers[0]?.layer.id||0;
    const caption=t("目标层","Target layer");
    const listKey=JSON.stringify([id,caption,layers.map(e=>[e.layer.id,e.layer.name])]);
    if (listKey!==this.targetList) {
      this.targetList=listKey;
      const menu=input("animationTarget");menu.innerHTML="";
      for (const {layer} of layers) {
        const opt=document.createElement("option");opt.setAttribute("value",String(layer.id));
        opt.textContent=caption+": "+layer.name;menu.appendChild(opt);
      }
    }
    input("animationTarget").value=String(p.target);
    input("animationTarget").style.display=p.batch?"none":"block";
    input("animationDisplay").style.minHeight=p.batch?"0px":"26px";
    const img=document.getElementById("animationImage") as HTMLImageElement;
    const preview=this.previews.get(id!);
    if (preview && img.getAttribute("src")!==preview) img.src=preview;
    img.style.display=preview?"block":"none";
    const target=layers.find(e=>e.layer.id===p.target);
    const key=!p.batch && id && target ? [id,p.target,revision].join(":") : "";
    if (key===this.previewKey) return;
    this.previewKey=key;
    if (!key || !id || !target) return;
    img.style.display="none";this.previews.delete(id);
    this.reading=this.reading.then(async()=>{
      if (this.previewKey!==key) return;
      const bytes=await readTarget(id,target.layer.id,target.path,target.layer.kind==="group");
      if (this.previewKey===key && bytes) this.preview(id,this.pngUrl(bytes));
    }).catch(e=>{if (this.previewKey===key) this.error(String(e));});
  }
  private async seek(doc:number,from:number,to:number,fps:number) {
    if (from===to) return;
    await this.host.core.executeAsModal(async()=>{
      if (this.host.app.activeDocument.id!==doc || (await timeline(this.host)).current!==from)
        throw new Error("动画文档或播放位置已改变");
      const [r]=await this.host.action.batchPlay([{_obj:"set",_target:[{_property:"time"},{_ref:"timeline"}],
        to:{_obj:"timecode",seconds:0,frame:to,frameRate:fps}}],{});
      if (!r || r._obj==="error") throw new Error(String(r?.message || "切换动画帧失败"));
    },{commandName:"切换动画帧"});
  }
  private async readKeyframes(output:Folder, name:string, query:KeyframeQuery, save:(file:Entry)=>Promise<void>, transport:SnapshotTransport) {
    const endpoint="/animation/keyframes";
    if(transport.limit>0){
      const file=await output.createFile(name,{overwrite:false});
      try {
        await save(file);
        if((await file.getMetadata()).size<=transport.limit){
          const data=await readBinary(file);
          if(data.byteLength<=transport.limit){
            const header=Uint8Array.from(JSON.stringify(query),char=>char.charCodeAt(0));
            const body=new Uint8Array(4+header.length+data.byteLength);
            new DataView(body.buffer).setUint32(0,header.length);
            body.set(header,4);body.set(new Uint8Array(data),4+header.length);
            return (await this.api(endpoint,"POST",body.buffer)).json() as Promise<{animated:boolean;frames:number[]}>;
          }
        }
      } finally {await file.delete();}
    }
    const shared=await transport.shared(transport.limit>0);
    const file=await shared.createFile(name,{overwrite:false});
    try {
      await save(file);
      return (await this.api(endpoint,"POST",JSON.stringify({snapshot:name,...query}))).json() as Promise<{animated:boolean;frames:number[]}>;
    } finally {await file.delete();}
  }

  async generate(directory:()=>Promise<Folder>,needsImage:boolean,fullStrength:boolean,seed:number,replace:string[],prompt:string,
      capture:(request:FrameRequest,folder:Folder)=>Promise<{submit:()=>Promise<Job>}>, transport:SnapshotTransport,
      finished?:()=>void) {
    const host=this.host,doc=host.app.activeDocument, id=doc.id;
    const {batch,quality,target}=this.prefs, prefs=this.prefs;
    const selected=doc.activeLayers[0];
    const gif=await frameAnimation(host);
    if (gif && !batch)
      throw new Error(this.tr("帧动画请使用「完整动画」。","Use Full Animation for a frame animation."));
    let path:string|undefined;
    if (batch && !gif) {
      try { path=doc.path; } catch { /* Unsaved document. */ }
      if (!path || (!doc.cloudDocument && !/[\\/]/.test(path))) {
        throw new Error(this.tr("生成动画前必须保存文档。","Document must be saved before generating an animation."));
      }
    }
    const layers=animationLayers(doc.layers);
    const targetLayer=layers.find(e=>e.layer.id===target)?.layer;
    if (!batch && !targetLayer) throw new Error(this.tr("未找到目标层","Target layer not found"));
    const extent={document:id,width:doc.width,height:doc.height,path};
    const {current,first,last,fps}=gif ? {current:gif.current,first:0,last:gif.count-1,fps:0} : await timeline(host);
    const position=async()=>{
      if (!gif) return (await timeline(host)).current;
      const state=await frameAnimation(host);
      return state?.count===gif.count ? state.current : undefined;
    };
    const seek=(from:number,to:number)=>gif ? seekFrameAnimation(host,id,from,to) : this.seek(id,from,to,fps);
    const source=!gif && batch && needsImage && selected ? layers.find(e=>e.layer.id===selected.id) : undefined;
    const checked=async(at:number)=>{
      if (!host.app.documents.length || host.app.activeDocument.id!==id || doc.width!==extent.width || doc.height!==extent.height ||
          (source && doc.activeLayers[0]?.id!==selected?.id) || await position()!==at)
        throw new Error("读取动画时文档、图层或播放位置已改变");
    };
    if (!gif && batch && needsImage && (!source || !fps))
      throw new Error(this.tr("活动图层不包含动画。","The active layer does not contain an animation."));
    const output=await directory();
    await checked(current);
    let keys:number[]|undefined;
    const token=nonce();
    if (source) {
      const {layer}=source;
      const ids=[layer.id,...animationLayers(layer.kind==="group" ? layer.layers || [] : []).map(e=>e.layer.id)];
      const save=(file:Entry)=>host.core.executeAsModal(async()=>{await checked(current);await doc.saveAs.psd(file,{},true);},{commandName:"读取动画关键帧"});
      const plan=await this.readKeyframes(output,"timeline-"+token+".psd",{layers:ids,start:first,end:last,fps},save,transport);
      if (!plan.animated) throw new Error(this.tr("活动图层不包含动画。","The active layer does not contain an animation."));
      if (!fullStrength) keys=plan.frames;
      if (keys?.length===0) throw new Error("播放范围内没有关键帧");
    }
    const folder=await output.createFolder("animation-"+token);
    const jobs:Promise<{file?:Entry;index:number;delay:number;error?:string}>[]=[];
    const submitted:Job[]=[];
    let at=current;
    try {
      const count=batch?(keys?.length ?? last-first+1):1;
      for (let i=0;i<count;i++) {
        const index=batch?(keys?.[i] ?? first+i):current;
        await seek(at,index);at=index;
        await checked(index);
        const delay=gif ? await frameDelay(host) : 0;
        const packet=await capture({seed,quality,source:source?{id:source.layer.id,path:source.path}:undefined,replace:i===0?replace:[]},folder);
        await checked(index);
        const job=await packet.submit();
        submitted.push(job);
        jobs.push(job.download.then(async png=>{
          const file=await writePng(folder,"frame-"+index+".png",png);
          try { await job.saved(); } catch (error) { this.error(String(error)); }
          return {index,file,delay};
        })
          .catch(e=>({index,delay,error:String(e)})));
      }
    } catch (error) {
      await Promise.allSettled(submitted.map(job=>job.cancel()));
      throw new Error(String(error)+" · "+folder.nativePath);
    } finally {
      if (at!==current && host.app.documents.length && host.app.activeDocument.id===id && await position()===at)
        await seek(at,current);
    }
    // Wait outside both the modal section and the panel's submission lock.
    void Promise.all(jobs).then(async rows=>{
      if (gif) {
        const frames=rows.map(({file,delay,error})=>{
          if (!file) throw new Error(error || "动画帧未返回");
          return {file,delay};
        });
        await importFrameAnimation(host,extent,this.tr("生成的帧动画","Generated Frame Animation"),frames,gif.loopCount);
        this.changed();
        return;
      }
      const files:TimelineFrame[]=rows.map((r,i)=>{
        if (!r.file) throw new Error(r.error || "动画帧未返回");
        return {file:r.file,index:r.index,duration:batch?(rows[i+1]?.index ?? last+1)-r.index:1};
      });
      const name=batch?`[Generated] ${first}-${last}: ${prompt}`:`[Generated] ${current}: ${prompt}`;
      const single=batch?undefined:{target:targetLayer!,frame:current};
      const targetId=await importTimelineFrames(host,extent,name,files,single,fps);
      if (batch) prefs.target=targetId;
      this.changed();
    }).catch(e=>this.error(String(e)+" · "+folder.nativePath)).finally(finished);
  }
  preview(id:number,url:string) {this.previews.set(id,url);this.changed();}
  batchPreview(id:number,url:string) { if (this.docs.get(id)?.batch) this.preview(id,url); }
}
