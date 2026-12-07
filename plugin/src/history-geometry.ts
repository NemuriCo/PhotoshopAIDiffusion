import type {Bounds, Capture, Host, Size} from "./host.js";

type Document = Host["app"]["activeDocument"];
type Transform = {x:number; y:number; dx:number; dy:number};
export type HistoryGeometry = Size & Transform & {space:string; origin?:Size};
export const historyGeometryProperty = "photoshopAIDiffusionHistoryGeometry";
const target = (id:number) => [{_property:"generatorSettings"},{_ref:"document",_id:id}];
const sameSize = (a:Size,b:Size) => a.width===b.width && a.height===b.height;
const identity:Transform = {x:1,y:1,dx:0,dy:0};
const validSize = (s:Size) => Number.isSafeInteger(s.width) && Number.isSafeInteger(s.height) && s.width>0 && s.height>0;
const sizeOf = ({width,height}:Size):Size => ({width,height});

function isGeometry(value:unknown):value is HistoryGeometry {
  if (!value || typeof value!=="object") return false;
  const s=value as HistoryGeometry;
  return typeof s.space==="string" && validSize(s) && [s.x,s.y,s.dx,s.dy].every(Number.isFinite) &&
    s.x>0 && s.y>0 && (s.origin===undefined || !!s.origin && validSize(s.origin));
}

function compose(state:HistoryGeometry, size:Size, step:Transform):HistoryGeometry {
  return {...state,...sizeOf(size),x:state.x*step.x,y:state.y*step.y,
    dx:state.dx*step.x+step.dx,dy:state.dy*step.y+step.dy};
}

const scale = (before:Size,after:Size):Transform => ({...identity,x:after.width/before.width,y:after.height/before.height});
const enumValue = (v:unknown) => (v as {_value?:unknown}|undefined)?._value;
function pixelValue(v:unknown) {
  if (typeof v==="number" && Number.isSafeInteger(v)) return v;
  const unit = v as {_unit?:unknown}|undefined;
  const value = enumValue(v);
  if (unit?._unit==="pixelsUnit" && typeof value==="number" && Number.isSafeInteger(value)) return value;
}

function canvasOffset(anchor:unknown,delta:number,start:string,end:string) {
  if (!delta || anchor===start) return 0;
  if (anchor===end) return delta;
  // An odd difference needs Photoshop's rounding convention. Use only unambiguous anchors.
  if (anchor==="center" && delta%2===0) return delta/2;
}

function actionTransform(event:string, details:Record<string,unknown>, before:Size, after:Size):Transform|undefined {
  if (event==="imageSize" && !sameSize(before,after)) return scale(before,after);
  if (event==="canvasSize") {
    const dx=canvasOffset(enumValue(details.horizontal),after.width-before.width,"left","right");
    const dy=canvasOffset(enumValue(details.vertical),after.height-before.height,"top","bottom");
    if (dx!==undefined && dy!==undefined) return {...identity,dx,dy};
  }
  if (event==="crop") {
    const rect=(details.to ?? details.rectangle) as Record<string,unknown>|undefined;
    const angle=details.angle===undefined?0:typeof details.angle==="number"?details.angle:enumValue(details.angle);
    const left=pixelValue(rect?.left),top=pixelValue(rect?.top);
    const right=pixelValue(rect?.right),bottom=pixelValue(rect?.bottom);
    if (angle===0 && left!==undefined && top!==undefined && right!==undefined && bottom!==undefined &&
        right-left===after.width && bottom-top===after.height) return {...identity,dx:-left,dy:-top};
  }
}

type DocumentState = {current:HistoryGeometry; history:Map<number,HistoryGeometry>};
export class HistoryGeometryTracker {
  private documents = new Map<number,DocumentState>();
  private nextSpace = 0;
  private readonly session = Date.now().toString(36)+"-"+Math.random().toString(36).slice(2);
  constructor(private host:Host) {}

  private baseline(size:Size,legacy:boolean):HistoryGeometry {
    return {...sizeOf(size),...identity,space:this.session+"-"+(++this.nextSpace),origin:legacy?sizeOf(size):undefined};
  }

  private put(doc:Document,geometry:HistoryGeometry) {
    const state=this.documents.get(doc.id) ?? {current:geometry,history:new Map<number,HistoryGeometry>()};
    state.current=geometry;
    const id=doc.activeHistoryState?.id;
    if (id!==undefined) state.history.set(id,geometry);
    this.documents.set(doc.id,state);
    return geometry;
  }

  restore(doc:Document, settings:unknown[]) {
    if (this.documents.has(doc.id)) return;
    const saved=settings.find(value=>isGeometry(value) && sameSize(value,doc));
    if (isGeometry(saved) && sameSize(saved,doc)) this.put(doc,saved);
  }

  historyChanged(doc:Document) {
    const state=this.documents.get(doc.id);
    const id=doc.activeHistoryState?.id;
    const known=id===undefined?undefined:state?.history.get(id);
    if (state && (known && sameSize(known,doc) || sameSize(state.current,doc))) this.current(doc);
  }

  current(doc:Document) {
    const state=this.documents.get(doc.id);
    if (!state) return this.put(doc,this.baseline(doc,true));
    const id=doc.activeHistoryState?.id;
    const known=id===undefined?undefined:state.history.get(id);
    const geometry=known && sameSize(known,doc) ? known : sameSize(state.current,doc) ? state.current : this.baseline(doc,false);
    return this.put(doc,geometry);
  }

  action(doc:Document,event:string,details:Record<string,unknown>) {
    const before=this.documents.get(doc.id)?.current;
    if (!before) return;
    if ((event==="imageSize" || event==="canvasSize") && sameSize(before,doc)) return;
    const step=actionTransform(event,details,before,doc);
    this.put(doc,step?compose(before,doc,step):this.baseline(doc,false));
  }

  upscaled(doc:Document,after:Size) {
    const before=this.current(doc);
    return compose(before,after,scale(before,after));
  }

  async saveInModal(doc:Document,geometry:HistoryGeometry) {
    const [reply]=await this.host.action.batchPlay([{_obj:"set",_target:target(doc.id),property:historyGeometryProperty,
      to:{_obj:"null",json:JSON.stringify(geometry)}}],{});
    if (!reply || reply._obj==="error") throw Error(String(reply?.message || "无法保存历史坐标"));
  }

  commit(doc:Document,geometry:HistoryGeometry) { this.put(doc,geometry); }

  releaseClosed(open:ReadonlySet<number>) {
    for (const id of this.documents.keys()) if (!open.has(id)) this.documents.delete(id);
  }
}

export type HistoryPlacement = {frame:Capture; changed:boolean; adjustable:boolean; query:string};
export function historyPlacement(source:Capture,current:HistoryGeometry,align:boolean):HistoryPlacement {
  const original={width:source.docWidth,height:source.docHeight};
  const saved=isGeometry(source.geometry) && sameSize(source.geometry,original) ? source.geometry : undefined;
  const from=saved?.space===current.space ? saved : !saved && current.origin && sameSize(current.origin,original)
    ? identity : undefined;
  const changed=!sameSize(original,current) || (saved!==undefined
    ? saved.space!==current.space || saved.x!==current.x || saved.y!==current.y || saved.dx!==current.dx || saved.dy!==current.dy
    : !current.origin || from!==undefined && (current.x!==1 || current.y!==1 || current.dx!==0 || current.dy!==0));
  const adjustable=changed && !from && !sameSize(original,current);
  const transform=from ? {x:current.x/from.x,y:current.y/from.y,
    dx:current.dx-from.dx*current.x/from.x,dy:current.dy-from.dy*current.y/from.y}
    : align && adjustable ? scale(original,current) : identity;
  const mapped:Bounds={
    left:Math.round(source.area.left*transform.x+transform.dx),top:Math.round(source.area.top*transform.y+transform.dy),
    right:Math.round(source.area.right*transform.x+transform.dx),bottom:Math.round(source.area.bottom*transform.y+transform.dy),
  };
  const area={left:Math.max(0,mapped.left),top:Math.max(0,mapped.top),
    right:Math.min(current.width,mapped.right),bottom:Math.min(current.height,mapped.bottom)};
  const width=area.right-area.left,height=area.bottom-area.top;
  const scaledWidth=mapped.right-mapped.left,scaledHeight=mapped.bottom-mapped.top;
  let query="";
  if (width>0 && height>0 && (scaledWidth!==source.width || scaledHeight!==source.height ||
      width!==scaledWidth || height!==scaledHeight)) {
    query="?placement="+[source.width,source.height,scaledWidth,scaledHeight,area.left-mapped.left,area.top-mapped.top,width,height].join(",");
  }
  const frame={...source,docWidth:current.width,docHeight:current.height,width,height,area};
  if (changed) {
    // Generated cutouts already carry the generation-time feather in RGBA/PNG.
    delete frame.mask;
    delete frame.context;
  }
  return {frame,changed,adjustable,query};
}
