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
};
export type Layer = { id: number; name: string; kind: string; bounds: Bounds; visible: boolean;
  move(relative:Layer, placement:string):void;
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
};
export type Host = {
  app: { version: string; activeDocument: Document; documents: ArrayLike<{id:number}>;
    createDocument(options: Options): Promise<Document & {closeWithoutSaving(): Promise<void>}> };
  constants: { DocumentFill: {TRANSPARENT: string}; NewDocumentMode: {RGB: string} };
  imaging?: Imaging; imaging_beta?: Imaging;
  core: { executeAsModal<T>(fn: (context:ModalContext) => Promise<T>, options: { commandName: string }): Promise<T> };
  action: { batchPlay(actions: Options[], options: Options): Promise<Options[]>;
    addNotificationListener?(events: string[], handler: () => void): Promise<void> };
};
export type Capture = {
  id: number; docWidth: number; docHeight: number; area: Bounds;
  width: number; height: number; components: number; pixels?: Uint8Array; mask?: Uint8Array;
  context?: Bounds; encoding?: "png"; selectionSize?: [number, number];
};
const profile = "sRGB IEC61966-2.1";
const maxPixels = 8 * 1024 * 1024;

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

export function checkCaptureArea(frame: Capture, area = frame.area) {
  const {left,top,right,bottom} = area;
  if (![left,top,right,bottom].every(Number.isSafeInteger) || left < 0 || top < 0 || right > frame.docWidth || bottom > frame.docHeight || right <= left || bottom <= top)
    throw new Error("读取区域超出文档范围");
  if ((right-left)*(bottom-top) > maxPixels) throw new Error("读取区域超过 8 Mi 像素，请选择较小区域");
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

export async function capture(host: Host, readPixels: boolean, layerOnly = false,
  selectionContext?: (frame: Capture) => Promise<Bounds | MaskPlan>, wholeCanvas = false,
  regionContext?: (frame:Capture)=>Promise<Bounds|undefined>): Promise<Capture> {
  const api = imagingAPI(host);
  const { frame, selected, doc } = await frameBounds(host, wholeCanvas);
  const area = frame.area;
  if (selected) {
    checkCaptureArea(frame);
    if (!api.getSelection) throw new Error("This Photoshop build cannot read a selection mask");
    frame.mask = (await unpackPixels(await api.getSelection({ documentID: doc.id, sourceBounds: area }), area, true)).pixels;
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
  checkCaptureArea(frame);
  if (readPixels || frame.context) {
    const bounds = frame.context || area;
    if (bounds !== frame.area) checkCaptureArea(frame, bounds);
    const options: Options = { documentID: doc.id, sourceBounds: bounds, colorSpace: "RGB",
      colorProfile: profile, componentSize: 8, applyAlpha: false };
    if (layerOnly) {
      if (!doc.activeLayers.length) throw new Error("Select a layer");
      options.layerID = doc.activeLayers[0]!.id;
    }
    Object.assign(frame, await unpackPixels(await api.getPixels(options), bounds, false));
  }
  return frame;
}

export async function apply(host: Host, frame: Capture, pixels: Uint8Array, name: string, targetLayer?:number) {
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
  const image = await api.createImageDataFromBuffer(pixels, {
    width: frame.width, height: frame.height, components: 4, chunky: true,
    colorSpace: "RGB", colorProfile: profile
  });
  try {
    return await host.core.executeAsModal(async () => {
      const doc = host.app.activeDocument;
      if (!doc || doc.id !== frame.id || doc.width !== frame.docWidth || doc.height !== frame.docHeight) {
        throw new Error("Return to the original document with its original canvas dimensions / 请切回原文档并确认画布尺寸");
      }
      const layer = targetLayer === undefined ? await doc.createLayer({ name }) : doc.activeLayers[0];
      if (!layer || (targetLayer !== undefined && layer.id !== targetLayer)) throw new Error("当前图层已切换");
      try {
        await api.putPixels({ documentID: doc.id, layerID: layer.id, imageData: image, replace: targetLayer === undefined,
          targetBounds: { left: frame.area.left, top: frame.area.top } });
      } catch (error) { if (targetLayer === undefined) await layer.delete(); throw error; }
      return layer.id;
    }, { commandName: name });
  } finally { image.dispose(); }
}

export async function openUpscaledPixels(host: Host, frame: Capture, pixels: Uint8Array,
  width: number, height: number, name: string) {
  if (pixels.length !== width * height * 4) throw new Error("Invalid upscale result dimensions");
  const api = imagingAPI(host);
  const image = await api.createImageDataFromBuffer(pixels, {
    width, height, components: 4, chunky: true, colorSpace: "RGB", colorProfile: profile
  });
  try {
    await host.core.executeAsModal(async () => {
      const source = host.app.activeDocument;
      if (!source || source.id !== frame.id || source.width !== frame.docWidth || source.height !== frame.docHeight)
        throw new Error("Return to the original document / 请切回原文档并确认画布尺寸");
      const result = await host.app.createDocument({name, width, height, resolution: source.resolution,
        mode: host.constants.NewDocumentMode.RGB, depth: 8, profile, fill: host.constants.DocumentFill.TRANSPARENT});
      try {
        const layer = result.activeLayers[0];
        if (!layer) throw new Error("Missing upscale result layer");
        await api.putPixels({documentID: result.id, layerID: layer.id, imageData: image, replace: true,
          targetBounds: {left: 0, top: 0}});
      } catch (e) { await result.closeWithoutSaving(); throw e; }
    }, {commandName: name});
  } finally { image.dispose(); }
}
