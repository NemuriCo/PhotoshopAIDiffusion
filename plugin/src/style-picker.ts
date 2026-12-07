import {createPanelButton} from "./panel-button.js";
import {PopupMenu} from "./popup-menu.js";
export type PickerStyle = {id:string; name:string; icon:string; builtin?:boolean};

const element = (id:string) => document.getElementById(id)!;
const storageKey = "krita.recentStyles";

export class StylePicker {
  private button = element("style") as HTMLButtonElement;
  private menu = element("styleMenu");
  private popup = new PopupMenu(this.button,this.menu,{anchor:element("styleFace")});
  private styles: PickerStyle[] = [];
  private recent: string[] = [];
  private limit = 0;
  private showBuiltins = true;
  private defaultId = "";
  private unavailableInitial?: PickerStyle;
  private current = "";
  private doc?: number;
  private selections = new Map<number,string>();
  get value() { return this.current; }

  constructor(private changed:()=>void) {}
  unavailable(label:string) {
    this.styles = []; this.current = ""; this.button.disabled = true;
    element("styleLabel").textContent = label;
    element("styleIcon").style.display = "none";
    this.menu.innerHTML = ""; this.popup.close();
  }
  load(styles:PickerStyle[], defaults:string[], limit:number, initial:PickerStyle, preferred?:string) {
    this.unavailableInitial = styles.some(s=>s.id===initial.id) ? undefined : initial;
    this.styles = styles; this.limit = limit;
    this.defaultId = this.unavailableInitial ? styles[0]?.id || "" : initial.id;
    let recent:unknown = defaults;
    try {
      const saved = typeof localStorage === "undefined" ? null : localStorage.getItem(storageKey);
      if (saved) recent = JSON.parse(saved);
    } catch (error) { console.warn("Recent Styles",error); }
    this.recent = (Array.isArray(recent) && recent.every(id => typeof id === "string") ? recent : defaults).slice(0,limit);
    this.select(preferred || (this.doc === undefined ? "" : this.selections.get(this.doc)) || this.defaultId);
  }
  setDocument(id:number|undefined, saved?:string) {
    if (id === this.doc) return;
    this.doc = id; this.popup.close();
    if(id!==undefined && saved)this.selections.set(id,saved);
    if (this.styles.length) this.select(id === undefined ? this.defaultId : this.selections.get(id) || this.defaultId);
  }
  select(id:string) {
    const selected = (this.unavailableInitial?.id === id ? this.unavailableInitial : this.styles.find(s=>s.id===id))
      || this.styles.find(s=>s.id===this.defaultId) || this.styles[0];
    if (!selected) return;
    this.current = selected.id;
    if (this.doc !== undefined) this.selections.set(this.doc,selected.id);
    this.button.disabled = false;
    this.draw(selected);
  }
  used(id:string) {
    if (!this.limit || !this.styles.some(style => style.id === id)) return;
    if (this.recent[0] === id && !this.unavailableInitial) return;
    this.recent = [id,...this.recent.filter(previous=>previous!==id)].slice(0,this.limit);
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(storageKey,JSON.stringify(this.recent));
    } catch (error) { console.warn("Recent Styles",error); }
    if (this.current !== this.unavailableInitial?.id) this.unavailableInitial = undefined;
    const selected = this.styles.find(style=>style.id===this.current);
    if (selected) this.draw(selected);
  }
  configure(limit:number, showBuiltins:boolean) {
    this.limit = limit;
    this.showBuiltins = showBuiltins;
    this.recent = this.recent.slice(0,limit);
    const selected = this.styles.find(style=>style.id===this.current);
    if (selected) this.draw(selected);
  }
  private draw(selected:PickerStyle) {
    const label = (s:PickerStyle) => s.name + (s === this.unavailableInitial || this.recent.includes(s.id) ? " ★" : "");
    const icon = (s:PickerStyle) => "assets/"+s.icon+"-dark.png";
    element("styleIcon").setAttribute("src",icon(selected));
    element("styleIcon").style.display = "block";
    element("styleLabel").textContent = label(selected);
    this.button.setAttribute("data-selected-style",selected.id);
    this.menu.innerHTML = "";
    const visible = this.styles.filter(s=>this.showBuiltins || !s.builtin || s===selected);
    const recent = this.recent.map(id=>visible.find(s=>s.id===id)).filter((s):s is PickerStyle=>!!s);
    if (this.unavailableInitial && (this.showBuiltins || this.unavailableInitial===selected)) recent.unshift(this.unavailableInitial);
    const remaining = visible.filter(s=>!this.recent.includes(s.id));
    for (const s of [...recent,...remaining]) {
      if (recent.length && s === remaining[0]) {
        const separator = document.createElement("div"); separator.setAttribute("role","separator"); this.menu.appendChild(separator);
      }
      const item = document.createElement("div");
      item.className = "commandFace styleOption";
      item.setAttribute("role","option"); item.setAttribute("data-style-id",s.id);
      item.setAttribute("aria-selected",String(s.id === selected.id));
      const hit = createPanelButton("commandHit");
      hit.setAttribute("aria-label", label(s));
      const art = document.createElement("div");
      art.className = "commandArt";
      art.setAttribute("aria-hidden","true");
      const img = document.createElement("img");
      img.setAttribute("src",icon(s)); img.setAttribute("alt","");
      img.setAttribute("width","16px"); img.setAttribute("height","16px");
      const text = document.createElement("span"); text.textContent = label(s);
      art.appendChild(img); art.appendChild(text);
      item.appendChild(hit); item.appendChild(art);
      item.addEventListener("click",() => {
        this.select(s.id); this.popup.close(true); this.changed();
      });
      this.menu.appendChild(item);
    }
  }
}
