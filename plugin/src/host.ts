import type {HistoryGeometry} from "./history-geometry.js";

export type Size = { width: number; height: number };
export type Bounds = { left: number; top: number; right: number; bottom: number };
type PixelData = {
  width: number; height: number; components: number; componentSize: number;
  getData(options: { chunky: boolean }): Promise<Uint8Array>; dispose(): void;
};
type ReadResult = { imageData: PixelData; sourceBounds: Bounds; level?: number };
type Options = Record<string, unknown>;
type Imaging = {
  getPixels(options: Options): Promise<ReadResult>;
  getSelection?(options: Options): Promise<ReadResult>;
  createImageDataFromBuffer(data: Uint8Array, options: Options): Promise<PixelData>;
  putPixels(options: Options): Promise<void>;
  putLayerMask?(options: Options): Promise<void>;
};
export type Layer = { id: number; name: string; kind: string; bounds: Bounds; visible: boolean;
  move(relative:Layer, placement:string):void;
  allLocked?: boolean;
  locked?: boolean;
  translate(horizontal:number, vertical:number):Promise<void>;
  layers?: Layer[]; delete(): Promise<void> };
export type ModalContext = { isCancelled: boolean; hostControl: {
  suspendHistory(options:{documentID:number; name:string}):Promise<number>;
  resumeHistory(id:number, commit?:boolean):Promise<void>;
} };
type Document = {
  path?: string; cloudDocument?: boolean;
  activeHistoryState?: {id:number};
  id: number; width: number; height: number; resolution: number; activeLayers: Layer[]; layers: Layer[];
  createLayer(options: { name: string }): Promise<Layer>;
  createLayerGroup(options: {name:string; fromLayers:Layer[]}): Promise<Layer>;
  resizeImage(width: number, height: number): Promise<void>;
};
export type Host = {
  app: { version: string; activeDocument: Document; documents: ArrayLike<Document>;
    createDocument(options: Options): Promise<Document & {closeWithoutSaving(): Promise<void>}> };
  constants: { DocumentFill: {TRANSPARENT: string}; NewDocumentMode: {RGB: string} };
  imaging?: Imaging; imaging_beta?: Imaging;
  core: { executeAsModal<T>(fn: (context:ModalContext) => Promise<T>, options: { commandName: string; interactive?: boolean }): Promise<T> };
  action: { batchPlay(actions: Options[], options: Options): Promise<Options[]>;
    addNotificationListener?(events: string[], handler: (event:string, descriptor:Options) => void): Promise<void> };
};
const backgroundWrites=new WeakMap<Host,Promise<unknown>>();

export function backgroundWrite<T>(host:Host, commandName:string, write:(context:ModalContext)=>Promise<T>) {
  const run=()=>host.core.executeAsModal(write,{commandName,interactive:true});
  const previous=backgroundWrites.get(host);
  const job=previous?previous.then(run,run):run();
  backgroundWrites.set(host,job);
  const done=()=>{if(backgroundWrites.get(host)===job)backgroundWrites.delete(host);};
  job.then(done,done);
  return job;
}

export type Capture = {
  id: number; docWidth: number; docHeight: number; area: Bounds;
  width: number; height: number; components: number; pixels?: Uint8Array; mask?: Uint8Array;
  context?: Bounds; encoding?: "png"; selectionSize?: [number, number];
  inputSize?: Size;
  geometry?: HistoryGeometry;
};
const profile = "sRGB IEC61966-2.1";
const maxPixels = 8 * 1024 * 1024;
export type CanvasPlan = (frame: Capture) => Promise<Size>;

function checkedSize({width, height}: Size) {
  if (![width,height].every(Number.isSafeInteger) || Math.min(width,height)<1 || width*height>maxPixels)
    throw Error("整图输入尺寸无效");
}

export function needsCanvasPlan(frame: Capture, plan?:CanvasPlan) {
  return !!plan && frame.width===frame.docWidth && frame.height===frame.docHeight && frame.width*frame.height>maxPixels;
}

export async function planCanvas(frame: Capture, plan:CanvasPlan) {
  const size=await plan(frame);
  checkedSize(size);
  frame.inputSize=size;
}

export function inputBounds(frame: Capture, area: Bounds) {
  if (!frame.inputSize) return area;
  const x=frame.inputSize.width/frame.docWidth, y=frame.inputSize.height/frame.docHeight;
  return {left:Math.round(area.left*x),top:Math.round(area.top*y),right:Math.round(area.right*x),bottom:Math.round(area.bottom*y)};
}

export function imagingAPI(host: Host): Imaging {
  for (const key of ["imaging", "imaging_beta"] as const) {
    const api = host[key];
    if (api && typeof api.getPixels === "function" && typeof api.createImageDataFromBuffer === "function"
        && typeof api.putPixels === "function") return api;
  }
  throw new Error("Photoshop " + host.app.version + " · Imaging API unavailable (24.4+)");
}

export async function unpackPixels(result: ReadResult, area: Bounds, mask: boolean) {
  const data = result.imageData;
  try {
    const c = data.components;
    if (data.componentSize !== 8 || (mask ? c !== 1 : c !== 3 && c !== 4) || (result.level ?? 0) !== 0) {
      throw new Error("Unsupported Photoshop pixel format");
    }
    const offsetX = result.sourceBounds.left - area.left, offsetY = result.sourceBounds.top - area.top;
    const width = area.right - area.left, height = area.bottom - area.top;
    if (offsetX < 0 || offsetY < 0 || offsetX + data.width > width || offsetY + data.height > height) {
      throw new Error("Photoshop returned unexpected pixel coordinates");
    }
    const raw = await data.getData({ chunky: true });
    if (raw.byteLength !== data.width * data.height * c) throw new Error("Incomplete Photoshop pixels");
    if (data.width === width && data.height === height) return { pixels: raw, components: c };
    const outC = mask ? 1 : 4;
    const pixels = new Uint8Array(width * height * outC);
    for (let y = 0; y < data.height; y++) {
      const start = y * data.width * c;
      const dest = ((y + offsetY) * width + offsetX) * outC;
      if (c === outC) pixels.set(raw.subarray(start, start + data.width * c), dest);
      else for (let x = 0; x < data.width; x++) {
        const src = start + x * 3, dst = dest + x * 4;
        pixels[dst] = raw[src]!; pixels[dst + 1] = raw[src + 1]!; pixels[dst + 2] = raw[src + 2]!;
        pixels[dst + 3] = 255;
      }
    }
    return { pixels, components: outC };
  } finally { data.dispose(); }
}

function coordinate(value: unknown) {
  const n = typeof value === "object" && value !== null ? (value as { _value?: unknown })._value : value;
  if (typeof n !== "number" || !Number.isInteger(n)) throw new Error("Invalid Photoshop selection bounds");
  return n;
}

function checkBounds(frame: Capture, area: Bounds) {
  const {left,top,right,bottom} = area;
  if (![left,top,right,bottom].every(Number.isSafeInteger) || left < 0 || top < 0 || right > frame.docWidth || bottom > frame.docHeight || right <= left || bottom <= top)
    throw new Error("读取区域超出文档范围");
}

export function checkCaptureArea(frame: Capture, area = frame.area) {
  checkBounds(frame,area);
  if ((area.right-area.left)*(area.bottom-area.top) > maxPixels) throw new Error("读取区域超过 8 Mi 像素，请选择较小区域");
}

export function checkResultArea(frame: Capture, {allowOutsideCanvas = false} = {}) {
  const {left,top,right,bottom} = frame.area;
  if (![left,top,right,bottom].every(Number.isSafeInteger) || frame.width<=0 || frame.height<=0 ||
      right-left!==frame.width || bottom-top!==frame.height) throw Error("结果图像的回写区域无效");
  if (!allowOutsideCanvas) checkBounds(frame,frame.area);
  if (frame.width*frame.height>32*1024*1024) throw Error("结果图像超过回写像素上限");
}

export async function frameBounds(host: Host, wholeCanvas = false) {
  if (!host.app.documents.length) throw new Error("Open a Photoshop document / 请打开文档");
  const doc = host.app.activeDocument;
  const [result] = wholeCanvas ? [{} as Options] : await host.action.batchPlay([{
    _obj: "multiGet", _target: { _ref: [{ _ref: "document", _id: doc.id }] },
    extendedReference: [["selection"]], options: { failOnMissingProperty: false, failOnMissingElement: true }
  }], {});
  if (!result || result._obj === "error") throw new Error(String(result?.message || "Cannot read selection"));
  const selection = result.selection as Record<string, unknown> | undefined;
  const area = selection ? {
    left: Math.max(0, coordinate(selection.left)), top: Math.max(0, coordinate(selection.top)),
    right: Math.min(doc.width, coordinate(selection.right)), bottom: Math.min(doc.height, coordinate(selection.bottom))
  } : { left: 0, top: 0, right: doc.width, bottom: doc.height };
  const width = area.right - area.left, height = area.bottom - area.top;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) throw new Error("文档或选区尺寸无效");
  const frame: Capture = { id: doc.id, docWidth: doc.width, docHeight: doc.height, area, width, height, components: 0 };
  return { frame, selected: Boolean(selection), doc };
}

export type MaskPlan = {target: Bounds; context: Bounds; invert: boolean};

export function inverseBounds(frame: Capture): number[] {
  // Outside the original selection rectangle every pixel belongs to its inverse.
  const a = frame.area, w = frame.docWidth, h = frame.docHeight;
  let left = w, right = 0, top = h, bottom = 0;
  function include(x: number, y: number, r: number, b: number) {
    if (r <= x || b <= y) return;
    left = Math.min(left,x); right = Math.max(right,r); top = Math.min(top,y); bottom = Math.max(bottom,b);
  }
  include(0,0,w,a.top); include(0,a.bottom,w,h); include(0,a.top,a.left,a.bottom); include(a.right,a.top,w,a.bottom);
  if (left !== 0 || right !== w || top !== 0 || bottom !== h) {
    const mask = frame.mask!;
    for (let i=0; i<mask.length; i++) if (mask[i] !== 255) {
      const x = a.left+i%frame.width, y = a.top+Math.floor(i/frame.width);
      include(x,y,x+1,y+1);
    }
  }
  return [left,top,right-left,bottom-top];
}

function alignMask(frame: Capture, plan: MaskPlan) {
  const a = frame.area, b = plan.target, width = b.right-b.left, height = b.bottom-b.top;
  checkCaptureArea(frame, b);
  const mask = new Uint8Array(width*height);
  const x = Math.max(a.left,b.left), end = Math.min(a.right,b.right);
  if (end > x) for (let y=Math.max(a.top,b.top);y<Math.min(a.bottom,b.bottom);y++) {
    const offset = (y-a.top)*frame.width+x-a.left;
    mask.set(frame.mask!.subarray(offset,offset+end-x), (y-b.top)*width+x-b.left);
  }
  if (plan.invert) for (let i=0;i<mask.length;i++) mask[i] = 255-mask[i]!;
  frame.selectionSize = [frame.width,frame.height];
  Object.assign(frame,{area:b,width,height,mask,context:plan.context});
}

function captureDocument(host: Host, frame: Capture, revision?: number) {
  const doc = host.app.activeDocument;
  if (!doc || doc.id !== frame.id || doc.width !== frame.docWidth || doc.height !== frame.docHeight ||
      (revision !== undefined && doc.activeHistoryState?.id !== revision)) {
    throw new Error("读取像素时 Photoshop 文档已改变");
  }
}

export function readHostPixels(host: Host, frame: Capture, area: Bounds, layerID?: number, revision?: number, target?: Size) {
  const api=imagingAPI(host);
  if (target) { checkBounds(frame,area); checkedSize(target); }
  else checkCaptureArea(frame,area);
  return host.core.executeAsModal(async () => {
    captureDocument(host,frame,revision);
    const options={documentID:frame.id,sourceBounds:area,colorSpace:"RGB",colorProfile:profile,componentSize:8,
      applyAlpha:false,...(layerID===undefined?{}:{layerID})};
    let result=await api.getPixels(target?{...options,targetSize:target}:options);
    if (!target) return unpackPixels(result,area,false);
    const output={left:0,top:0,right:target.width,bottom:target.height};
    let placed=output;
    if (layerID!==undefined) {
      // Photoshop scales trimmed layer pixels to targetSize. Keep their position in the scaled canvas.
      const step=2**(result.level ?? 0), source=result.sourceBounds;
      const x=(p:number)=>Math.round(Math.max(0,Math.min(1,(p*step-area.left)/(area.right-area.left)))*target.width);
      const y=(p:number)=>Math.round(Math.max(0,Math.min(1,(p*step-area.top)/(area.bottom-area.top)))*target.height);
      placed={left:x(source.left),top:y(source.top),right:x(source.right),bottom:y(source.bottom)};
      const width=placed.right-placed.left, height=placed.bottom-placed.top;
      if (width!==target.width || height!==target.height) {
        result.imageData.dispose();
        if (!width || !height) return {pixels:new Uint8Array(target.width*target.height*4),components:4};
        result=await api.getPixels({...options,targetSize:{width,height}});
      }
    }
    if (result.imageData.width!==placed.right-placed.left || result.imageData.height!==placed.bottom-placed.top) {
      result.imageData.dispose();
      throw Error("Photoshop 返回的整图输入尺寸无效");
    }
    return unpackPixels({...result,level:0,sourceBounds:placed},output,false);
  }, {commandName: "读取 Photoshop 像素"});
}

export async function capture(host: Host, readPixels: boolean, layerOnly = false,
  selectionContext?: (frame: Capture) => Promise<Bounds | MaskPlan>, wholeCanvas = false,
  regionContext?: (frame:Capture)=>Promise<Bounds|undefined>, canvasPlan?:CanvasPlan): Promise<Capture> {
  const api = imagingAPI(host);
  const { frame, selected, doc } = await frameBounds(host, wholeCanvas);
  const area = frame.area, revision = doc.activeHistoryState?.id;
  const layer = layerOnly ? doc.activeLayers[0] : undefined;
  const largeCanvas=needsCanvasPlan(frame,canvasPlan);
  const readSelection=(bounds:Bounds)=>host.core.executeAsModal(async () => {
    captureDocument(host,frame,revision);
    if (!api.getSelection) throw new Error("此 Photoshop 版本无法读取选区蒙版");
    return (await unpackPixels(await api.getSelection({documentID:frame.id,sourceBounds:bounds}),bounds,true)).pixels;
  }, {commandName: "读取 Photoshop 选区"});
  if (selected && largeCanvas) {
    const rows=Math.max(1,Math.floor((1024*1024)/frame.width));
    for (let top=0;top<frame.height;top+=rows) {
      const part=await readSelection({...area,top,bottom:Math.min(frame.height,top+rows)});
      if (!part.every(value=>value===255)) throw Error("重绘选区超过 8 Mi 像素，请选择较小区域");
    }
  } else if (selected) {
    checkCaptureArea(frame);
    frame.mask=await readSelection(area);
    if (frame.width === frame.docWidth && frame.height === frame.docHeight && frame.mask.every(value => value === 255)) {
      delete frame.mask;
    } else if (selectionContext) {
      const plan = await selectionContext(frame);
      if ("target" in plan) {
        checkCaptureArea(frame, plan.context);
        alignMask(frame,plan);
      }
      else frame.context = plan;
    }
  }
  if (!frame.mask && regionContext) {
    const target=await regionContext(frame);
    if (target) Object.assign(frame,{context:target,area:target,width:target.right-target.left,height:target.bottom-target.top});
  }
  if (largeCanvas && canvasPlan && !frame.mask && !frame.context) await planCanvas(frame,canvasPlan);
  else checkCaptureArea(frame);
  if (readPixels || frame.context) {
    const bounds = frame.context || area;
    if (layerOnly && !layer) throw new Error("请选择一个图层");
    Object.assign(frame, await readHostPixels(host, frame, bounds, layer?.id, revision, frame.inputSize));
  }
  return frame;
}

type PreviewMarker = {id: number; name: string};
const previewProperty = "photoshopAIDiffusionCanvasPreview";
const previewTarget = (id:number) => [{_property:"generatorSettings"}, {_ref:"document",_id:id}];

async function writePreviewMarker(host:Host, document:number, marker:PreviewMarker|null) {
  const [result] = await host.action.batchPlay([{_obj:"set",_target:previewTarget(document),property:previewProperty,
    to:{_obj:"null",json:JSON.stringify(marker)}}],{});
  if (!result || result._obj==="error") throw Error(String(result?.message || "无法保存画布预览状态"));
}

async function restoreLayerSelection(host:Host, layers:Layer[]) {
  if (!layers.length) return;
  const replies = await host.action.batchPlay(layers.map((layer,index)=>({
    _obj:"select",_target:[{_ref:"layer",_id:layer.id}],makeVisible:false,
    ...(index ? {selectionModifier:{_enum:"selectionModifierType",_value:"addToSelection"}} : {})
  })),{});
  const failure = replies.find(result=>result._obj==="error");
  if (failure) throw Error(String(failure.message || "无法恢复原来的图层选择"));
}

async function deletePreviewLayer(host:Host, document:number, layer:Layer) {
  const target = [{_ref:"layer",_id:layer.id}, {_ref:"document",_id:document}];
  const commands: Options[] = [];
  if (layer.locked ?? layer.allLocked) {
    commands.push({_obj:"applyLocking",_target:target,layerLocking:{_obj:"layerLocking",protectNone:true}});
  }
  commands.push({_obj:"delete",_target:target});
  const replies = await host.action.batchPlay(commands,{});
  const failure = replies.find(result=>result._obj==="error");
  if (failure) throw Error(String(failure.message || "无法移除画布预览图层"));
}

export type ResultLayout = {top?:boolean; group?:boolean; mask?:boolean; hideLayer?:number; allowOutsideCanvas?:boolean; validate?:()=>void};
function findDocumentLayer(layers:Layer[], id:number):Layer|undefined {
  for (const layer of layers) {
    if (layer.id===id) return layer;
    const child=layer.layers && findDocumentLayer(layer.layers,id);
    if (child) return child;
  }
}
export async function placeResultLayer(doc: Document, layer:Layer, name:string, layout:ResultLayout) {
  const placed = layout.group ? await doc.createLayerGroup({name,fromLayers:[layer]}) : layer;
  const first=doc.layers[0];
  if (layout.top && first && first.id!==placed.id) await placed.move(first,"placeBefore");
  if (layout.hideLayer!==undefined) {
    const previous=findDocumentLayer(doc.layers,layout.hideLayer);
    if (previous) {
      if (previous.layers && findDocumentLayer(previous.layers,placed.id)) {
        await placed.move(previous,"placeBefore");
      }
      previous.visible=false;
    }
  }
  return placed;
}
export function apply(host:Host, frame:Capture, pixels:Uint8Array, name:string, targetLayer?:number):Promise<number>;
export function apply(host:Host, frame:Capture, pixels:Uint8Array, name:string, targetLayer:number|undefined,
  preview:undefined, current:undefined, layout:ResultLayout):Promise<number>;
export function apply(host:Host, frame:Capture, pixels:Uint8Array, name:string, targetLayer:undefined,
  preview:(id:number)=>void, current:()=>boolean):Promise<number|undefined>;
export async function apply(host:Host, frame:Capture, pixels:Uint8Array, name:string, targetLayer?:number,
  preview?:(id:number)=>void, current?:()=>boolean, layout?:ResultLayout) {
  const api = imagingAPI(host);
  if (pixels.length !== frame.width * frame.height * 4) throw new Error("Invalid result dimensions");
  if (frame.mask && !frame.selectionSize) {
    for (let i = 0; i < frame.mask.length; i++) {
      const a = i * 4 + 3;
      // Inpainting already applied the backend compositing mask. Cap its coverage
      // at the original Photoshop selection without multiplying feathering twice.
      pixels[a] = frame.context ? Math.min(pixels[a]!, frame.mask[i]!)
        : Math.round(pixels[a]! * frame.mask[i]! / 255);
    }
  }
  const write=async()=>{
    if (current && !current()) return;
    const doc = host.app.activeDocument;
    if (!doc || doc.id !== frame.id || doc.width !== frame.docWidth || doc.height !== frame.docHeight) {
      throw new Error("Return to the original document with its original canvas dimensions / 请切回原文档并确认画布尺寸");
    }
    layout?.validate?.();
    if (layout?.mask && !api.putLayerMask) throw new Error("当前 Photoshop 宿主缺少图层蒙版接口");
    const coverage=layout?.mask ? new Uint8Array(frame.width*frame.height) : undefined;
    const imagePixels=coverage ? pixels.slice() : pixels;
    if (coverage) {
      for (let i=0;i<coverage.length;i++) {
        const alpha=i*4+3;
        coverage[i]=imagePixels[alpha]!;
        imagePixels[alpha]=255;
      }
    }
    const image = await api.createImageDataFromBuffer(imagePixels, {
      width: frame.width, height: frame.height, components: 4, chunky: true,
      colorSpace: "RGB", colorProfile: profile
    });
    try {
      if (current && !current()) return;
      const selected = preview ? Array.from(doc.activeLayers) : [];
      const layer = targetLayer === undefined ? await doc.createLayer({ name }) : doc.activeLayers[0];
      if (!layer || (targetLayer !== undefined && layer.id !== targetLayer)) throw new Error("当前图层已切换");
      try {
        preview?.(layer.id);
        await api.putPixels({documentID: doc.id, layerID: layer.id, imageData: image, replace: targetLayer === undefined,
          targetBounds: {left: frame.area.left, top: frame.area.top}});
        if (preview) {
          const top = doc.layers[0];
          if (top && top.id !== layer.id) await layer.move(top, "placeBefore");
          layer.allLocked = true;
          await writePreviewMarker(host,doc.id,{id:layer.id,name:layer.name});
          await restoreLayerSelection(host,selected);
        } else if (layout && targetLayer===undefined) {
          const placed=await placeResultLayer(doc,layer,name,layout);
          if (coverage) {
            const mask=await api.createImageDataFromBuffer(coverage,{width:frame.width,height:frame.height,
              components:1,chunky:false,colorSpace:"Grayscale",colorProfile:"Gray Gamma 2.2"});
            try {
              await api.putLayerMask!({documentID:doc.id,layerID:placed.id,imageData:mask,replace:true,
                targetBounds:{left:frame.area.left,top:frame.area.top}});
            } finally { mask.dispose(); }
          }
        }
      } catch (error) {
        if (targetLayer === undefined) {
          if (preview) await deletePreviewLayer(host,doc.id,layer);
          else await layer.delete();
          await restoreLayerSelection(host,selected);
        }
        throw error;
      }
      return layer.id;
    } finally { image.dispose(); }
  };
  return preview ? backgroundWrite(host,name,write) : host.core.executeAsModal(async context => {
    if (!layout || !context?.hostControl) return write();
    const history=await context.hostControl.suspendHistory({documentID:frame.id,name});
    let commit=false;
    try {
      const layer=await write();
      commit=!context.isCancelled;
      return layer;
    } finally { await context.hostControl.resumeHistory(history,commit); }
  },{commandName:name});
}

export class CanvasPreview {
  private layer?: PreviewMarker & {document: number};
  private queue: Promise<unknown> = Promise.resolve();
  private revision = 0;
  constructor(private host: Host) {}

  private schedule<T>(action: () => Promise<T>) {
    const result = this.queue.then(action, action);
    this.queue = result;
    return result;
  }

  async show(frame: Capture, name: string, read: () => Promise<Uint8Array>, stillCurrent = () => true) {
    const revision=++this.revision;
    const current=()=>revision===this.revision && this.host.app.activeDocument?.id===frame.id && stillCurrent();
    try {
      await this.schedule(async()=>{if(current())await this.remove();});
      if (!current()) return;
      // A pending download must never hold up hiding or replacing a preview.
      const pixels=await read();
      if (!current()) return;
      await this.schedule(async()=>{
        if (!current()) return;
        await apply(this.host,frame,pixels,name,undefined,id=>{
          this.layer={document:frame.id,id,name};
        },current);
      });
    } catch(error) {
      if(current())throw error;
    }
  }

  owns(document:number,layer:number) {
    return this.layer?.document===document && this.layer.id===layer;
  }

  clear() {
    ++this.revision;
    return this.schedule(() => this.remove());
  }

  withoutPreview<T>(read: () => Promise<T>) {
    ++this.revision;
    return this.schedule(async () => {
      await this.remove();
      return read();
    });
  }

  recover(document:number) {
    return this.schedule(async () => {
      if (this.layer?.document===document || this.host.app.activeDocument?.id!==document) return;
      const [reply] = await this.host.action.batchPlay([{_obj:"get",_target:previewTarget(document)}],{});
      const marker = (reply?.generatorSettings as Record<string,{json?:string}>|undefined)?.[previewProperty];
      if (!marker?.json) return;
      const preview = JSON.parse(marker.json) as PreviewMarker|null;
      if (!preview || !Number.isInteger(preview.id) || typeof preview.name!=="string") return;
      await this.removeLayer({...preview,document},true);
    });
  }

  private async remove() {
    const preview = this.layer;
    if (!preview) return;
    await this.removeLayer(preview);
    this.layer = undefined;
  }

  private removeLayer(preview: PreviewMarker & {document:number}, saved = false) {
    return backgroundWrite(this.host,"关闭画布预览",async () => {
      const doc = Array.from(this.host.app.documents).find(d => d.id === preview.document);
      if (!doc) return;
      const layer = Array.from(doc.layers).find(l => l.id === preview.id);
      if (layer && layer.name===preview.name && (!saved || layer.allLocked))
        await deletePreviewLayer(this.host,preview.document,layer);
      await writePreviewMarker(this.host,preview.document,null);
    });
  }
}

export type UpscaleDestination = "current" | "new";
export type UpscaleTarget = {source: number; size: Size; name: string} & (
  {destination: "current"; before: Size; validate?:()=>void; onResize?:(doc:Document)=>Promise<void>} | {destination: "new"}
);

export function upscaleSource<H extends Host>(host: H, target: UpscaleTarget): H["app"]["activeDocument"] {
  const doc = host.app.activeDocument;
  if (!doc || doc.id !== target.source)
    throw new Error("Return to the original document / 请切回原文档");
  if (target.destination === "current" && (doc.width !== target.before.width || doc.height !== target.before.height))
    throw new Error("画布尺寸已改变，请从历史记录重新应用放大结果");
  if (target.destination === "current") target.validate?.();
  return doc;
}

export async function writeUpscaleInPlace<D extends Document>(doc: D, context: ModalContext,
  target: UpscaleTarget & {destination: "current"}, write: (doc: D) => Promise<void>) {
  const history = await context.hostControl.suspendHistory({documentID: doc.id, name: target.name});
  let commit = false;
  try {
    const {width, height} = target.size;
    const resized = doc.width !== width || doc.height !== height;
    if (resized) await doc.resizeImage(width, height);
    if (doc.width !== width || doc.height !== height) throw new Error("Photoshop 未调整到放大后的尺寸");
    await write(doc);
    if (resized) await target.onResize?.(doc);
    if (context.isCancelled) throw new Error("已取消应用放大结果");
    commit = true;
  } finally {
    await context.hostControl.resumeHistory(history, commit);
  }
}

export async function writeUpscaledPixels(host: Host, pixels: Uint8Array, target: UpscaleTarget) {
  const {size: {width, height}, name} = target;
  if (pixels.length !== width * height * 4) throw new Error("Invalid upscale result dimensions");
  const api = imagingAPI(host);
  await host.core.executeAsModal(async context => {
    const source = upscaleSource(host, target);
    const image = await api.createImageDataFromBuffer(pixels, {
      width, height, components: 4, chunky: true, colorSpace: "RGB", colorProfile: profile
    });
    const put = async (doc: Document, layer: Layer) => api.putPixels({documentID: doc.id,
      layerID: layer.id, imageData: image, replace: true, targetBounds: {left: 0, top: 0}});
    try {
      if (target.destination === "current") {
        await writeUpscaleInPlace(source, context, target, async doc => {
          const layer = await doc.createLayer({name});
          const top = doc.layers[0];
          if (top && layer.id !== top.id) await layer.move(top, "placeBefore");
          await put(doc, layer);
        });
        return;
      }
      const result = await host.app.createDocument({name, width, height, resolution: source.resolution,
        mode: host.constants.NewDocumentMode.RGB, depth: 8, profile, fill: host.constants.DocumentFill.TRANSPARENT});
      try {
        const layer = result.activeLayers[0];
        if (!layer) throw new Error("Missing upscale result layer");
        await put(result, layer);
      } catch (e) { await result.closeWithoutSaving(); throw e; }
    } finally { image.dispose(); }
  }, {commandName: name});
}
