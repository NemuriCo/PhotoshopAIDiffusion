export type LiveInput = {body:Uint8Array; location:string};
export type LiveFrame = {current():boolean; stopped:Promise<void>};

export function bindStrengthSlider(id:string, handleId:string, fillId:string, read:()=>number, change:(value:number)=>void, commit=()=>{}) {
  const slider = document.getElementById(id)!;
  const handle = document.getElementById(handleId)!;
  const fill = document.getElementById(fillId)!;
  let drag:{pointer:number; offset:number; changed:boolean}|undefined;
  function set(value:number) {
    const previous=read(), next=Math.max(1,Math.min(100,Math.round(value)));
    if(next!==previous)change(next);
    return read()!==previous;
  }
  slider.addEventListener("pointerdown",event=>{
    if (event.button!==0) return;
    event.preventDefault(); slider.focus();
    const thumb = handle.getBoundingClientRect();
    if (event.clientX<thumb.left || event.clientX>thumb.right) {
      if(set(read()+(event.clientX<thumb.left ? -10 : 10)))commit();
      return;
    }
    drag={pointer:event.pointerId,offset:event.clientX-(thumb.left+thumb.width/2),changed:false};
    slider.setPointerCapture?.(event.pointerId);
  });
  document.addEventListener("pointermove",event=>{
    if (drag?.pointer!==event.pointerId || !drag) return;
    const track=slider.getBoundingClientRect(), size=handle.getBoundingClientRect().width;
    if (track.width>size && set(1+99*(event.clientX-drag.offset-track.left-size/2)/(track.width-size)))drag.changed=true;
  });
  const finish=(event:PointerEvent)=>{
    if(drag?.pointer!==event.pointerId)return;
    const changed=drag.changed;
    drag=undefined;
    if(changed)commit();
  };
  document.addEventListener("pointerup",finish);
  document.addEventListener("pointercancel",finish);
  slider.addEventListener("lostpointercapture",finish);
  slider.addEventListener("keydown",event=>{
    const delta:Record<string,number>={ArrowLeft:-5,ArrowDown:-5,ArrowRight:5,ArrowUp:5,PageDown:-10,PageUp:10};
    const step=delta[event.key];
    if (event.key==="Home" || event.key==="End" || step!==undefined) {
      event.preventDefault();
      if(set(event.key==="Home"?1:event.key==="End"?100:read()+step!))commit();
    }
  });
  return (amount:number)=>{
    const fraction = (amount-1)*100/99+"%";
    slider.setAttribute("aria-valuenow",String(amount));
    slider.setAttribute("aria-valuetext",amount+"%");
    handle.style.left=fraction;
    fill.style.width=fraction;
  };
}

export class LiveScheduler<T extends LiveInput> {
  active = false;
  private epoch = 0;
  private task?:Promise<void>;
  private stopFrame?:()=>void;
  private times:number[] = [];
  constructor(private input:()=>string|undefined, private capture:()=>Promise<T>,
    private generate:(input:T,frame:LiveFrame)=>Promise<void>, private changed:()=>void,
    private error:(message:string)=>void, private wait=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms)),
    private now=()=>Date.now()) {}

  start() {
    if (this.active) return;
    this.active = true; this.epoch++; this.changed();
    this.task ??= Promise.resolve().then(()=>this.loop());
  }
  stop() {
    if (this.active) {
      this.active = false; this.epoch++; this.stopFrame?.(); this.changed();
    }
    return this.task;
  }
  private async loop() {
    try {
      while (this.active) {
        const epoch = this.epoch, current = () => this.active && this.epoch === epoch;
        let previous:T | undefined, signature:string|undefined;
        let oldest = this.now(), last = oldest, dirty = true;
        try {
          while (current()) {
            const value = this.input();
            if (value === undefined) { this.stop(); break; }
            const now = this.now();
            if (value !== signature) {
              if (!dirty) oldest = now;
              dirty = true; last = now; signature = value;
            }
            const mean = this.times.reduce((sum,t)=>sum+t,0)/Math.max(1,this.times.length);
            if (dirty && (now-last >= (mean > 1500 ? 250 : 0) || now-oldest >= 3000)) {
              const packet = await this.capture();
              if (!current() || this.input() === undefined) break;
              dirty = false;
              if (!previous || !await this.same(previous,packet)) {
                if (!current() || this.input() === undefined) break;
                const start = this.now();
                const stopped = new Promise<void>(resolve=>{this.stopFrame=resolve;});
                try { await this.generate(packet,{current,stopped}); }
                finally { this.stopFrame=undefined; }
                this.times.push(this.now()-start);
                if (this.times.length > 10) this.times.shift();
                previous = packet;
              }
            }
            if (current()) await this.wait(100);
          }
          if (current()) this.stop();
        } catch (e) {
          if (current()) { this.stop(); this.error(String(e)); }
        }
      }
    } finally { this.task = undefined; }
  }
  private async same(a:T,b:T) {
    if (a.location !== b.location || a.body.length !== b.body.length) return false;
    for (let start=0;start<a.body.length;start+=1024*1024) {
      const end = Math.min(start+1024*1024,a.body.length);
      for (let i=start;i<end;i++) if (a.body[i]!==b.body[i]) return false;
      if (end<a.body.length) await this.wait(0);
    }
    return true;
  }
}
