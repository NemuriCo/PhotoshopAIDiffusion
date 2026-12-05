import { Bounds, Host, imagingAPI, Layer } from "./host.js";

declare const ImageBlob: new (pixels:Uint8Array, metadata:Record<string,unknown>) => Blob;

type Source = {layer:Layer; parent?:Layer; image:HTMLImageElement};
type Picture = {url:string; width:number; height:number};
type Slot = {image:HTMLImageElement; picture?:Picture; error?:string};
const size = 33;

function clip(bounds:Bounds, width:number, height:number):Bounds {
  return {left:Math.max(0,bounds.left), top:Math.max(0,bounds.top),
    right:Math.min(width,bounds.right), bottom:Math.min(height,bounds.bottom)};
}

async function render(host:Host, id:number, source:Source):Promise<Picture> {
  const doc=host.app.activeDocument;
  if(doc.id!==id)throw Error("源文档已切换");
  const canvas={left:0, top:0, right:doc.width, bottom:doc.height};
  const parent=clip(source.parent?.bounds ?? canvas,doc.width,doc.height);
  const bounds=clip(source.layer.bounds,doc.width,doc.height);
  const pw=Math.max(size,parent.right-parent.left), ph=Math.max(size,parent.bottom-parent.top);
  // Preserve the parent's proportions, including on panoramic canvases in a narrow dock.
  const scale=Math.min(size/ph,96/pw);
  const width=Math.max(1,Math.round(pw*scale)), height=Math.max(1,Math.round(ph*scale));
  const pixels=new Uint8Array(width*height*4);
  if(bounds.right>bounds.left && bounds.bottom>bounds.top){
    const w=Math.min(width,Math.max(4,Math.round((bounds.right-bounds.left)*scale)));
    const h=Math.min(height,Math.max(4,Math.round((bounds.bottom-bounds.top)*scale)));
    const left=Math.max(0,Math.min(width-w,Math.round((bounds.left-parent.left)*scale)));
    const top=Math.max(0,Math.min(height-h,Math.round((bounds.top-parent.top)*scale)));
    const {imageData}=await imagingAPI(host).getPixels({documentID:id,layerID:source.layer.id,
      sourceBounds:bounds,targetSize:{width:w,height:h},colorSpace:"RGB",colorProfile:"sRGB IEC61966-2.1",
      componentSize:8,applyAlpha:false});
    try {
      const raw=await imageData.getData({chunky:true}), channels=imageData.components;
      if((channels!==3 && channels!==4) || imageData.componentSize!==8 || raw.length!==imageData.width*imageData.height*channels)
        throw Error("图层缩略图像素格式无效");
      for(let y=0;y<Math.min(h,imageData.height);y++){
        for(let x=0;x<Math.min(w,imageData.width);x++){
          const i=(y*imageData.width+x)*channels, dest=((y+top)*width+x+left)*4;
          pixels[dest]=raw[i]!; pixels[dest+1]=raw[i+1]!; pixels[dest+2]=raw[i+2]!;
          pixels[dest+3]=channels===4?raw[i+3]!:255;
        }
      }
    } finally {imageData.dispose();}
  }
  const blob=new ImageBlob(pixels,{type:"image/uncompressed",width,height,colorSpace:"RGB",
    colorProfile:"sRGB IEC61966-2.1",pixelFormat:"RGBA",components:4,componentSize:8,hasAlpha:true});
  return {url:URL.createObjectURL(blob),width,height};
}

export class RegionThumbnails {
  private slots=new Map<number,Slot>();
  private revision="";
  private pending=Promise.resolve();
  constructor(private host:Host){}
  update(id:number|undefined, history:number|undefined, sources:Source[]){
    const revision=id+":"+history;
    const visible=new Set(sources.map(s=>s.layer.id));
    for(const [key,slot] of this.slots){
      if(this.revision!==revision || !visible.has(key)){
        if(slot.picture)URL.revokeObjectURL(slot.picture.url);
        this.slots.delete(key);
      }
    }
    this.revision=revision;
    if(id===undefined)return;
    for(const source of sources){
      const key=source.layer.id;
      const slot=this.slots.get(key);
      if(slot){slot.image=source.image;this.display(slot);continue;}
      const current:Slot={image:source.image};
      this.slots.set(key,current);
      this.pending=this.pending.then(async()=>{
        if(this.slots.get(key)!==current)return;
        try{
          const picture=await render(this.host,id,source);
          if(this.slots.get(key)!==current){URL.revokeObjectURL(picture.url);return;}
          current.picture=picture;
        }catch(error){
          if(this.slots.get(key)!==current)return;
          current.error=String(error);
        }
        this.display(current);
      });
    }
  }
  private display(slot:Slot){
    if(slot.picture){
      const {url,width,height}=slot.picture;
      if(slot.image.getAttribute("src")===url)return;
      slot.image.className="regionThumbnail";
      slot.image.style.width=width+"px";slot.image.style.height=height+"px";
      slot.image.setAttribute("src",url);
    }else if(slot.error){slot.image.title=slot.error;}
  }
}
