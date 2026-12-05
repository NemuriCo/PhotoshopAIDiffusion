import {capture,Capture,checkCaptureArea,frameBounds} from "./host.js";
import {animationLayers} from "./animation.js";
import {capturePng,Entry,Folder,PngHost,pngLayerImporter,readLayerPng,writePng} from "./png-host.js";
import {timeline,importTimelineFrames} from "./recording.js";
import type {GraphRequest} from "./graph.js";

type Api=(path:string,method?:string,body?:string)=>Promise<Response>;
type Param={name:string;kind:string};
type Part={meta:Record<string,unknown>;bytes:Uint8Array};
export type GraphOutput={images:[number,number][];offset:[number,number];name:string;resize_canvas:boolean;
  batch_mode:string;text:Record<string,{name:string;text:string;mime:string}>};
function token(){return Array.from({length:4},()=>Math.floor(Math.random()*2**32).toString(16).padStart(8,"0")).join("");}

export function packPixels(meta:object,frame:Capture,parts:Part[],graph?:Uint8Array) {
  const header=unescape(encodeURIComponent(JSON.stringify(meta)));
  if(header.length>65536)throw Error("提示词和图层设置超过 64 KiB");
  const data=[graph,frame.pixels,frame.mask,...parts.map(p=>p.bytes)];
  const body=new Uint8Array(4+header.length+data.reduce((n,b)=>n+(b?.byteLength || 0),0));
  new DataView(body.buffer).setUint32(0,header.length);
  for(let i=0;i<header.length;i++)body[i+4]=header.charCodeAt(i);
  let offset=4+header.length;
  for(const bytes of data)if(bytes){body.set(bytes,offset);offset+=bytes.byteLength;}
  return body;
}

export async function captureGraph(host:PngHost,native:boolean,directory:()=>Promise<Folder>,api:Api,
    spec:GraphRequest,params:Param[],selection:boolean,settings:Record<string,unknown>,embedded?:object) {
  const {frame:whole,doc}=await frameBounds(host,true);
  checkCaptureArea(whole);
  if(!native)await directory();
  const frame=native?await capture(host,true,false,async()=>whole.area,!selection):await capturePng(host,true,false,!selection);
  if(frame.id!==whole.id)throw Error("源文档已改变");
  const parts:Part[]=[];
  const inputs=params.filter(p=>p.kind.endsWith("_layer"));
  const layers=animationLayers(doc.layers);
  const animated=spec.mode==="animation" && inputs.length ? await timeline(host) : undefined;
  let at=animated?.current;
  const sameDoc=()=>host.app.documents.length && host.app.activeDocument.id===doc.id && doc.width===whole.width && doc.height===whole.height;
  const check=async()=>{
    if(!sameDoc() || (at!==undefined && (await timeline(host)).current!==at))throw Error("读取工作流输入时文档或时间轴已改变");
  };
  const seek=async(to:number)=>{
    if(to===at)return;
    await host.core.executeAsModal(async()=>{
      await check();
      const [r]=await host.action.batchPlay([{_obj:"set",_target:[{_property:"time"},{_ref:"timeline"}],
        to:{_obj:"timecode",seconds:0,frame:to,frameRate:animated!.fps}}],{});
      if(!r || r._obj==="error")throw Error(String(r?.message || "无法切换动画帧"));
      at=to;
    },{commandName:"读取工作流动画帧"});
  };
  let snapshot:Entry|undefined;
  const snapshotName="timeline-"+token()+".psd";
  try {
    if(inputs.length)await directory();
    if(animated?.fps){
      snapshot=await (await directory()).createFile(snapshotName,{overwrite:false});
      await host.core.executeAsModal(async()=>{await check();await host.app.activeDocument.saveAs.psd(snapshot!,{},true);},{commandName:"读取动画关键帧"});
    }
    let decoded=0;
    for(const p of inputs){
      const entry=layers.find(e=>e.layer.id===spec.params[p.name]);
      if(!entry)throw Error("找不到工作流图层："+p.name);
      let times=[animated?.current ?? 0];
      if(snapshot && animated){
        const ids=[entry.layer.id,...animationLayers(entry.layer.kind==="group"?entry.layer.layers || []:[]).map(e=>e.layer.id)];
        const plan=await (await api("/animation/keyframes","POST",JSON.stringify({snapshot:snapshotName,layers:ids,
          start:animated.first,end:animated.last,fps:animated.fps}))).json();
        if(plan.animated)times=plan.frames;
      }
      if(!times.length)throw Error("播放范围内没有关键帧："+p.name);
      for(const time of times){
        decoded+=whole.width*whole.height*4;
        if(decoded>128*1024**2)throw Error("工作流图层超过传输上限");
        if(animated)await seek(time);
        await check();
        const bytes=await readLayerPng(host,whole,entry.layer.id,entry.path,whole.area);
        await check();
        parts.push({meta:{name:p.name,kind:p.kind,layer:entry.layer.id,width:whole.width,height:whole.height,
          components:p.kind==="mask_layer"?1:4,encoding:"png",bytes:bytes.length},bytes});
      }
    }
    await check();
  } finally {
    try {
      if(animated && at!==animated.current && sameDoc() && (await timeline(host)).current===at)await seek(animated.current);
    } finally {if(snapshot)await snapshot.delete();}
  }
  const mask=frame.mask?[frame.area.left,frame.area.top,frame.width,frame.height]:undefined;
  const graph=embedded?Uint8Array.from(unescape(encodeURIComponent(JSON.stringify(embedded))),c=>c.charCodeAt(0)):undefined;
  const meta={...settings,workflow:spec,graph_bytes:graph?.length,document:doc.id,width:whole.width,height:whole.height,components:frame.components,
    encoding:frame.encoding,mask,layers:parts.map(p=>p.meta)};
  return {frame:whole,body:packPixels(meta,frame,parts,graph),location:JSON.stringify([whole.id,whole.area,spec.revision])};
}

export async function applyGraph(host:PngHost,frame:Capture,output:GraphOutput,index:number,mode:string,
    directory:Folder,fetchImage:(i:number,w:number,h:number)=>Promise<ArrayBuffer>) {
  const animation=output.images.length>1 && (output.batch_mode==="animation" || (output.batch_mode==="default" && mode==="animation"));
  const layered=output.images.length>1 && output.batch_mode==="layers";
  const indices=animation || layered ? output.images.map((_,i)=>i):[index];
  const files:Entry[]=[];
  const prefix="graph-"+token();
  try {
    for(const i of indices){
      const [width,height]=output.resize_canvas && !animation ? output.images[i]!:[frame.docWidth,frame.docHeight];
      const bytes=await fetchImage(i,width,height);
      files.push(await writePng(directory,prefix+"-"+i+".png",bytes));
    }
    if(animation){
      const t=await timeline(host);
      await importTimelineFrames(host,{document:frame.id,width:frame.docWidth,height:frame.docHeight},
        "[Animation] "+output.name,files.map((file,i)=>({file,index:t.first+i})),undefined,t.fps);
      return;
    }
    await host.core.executeAsModal(async ctx=>{
      const doc=host.app.activeDocument;
      if(doc.id!==frame.id || doc.width!==frame.docWidth || doc.height!==frame.docHeight)throw Error("请切回原文档并确认画布尺寸");
      const history=await ctx.hostControl.suspendHistory({documentID:doc.id,name:output.name});
      let commit=false;
      try{
        const importLayer=pngLayerImporter(host,doc);
        for(const [j,i] of indices.entries()){
          if(ctx.isCancelled)throw Error("已取消应用工作流输出");
          const [w,h]=output.images[i]!;
          if(output.resize_canvas && (w!==doc.width || h!==doc.height))await doc.resizeCanvas(w,h,host.constants.AnchorPosition.TOPLEFT);
          const layer=await importLayer(files[j]!);
          layer.name=(layered?"[Layer "+(j+1)+"] ":"[Generated] ")+output.name;
        }
        commit=true;
      }finally{await ctx.hostControl.resumeHistory(history,commit);}
    },{commandName:output.name});
  } finally {for(const file of files)await file.delete();}
}
