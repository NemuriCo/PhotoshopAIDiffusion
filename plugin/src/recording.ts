import type {Layer} from "./host.js";
import {pngLayerImporter, Folder, Entry, PngHost} from "./png-host.js";

export type RecordedFrame = {folder:string; file:string; index:number};
export type Recording = {
  document:number; path:string; width:number; height:number; exchange:Folder;
  prompt:string; frames:RecordedFrame[]; writing?:Promise<void>;
};
type Timecode = {hours?:number; minutes?:number; seconds?:number; frame?:number};
const property = (key:string) => ({_obj:"get",_target:[{_property:key},{_ref:"timeline"}]});
const animation = {_ref:"animationClass",_enum:"ordinal",_value:"targetEnum"};
const frameTarget = {_ref:"animationFrameClass",_enum:"ordinal",_value:"targetEnum"};
const animationProperty = (key:string, target=animation) => ({_obj:"get",_target:[{_property:key},target]});
const selectFrame = (index:number) => ({_obj:"select",_target:[{_ref:"animationFrameClass",_index:index+1}]});

async function checkedActions(host:PngHost, commands:Record<string,unknown>[]) {
  const result = await host.action.batchPlay(commands,{});
  const error = result.find(r=>r._obj==="error");
  if (error || result.length!==commands.length) throw new Error(String(error?.message || "Photoshop 时间轴操作失败"));
  return result;
}

export async function frameAnimation(host:PngHost) {
  const [video,enabled] = await host.action.batchPlay([property("enabled"),animationProperty("enabled")],{});
  if (video?.enabled===true || enabled?.enabled!==true) return undefined;
  const [frames,position,loop] = await host.action.batchPlay(
    ["frameCount","currentFrame","animationLoopCount"].map(key=>animationProperty(key)),{});
  const count = frames?.frameCount;
  if (typeof count!=="number" || !Number.isSafeInteger(count) || count<1) return undefined;
  const current = position?.currentFrame, loopCount=loop?.animationLoopCount;
  if (typeof current!=="number" || !Number.isSafeInteger(current) || current<0 || current>=count ||
      typeof loopCount!=="number" || !Number.isSafeInteger(loopCount) || loopCount<0)
    throw new Error("无法读取 Photoshop 帧动画的位置或循环次数");
  return {count,current,loopCount};
}

export async function frameDelay(host:PngHost) {
  const [result] = await checkedActions(host,[animationProperty("animationFrameDelay",frameTarget)]);
  const delay = result?.animationFrameDelay;
  if (typeof delay!=="number" || !Number.isFinite(delay) || delay<0) throw new Error("无法读取当前帧的停留时间");
  return delay;
}

export async function seekFrameAnimation(host:PngHost, documentId:number, from:number, to:number) {
  if (from===to) return;
  await host.core.executeAsModal(async()=>{
    if (host.app.activeDocument.id!==documentId || (await frameAnimation(host))?.current!==from)
      throw new Error("动画文档或播放位置已改变");
    await checkedActions(host,[selectFrame(to)]);
  },{commandName:"切换动画帧"});
}

export async function timeline(host:PngHost) {
  const [enabled]=await host.action.batchPlay([property("enabled")],{});
  if (enabled?.enabled!==true) {
    if (await frameAnimation(host)) throw new Error("请将现有帧动画转换为视频时间轴");
    return {first:0,last:0,current:0,fps:0};
  }
  const [rate,count,at,start,end]=await host.action.batchPlay(
    ["frameRate","frameCount","currentFrame","workInTime","workOutTime"].map(property),{});
  const fps=Number(rate?.frameRate), current=Number(at?.currentFrame);
  const toFrame=(v:Timecode)=>Math.round(((v.hours||0)*3600+(v.minutes||0)*60+(v.seconds||0))*fps)+(v.frame||0);
  if (!(fps>0) || !Number.isInteger(current) || !start?.workInTime || !end?.workOutTime)
    throw new Error("无法读取 Photoshop 视频时间轴");
  const first=toFrame(start.workInTime as Timecode);
  const last=Math.min(Number(count?.frameCount),toFrame(end.workOutTime as Timecode))-1;
  if (!Number.isSafeInteger(last) || first<0 || last<first) throw new Error("无效的时间轴播放范围");
  return {first,last,current,fps};
}

export async function importRecording(host:PngHost, take:Recording) {
  if (!take.frames.length) return;
  const first = take.frames[0]!, last = take.frames[take.frames.length-1]!;
  const name = `[Rec] ${first.index}-${last.index+1}: ${take.prompt}`;
  if (!/^live-[a-f0-9]{64}$/.test(first.folder)) throw new Error("录制目录无效");
  const folder = await take.exchange.getEntry(first.folder);
  if (!("getEntry" in folder)) throw new Error("找不到录制目录");
  const files:{file:Entry;index:number}[] = [];
  for (const f of take.frames) {
    if (f.folder !== first.folder || !Number.isSafeInteger(f.index) || f.index < 0 ||
        f.file !== "frame-"+String(f.index).padStart(9,"0")+".png") throw new Error("录制帧信息无效");
    const file = await folder.getEntry(f.file);
    if (!("read" in file)) throw new Error("找不到录制帧 "+f.file);
    files.push({file,index:f.index});
  }
  await importTimelineFrames(host,take,name,files);
}

export type TimelineFrame={file:Entry; index:number; duration?:number};
type Destination={document:number; path?:string; width:number; height:number};
type AnimationFrame={file:Entry; delay:number};

export async function importFrameAnimation(host:PngHost, size:{width:number;height:number}, name:string,
    frames:AnimationFrame[], loopCount:number) {
  if (!frames.length) throw new Error("没有可导入的帧");
  return host.core.executeAsModal(async context=>{
    const created = await host.app.createDocument({width:size.width,height:size.height,name,fill:host.constants.DocumentFill.TRANSPARENT});
    try {
      const doc = host.app.activeDocument;
      if (doc.id!==created.id) throw new Error("无法打开生成的动画文档");
      const initial = doc.activeLayers[0];
      const importLayer = pngLayerImporter(host,doc);
      const layers:Layer[] = [];
      for (const {file} of frames) {
        if (context.isCancelled) throw new Error("已取消导入动画帧");
        const layer = await importLayer(file);
        layer.name = "帧 " + (layers.length+1);
        layer.visible = !layers.length;
        layers.push(layer);
      }
      if (initial) await initial.delete();
      await checkedActions(host,[{_obj:"makeFrameAnimation"}]);
      for (const [index,{delay}] of frames.entries()) {
        if (context.isCancelled) throw new Error("已取消导入动画帧");
        if (index) {
          await checkedActions(host,[{_obj:"duplicate",_target:[frameTarget]}]);
          layers[index-1]!.visible = false;
          layers[index]!.visible = true;
        }
        await checkedActions(host,[{_obj:"set",_target:[frameTarget],to:{_obj:"animationFrameClass",animationFrameDelay:delay}}]);
      }
      await checkedActions(host,[{_obj:"set",_target:[animation],to:{_obj:"animationClass",animationLoopCount:loopCount}},
        selectFrame(0)]);
    } catch (error) {
      await created.closeWithoutSaving();
      throw error;
    }
  },{commandName:name});
}

export async function importTimelineFrames(host:PngHost,take:Destination,name:string,files:TimelineFrame[],
    single?:{target:Layer;frame:number}, expectedFps?:number) {
  if (!files.length) throw new Error("没有可导入的帧");
  const action = (commands:Record<string,unknown>[])=>checkedActions(host,commands);
  return host.core.executeAsModal(async context=>{
    const doc = host.app.activeDocument;
    if (doc.id!==take.document || (take.path!==undefined && doc.path!==take.path) || doc.width!==take.width || doc.height!==take.height)
      throw new Error("请切回录制时的文档并确认画布尺寸");
    if (single || expectedFps!==undefined) {
      const state=await timeline(host);
      if (expectedFps!==undefined && state.fps!==expectedFps) throw new Error("动画文档的帧率已改变");
      if (single && state.current!==single.frame) throw new Error("生成的帧与当前时间不匹配");
    }
    const history = await context.hostControl.suspendHistory({documentID:doc.id,name});
    let commit = false;
    try {
      const layers:Layer[] = [];
      const importLayer = pngLayerImporter(host,doc);
      for (const {file,index} of files) {
        if (context.isCancelled) throw new Error("已取消导入录制帧");
        const layer=await importLayer(file);
        layer.name=String(index);
        layers.push(layer);
      }
      // 24.7 requires an editable layer before it can create a timeline on a background-only document.
      // Without a timeline the property query returns an unavailable-command descriptor.
      const [state] = await host.action.batchPlay([property("enabled")],{});
      if (state?.enabled!==true) {
      if (await frameAnimation(host)) throw new Error("请将现有帧动画转换为视频时间轴后重试，录制帧已保留");
        await action([{_obj:"makeTimeline"}]);
      }
      const [rate] = await action([property("frameRate")]);
      const fps = rate?.frameRate;
      if (typeof fps !== "number" || !Number.isFinite(fps) || fps<=0) throw new Error("请打开视频时间轴");
      const move = (operation:string,seconds:number,frame:number) => ({
          _obj:operation,timeOffset:{_obj:"timecode",seconds,frame,frameRate:fps}
        });
      for (const [i,layer] of layers.entries()) {
        const index=files[i]!.index;
        const duration=files[i]!.duration ?? 1;
        if (context.isCancelled) throw new Error("已取消导入录制帧");
        // Align this new layer to zero, trim to one frame, then position it on the timeline.
        await action([{_obj:"select",_target:[{_ref:"layer",_id:layer.id}],makeVisible:false},
          move("moveInTime",-1000000,0),move("moveOutTime",-1000000,0),
          ...(index ? [move("moveAllTime",0,index)] : []),
          ...(duration>1 ? [move("moveOutTime",0,duration-1)] : [])]);
      }
      let target:Layer;
      if (single) {
        target=single.target;
        layers[0]!.name=name;
        await layers[0]!.move(target,target.kind==="group"?"placeInside":"placeBefore");
      } else target=await doc.createLayerGroup({name,fromLayers:layers});
      commit = true;
      return target.id;
    } finally { await context.hostControl.resumeHistory(history,commit); }
  },{commandName:name});
}
