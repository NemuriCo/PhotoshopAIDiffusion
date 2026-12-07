import {createPanelButton} from "./panel-button.js";

type Options = {anchor?:HTMLElement; minWidth?:number; form?:boolean; enabled?:()=>boolean; alignRight?:boolean; showAll?:boolean};
const lineHeight=26;
let active:PopupMenu|undefined;
let listening=false;
const triggers=new WeakSet<HTMLElement>();

export function closePanelPopup() { active?.close(); }
export function refreshPanelPopup() { active?.refresh(); }

function editorVisible(field:HTMLElement, covered:boolean) {
  const view=document.defaultView ?? (typeof window==="undefined" ? undefined : window);
  for (let node:HTMLElement|null=field; node; node=node.parentElement) {
    const inline=node.style;
    if (node.getAttribute("hidden")!=null || inline.display==="none" ||
        inline.visibility==="hidden" || inline.visibility==="collapse") return false;
    const computed=view?.getComputedStyle?.(node);
    if (computed?.display==="none") return false;
    // The covered field uses visibility:hidden for the current popup only.
    if (node!==field || !covered) {
      if (computed?.visibility==="hidden" || computed?.visibility==="collapse") return false;
    }
  }
  return true;
}

export class PopupMenu {
  private covered=new Map<HTMLElement,HTMLElement|undefined>();
  private revision=0;
  private pendingFocus?:HTMLElement;
  constructor(private trigger:HTMLElement, private popup:HTMLElement, private options:Options={}) {
    popup.className=(popup.className ? popup.className+" " : "")+"panelPopup";
    if (options.showAll) popup.className+=" panelPopupAll";
    if (options.form) popup.setAttribute("role","dialog");
    const surface=document.getElementById("panelLayout");
    if (surface && popup.parentElement!==surface) surface.appendChild(popup);
    trigger.setAttribute("aria-haspopup",options.form?"dialog":"listbox");
    this.setExpanded(false);
    triggers.add(trigger);
    popup.addEventListener("keydown",e=>this.key(e));
    trigger.addEventListener("click",()=>{if(this.available) active===this ? this.close() : this.open();});
    trigger.addEventListener("keydown",e=>this.key(e));
    if (!listening) {
      listening=true;
      document.addEventListener("pointerdown", event=>{
        const target=event.target as HTMLElement|null;
        if (!active || !target || active.contains(target)) return;
        // Let the new trigger swap the menus on click. Restoring native editors
        // on pointer-down would paint them between the two menus.
        for (let node:HTMLElement|null=target;node;node=node.parentElement)
          if (triggers.has(node) && node.getAttribute("aria-disabled")!=="true") return;
        closePanelPopup();
      });
      const scroller=document.getElementById("panelScroll");
      scroller?.addEventListener("scroll",refreshPanelPopup);
      document.defaultView?.addEventListener("resize",refreshPanelPopup);
    }
  }

  private get available() {
    return this.options.enabled?.()!==false && this.trigger.getAttribute("aria-disabled")!=="true" &&
      !(this.trigger as HTMLButtonElement).disabled;
  }

  private contains(node:Node) {
    return node===this.trigger || node===this.popup || this.trigger.contains(node) || this.popup.contains(node);
  }

  private setExpanded(open:boolean) {
    this.trigger.setAttribute("aria-expanded",String(open));
  }

  open() {
    if (!this.available || active===this) return;
    if (active) {
      this.covered=active.covered;
      active.covered=new Map();
      active.close();
    }
    active=this;
    const surface=document.getElementById("panelLayout") || document.body;
    this.trigger.setAttribute("aria-haspopup",this.options.form?"dialog":"listbox");
    this.setExpanded(true);
    const revision=++this.revision;
    this.popup.style.visibility="hidden";
    if (!surface) {
      this.popup.style.display="flex";
      this.popup.style.visibility="";
      return;
    }
    if (this.options.form) this.popup.style.display="flex";
    const render=(retries:number)=>{
      if (active!==this || revision!==this.revision) return;
      if (!this.position(surface)) {
        if (retries>0) setTimeout(()=>render(retries-1),16);
        else this.close();
        return;
      }
      this.popup.style.display="flex";
      this.popup.style.visibility="";
      if (this.pendingFocus) {
        this.focusItem(this.pendingFocus);
        this.pendingFocus=undefined;
      }
    };
    if (this.options.form) setTimeout(()=>render(3),16);
    else render(3);
  }

  close(restoreFocus=false) {
    this.popup.style.display="none";
    if (active!==this) return;
    active=undefined;
    ++this.revision;
    this.pendingFocus=undefined;
    this.setExpanded(false);
    this.coverEditors(undefined,0,0,0,0);
    if (restoreFocus) this.trigger.focus();
  }

  dispose() {
    this.close();
    triggers.delete(this.trigger);
    this.popup.remove();
  }

  refresh() {
    if (this.popup.style.visibility==="hidden") return;
    const surface=document.getElementById("panelLayout") || document.body;
    if (surface && !this.position(surface)) this.close();
  }

  private fullLayout(width:number,maxWidth:number,maxHeight:number) {
    const items=Array.from(this.popup.querySelectorAll<HTMLElement>(".popupItem"));
    const maxRows=Math.max(1,Math.floor((maxHeight-2)/lineHeight));
    const columns=Math.max(1,Math.ceil(items.length/maxRows));
    const rows=Math.ceil(items.length/columns);
    const previousColumns=Number(this.popup.getAttribute("data-columns")) || 1;
    this.popup.setAttribute("data-columns",String(columns));
    if (columns!==previousColumns) {
      this.popup.innerHTML="";
      for (let i=0;i<columns;i++) {
        const parent=columns===1 ? this.popup : document.createElement("div");
        if (columns>1) {
          parent.className="popupColumn";
          this.popup.appendChild(parent);
        }
        for (const item of items.slice(i*rows,(i+1)*rows)) parent.appendChild(item);
      }
    }
    return {width:Math.min(maxWidth,width*columns),height:rows*lineHeight+2};
  }

  private position(surface:HTMLElement) {
    const viewport=surface.getBoundingClientRect();
    const anchor=(this.options.anchor || this.trigger).getBoundingClientRect();
    const margin=3,gap=1;
    const maxWidth=Math.max(0,viewport.width-2*margin);
    let width=Math.min(maxWidth,Math.max(anchor.width,this.options.minWidth ?? 0));
    if (!width || !viewport.height || !anchor.width || !anchor.height ||
        anchor.bottom<=viewport.top || anchor.top>=viewport.bottom) return false;
    const below=Math.max(0,viewport.bottom-margin-anchor.bottom-gap);
    const above=Math.max(0,anchor.top-gap-viewport.top-margin);
    const style=this.popup.style;
    let natural:number;
    if (this.options.showAll) {
      const full=this.fullLayout(width,maxWidth,viewport.height-2*margin);
      width=full.width;
      natural=full.height;
      style.height=natural+"px";
      style.maxHeight="none";
    } else if (this.options.form) {
      style.width=width+"px";
      style.maxHeight="280px";
      const measured=this.popup.getBoundingClientRect().height;
      natural=Math.min(280,Math.max(measured,(this.popup.scrollHeight || 0)+2,
        measured ? 0 : this.popup.children.length*lineHeight+2));
    } else {
      // List rows have fixed heights. Photoshop can report an old size when
      // measuring a newly shown menu in the same frame as the click.
      const rows=Array.from(this.popup.children);
      natural=Math.min(280,rows.reduce((sum,row)=>sum+(row.getAttribute("role")==="separator" ? 1 : lineHeight),2));
    }
    const upward=natural>below && above>below;
    const height=this.options.showAll?natural:Math.min(natural,upward?above:below);
    const preferredTop=upward?anchor.top-gap-height:anchor.bottom+gap;
    const top=Math.max(viewport.top+margin,Math.min(preferredTop,viewport.bottom-margin-height));
    const preferredLeft=this.options.alignRight ? anchor.right-width : anchor.left;
    const left=Math.max(viewport.left+margin,Math.min(preferredLeft,viewport.right-margin-width));
    style.left=left+"px";
    style.top=top+"px";
    style.width=width+"px";
    if (!this.options.showAll) style.maxHeight=height+"px";
    this.coverEditors(surface,left,top,width,height);
    return true;
  }

  private coverEditors(surface:HTMLElement|undefined,left:number,top:number,width:number,height:number) {
    const overlaps=new Set<HTMLElement>();
    if (surface) for (const field of Array.from(surface.querySelectorAll<HTMLElement>("input,textarea,select"))) {
      if (this.popup.contains(field)) continue;
      const b=field.getBoundingClientRect();
      if (!b.width || !b.height || b.right<=left || b.left>=left+width || b.bottom<=top || b.top>=top+height) continue;
      // UXP can report the previous rectangle after an editor or its parent has been hidden.
      if (!editorVisible(field,this.covered.has(field))) continue;
      overlaps.add(field);
      if (!this.covered.has(field)) {
        const mirror=field.tagName?.toLowerCase()==="textarea" ? this.mirrorTextarea(surface,field as HTMLTextAreaElement) : undefined;
        field.setAttribute("data-popup-covered","true");
        this.covered.set(field,mirror);
      }
      const mirror=this.covered.get(field);
      if (mirror) Object.assign(mirror.style,{left:b.left+"px",top:b.top+"px",width:b.width+"px",height:b.height+"px"});
    }
    for (const [field,mirror] of this.covered) {
      if (overlaps.has(field)) continue;
      field.removeAttribute("data-popup-covered");
      mirror?.remove();
      this.covered.delete(field);
    }
  }

  private mirrorTextarea(surface:HTMLElement,field:HTMLTextAreaElement) {
    const mirror=document.createElement("div");
    mirror.className="popupEditorMirror";
    mirror.setAttribute("aria-hidden","true");
    if (field.id==="negative") mirror.className+=" popupEditorMirrorNegative";
    if (!field.value) mirror.setAttribute("data-empty","true");
    const text=document.createElement("div");
    text.textContent=field.value || field.placeholder || "";
    text.style.marginTop=-(field.scrollTop || 0)+"px";
    mirror.appendChild(text);
    surface.appendChild(mirror);
    return mirror;
  }

  private focusItem(next:HTMLElement) {
    if (this.popup.style.visibility==="hidden") {
      this.pendingFocus=next;
      return;
    }
    next.focus();
    if (this.options.showAll) return;
    const item=next.getBoundingClientRect(), viewport=this.popup.getBoundingClientRect();
    if (item.top<viewport.top) this.popup.scrollTop+=item.top-viewport.top;
    else if (item.bottom>viewport.bottom) this.popup.scrollTop+=item.bottom-viewport.bottom;
  }

  private key(event:KeyboardEvent) {
    if (event.key==="Escape" && active===this) {
      event.preventDefault();
      this.close(true);
    } else if (!this.options.form && this.available && (event.key==="ArrowDown" || event.key==="ArrowUp")) {
      const items=Array.from(this.popup.querySelectorAll<HTMLButtonElement>(".panelButton")).filter(b=>!b.disabled);
      if (!items.length) return;
      event.preventDefault();
      const index=items.indexOf(event.target as HTMLButtonElement);
      const direction=event.key==="ArrowDown"?1:-1;
      this.open();
      const selected=items.find(b=>b.getAttribute("aria-selected")==="true" ||
        b.parentElement?.getAttribute("aria-selected")==="true" || b.parentElement?.getAttribute("data-selected")==="true");
      const next=index<0 ? selected ?? items[direction>0?0:items.length-1] : items[(index+direction+items.length)%items.length];
      if (next) this.focusItem(next);
    }
  }
}

export function labeledPopupButton(className:string, label:string, icon?:string) {
  const item=createPanelButton(className);
  if (icon) {
    const image=document.createElement("img");
    image.setAttribute("src","assets/"+icon+"-dark.png");
    image.setAttribute("alt","");
    item.appendChild(image);
  }
  const text=document.createElement("span");
  text.textContent=label;
  item.appendChild(text);
  item.setAttribute("aria-label",label);
  return item;
}

export function popupItem(label:string, icon:string|undefined, selected:boolean, choose:()=>void) {
  const item=labeledPopupButton("popupItem",label,icon);
  item.setAttribute("role","option");
  item.setAttribute("aria-selected",String(selected));
  item.addEventListener("click",choose);
  return item;
}
