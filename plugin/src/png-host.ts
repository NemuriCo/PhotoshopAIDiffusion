import { Bounds, CanvasPlan, Capture, checkCaptureArea, checkResultArea, frameBounds, Host, Layer, needsCanvasPlan, planCanvas, Size,
  upscaleSource, writeUpscaleInPlace, placeResultLayer, type ResultLayout, type UpscaleTarget } from "./host.js";

export type Entry = {
  read(options: { format: symbol }): Promise<ArrayBuffer>;
  write(data: ArrayBuffer, options: { format: symbol }): Promise<void>;
  delete(): Promise<void>;
  getMetadata(): Promise<{size:number}>;
};
export type Folder = { nativePath: string; getEntry(name:string):Promise<Entry | Folder>;
  createFolder(name:string):Promise<Folder>; createFile(name: string, options: {overwrite: false}): Promise<Entry> };
type Uxp = { storage: { formats: { binary: symbol }; localFileSystem: { getFolder(): Promise<(Folder & {getEntries():Promise<{name:string}[]>}) | null> } } };
declare function require(name: "uxp"): Uxp;
type PngDoc = Host["app"]["activeDocument"] & {
  resizeCanvas(width:number,height:number,anchor:string):Promise<void>;
  createLayerGroup(options:{name:string; fromLayers:Layer[]}):Promise<Layer>;
  bitsPerChannel: string; colorProfileName: string;
  saveAs: { png(file: Entry, options: object, asCopy: boolean): Promise<void>;
    psd(file:Entry, options:object, asCopy:boolean):Promise<void> };
  duplicateLayers(layers: Layer[], destination: PngDoc): Promise<Layer[]>;
  duplicate(name: string): Promise<PngDoc>;
  crop(bounds: Bounds): Promise<void>;
  layers: Layer[]; closeWithoutSaving(): Promise<void>;
};
export type PngHost = Host & {
  constants: { BitsPerChannelType: { EIGHT: string }; AnchorPosition:{TOPLEFT:string} };
  app: { activeDocument: PngDoc; open(entry: Entry): Promise<PngDoc> };
};
let folder: Folder | undefined;
let animationFolder: Folder | undefined;
function folderPath(path:string) {
  return path.replace(/\\/g, "/").replace(/^\/\/\?\/UNC\//i,"//").replace(/^\/\/\?\//,"").replace(/\/+$/, "");
}
function normalized(path: string) { return folderPath(path).toLowerCase(); }

export function authorizedExchange(path:string) {
  return folder && normalized(folder.nativePath) === normalized(path) ? folder : undefined;
}

export async function chooseAnimationFolder() {
  if (animationFolder) return animationFolder;
  const selected = await require("uxp").storage.localFileSystem.getFolder();
  if (!selected) throw new Error("已取消选择动画帧保存目录");
  animationFolder = selected;
  return selected;
}

export async function chooseExchange(path: string) {
  const current=authorizedExchange(path);
  if(current)return current;
  const selected = await require("uxp").storage.localFileSystem.getFolder();
  if (!selected) throw new Error("已取消授权项目交换目录 · " + path);
  const base=normalized(selected.nativePath), expected=normalized(path);
  let shared:Folder=selected;
  if (base && expected.startsWith(base+"/")) {
    const names=folderPath(path).slice(folderPath(selected.nativePath).length+1).split("/");
    if(names.some(name=>!name || name==="." || name===".."))throw new Error("项目交换目录路径无效 · "+path);
    for (const name of names) {
      const entry=await shared.getEntry(name);
      if (!("createFile" in entry)) throw new Error("项目交换目录不可用 · "+path);
      shared=entry;
    }
  }
  if (normalized(shared.nativePath)!==expected)
    throw new Error("已选「"+selected.nativePath+"」。读取关键帧或交换图像需要「"+path+"」，也可以选它的上级目录。");
  folder = shared;
  return folder;
}
export async function chooseHistoryFolder(path:string) {
  const directory=await require("uxp").storage.localFileSystem.getFolder();
  if(directory && normalized(directory.nativePath)!==normalized(path))throw Error("请选择源文档所在的文件夹");
  return directory;
}
export async function writePng(folder:Folder, name:string, pixels:ArrayBuffer) {
  const entry=await folder.createFile(name,{overwrite:false});
  try { await entry.write(pixels,{format:require("uxp").storage.formats.binary}); }
  catch (error) { await entry.delete(); throw error; }
  return entry;
}
export function readBinary(entry:Entry) {
  return entry.read({format:require("uxp").storage.formats.binary});
}
async function temporary<T>(fn: (file: Entry, binary: symbol) => Promise<T>, directory = folder): Promise<T> {
  if (!directory) throw new Error("Connect and select the project exchange folder");
  const name = "ps-" + Date.now() + "-" + Math.random().toString(36).slice(2) + ".png";
  const file = await directory.createFile(name, {overwrite: false});
  try { return await fn(file, require("uxp").storage.formats.binary); }
  finally { await file.delete(); }
}

export async function capturePng(host: PngHost, read: boolean, layerOnly: boolean, wholeCanvas = false,
  regionContext?: (frame:Capture)=>Promise<Bounds|undefined>, canvasPlan?:CanvasPlan, directory?:Folder) {
  const { frame, selected } = await frameBounds(host, wholeCanvas);
  if (!canvasPlan) checkCaptureArea(frame);
  if (selected || (read && layerOnly)) throw new Error("PNG mode requires the composite canvas without a selection / PNG 兼容模式需要无选区的合成画布");
  const doc = host.app.activeDocument;
  if (doc.colorProfileName !== "sRGB IEC61966-2.1" || doc.bitsPerChannel !== host.constants.BitsPerChannelType.EIGHT) {
    throw new Error("PNG mode requires an 8-bit sRGB document / PNG 兼容模式需要 8 位 sRGB 文档");
  }
  const area=regionContext ? await regionContext(frame) : undefined;
  if (area) checkCaptureArea(frame, area);
  if (area) Object.assign(frame,{context:area,area,width:area.right-area.left,height:area.bottom-area.top});
  if (!area && canvasPlan && needsCanvasPlan(frame,canvasPlan)) await planCanvas(frame,canvasPlan);
  else if (canvasPlan) checkCaptureArea(frame);
  if (read || area) {
    frame.pixels = await temporary(async file => {
      await host.core.executeAsModal(async () => {
        if (host.app.activeDocument.id !== frame.id) throw new Error("Document changed");
        if (area || frame.inputSize) {
          const copy=await doc.duplicate("AI preview");
          try {
            if (area) await copy.crop(area);
            if (frame.inputSize) await copy.resizeImage(frame.inputSize.width,frame.inputSize.height);
            await copy.saveAs.png(file,{},true);
          }
          finally { await copy.closeWithoutSaving(); }
        } else await doc.saveAs.png(file, {}, true);
      }, {commandName: "Export Canvas Copy"});
      return new Uint8Array(await readBinary(file));
    },directory);
    frame.encoding = "png";
  }
  return frame;
}

export async function readLayerPng(host: PngHost, frame: Capture, layerId: number, indices: number[], area: Bounds, target?:Size, directory?:Folder) {
  if (!target) checkCaptureArea(frame, {left:0,top:0,right:frame.docWidth,bottom:frame.docHeight});
  return temporary(async file => {
    await host.core.executeAsModal(async () => {
      const doc = host.app.activeDocument;
      if (doc.id !== frame.id || doc.width !== frame.docWidth || doc.height !== frame.docHeight)
        throw new Error("Source document changed");
      if (doc.bitsPerChannel !== host.constants.BitsPerChannelType.EIGHT || doc.colorProfileName !== "sRGB IEC61966-2.1")
        throw new Error("PNG layer capture requires an 8-bit sRGB document");
      let siblings = doc.layers;
      let original: Layer | undefined;
      for (const index of indices) { original = siblings[index]; siblings = original?.kind === "group" ? original.layers || [] : []; }
      if (original?.id !== layerId) throw new Error("Source layer moved; retry capture");
      const copy = await doc.duplicate("AI layer capture");
      try {
        siblings = copy.layers;
        for (const index of indices) {
          const chosen = siblings[index];
          if (!chosen) throw new Error("Could not locate layer in temporary document");
          for (const layer of siblings) layer.visible = layer.id === chosen.id;
          siblings = chosen.kind === "group" ? chosen.layers || [] : [];
        }
        if (area.left || area.top || area.right !== copy.width || area.bottom !== copy.height) await copy.crop(area);
        if (target) await copy.resizeImage(target.width,target.height);
        await copy.saveAs.png(file, {}, true);
      } finally { await copy.closeWithoutSaving(); }
    }, {commandName: "Read Photoshop conditioning layer"});
    return new Uint8Array(await readBinary(file));
  },directory);
}

export async function writeUpscaledPng(host: PngHost, data: ArrayBuffer, target: UpscaleTarget, directory: Folder) {
  const {size: {width, height}, name} = target;
  await temporary(async (file, binary) => {
    await file.write(data, {format: binary});
    await host.core.executeAsModal(async context => {
      const doc = upscaleSource(host, target);
      if (target.destination === "current") {
        await writeUpscaleInPlace(doc, context, target, async resized => {
          const layer = await pngLayerImporter(host, resized)(file);
          const top = resized.layers[0];
          if (top && top.id !== layer.id) await layer.move(top, "placeBefore");
          layer.name = name;
        });
        return;
      }
      const source = await host.app.open(file);
      try {
        if (source.width !== width || source.height !== height) throw new Error("Unexpected upscale dimensions");
        await source.duplicate(name);
      } finally { await source.closeWithoutSaving(); }
    }, {commandName: name});
  }, directory);
}

export function pngLayerImporter(host:PngHost, target:PngDoc) {
  function* allLayers(list:ArrayLike<Layer>):Generator<Layer> {
    for (const layer of Array.from(list)) {
      yield layer;
      if (layer.kind==="group" && layer.layers) yield* allLayers(layer.layers);
    }
  }
  const known = new Set(Array.from(allLayers(target.layers),layer=>layer.id));
  const open = new Set(Array.from(host.app.documents,doc=>doc.id));
  return async (file:Entry, area?:Bounds) => {
    const source=await host.app.open(file);
    if (open.has(source.id)) {
      await host.action.batchPlay([{_obj:"select",_target:[{_ref:"document",_id:target.id}]}],{});
      throw new Error("请先关闭已打开的结果文件，再重试导入");
    }
    let origin:{left:number;top:number}|undefined;
    try {
      const width=area ? area.right-area.left : target.width;
      const height=area ? area.bottom-area.top : target.height;
      const incoming=source.layers[0];
      if (source.width!==width || source.height!==height || !incoming)
        throw new Error("结果图像与回写区域尺寸不一致");
      if (area) {
        const b=incoming.bounds;
        if (b.right>b.left && b.bottom>b.top) origin={left:area.left+b.left,top:area.top+b.top};
      }
      await source.duplicateLayers([incoming],target);
    } finally { await source.closeWithoutSaving(); }
    if (host.app.activeDocument.id!==target.id) throw new Error("源文档已切换");
    // Photoshop 24.7 can return a source ID from cross-document duplicateLayers.
    const active=target.activeLayers[0];
    const added=active && !known.has(active.id) ? [active] : Array.from(allLayers(target.layers)).filter(l=>!known.has(l.id));
    if (added.length!==1) throw new Error("无法确定刚导入的图层");
    const layer=added[0]!;
    if (origin) {
      const b=layer.bounds;
      const dx=origin.left-b.left, dy=origin.top-b.top;
      if (dx || dy) await layer.translate(dx,dy);
    }
    known.add(layer.id);
    return layer;
  };
}

export async function applyPng(host: PngHost, frame: Capture, data: ArrayBuffer, name: string, directory: Folder, layout?:ResultLayout) {
  if (layout?.mask) throw new Error("图层组蒙版需要 Photoshop Imaging 接口");
  return temporary(async (file, binary) => {
    await file.write(data, {format: binary});
    return host.core.executeAsModal(async context => {
      const target = host.app.activeDocument;
      if (target.id !== frame.id || target.width !== frame.docWidth || target.height !== frame.docHeight) {
        throw new Error("Return to the original document / 请切回原文档");
      }
      layout?.validate?.();
      const history=await context.hostControl.suspendHistory({documentID:target.id,name});
      let commit=false;
      try {
        if (frame.inputSize || layout?.validate || layout?.allowOutsideCanvas) checkResultArea(frame,layout);
        else checkCaptureArea(frame);
        const layer=await pngLayerImporter(host,target)(file,frame.area);
        layer.name=name;
        if (layout) await placeResultLayer(target,layer,name,layout);
        commit=true;
        return layer.id;
      } finally { await context.hostControl.resumeHistory(history,commit); }
    }, {commandName: name});
  },directory);
}
