export type LiveInput = {body:Uint8Array; location:string};

export function bindStrengthSlider(id:string, handleId:string, fillId:string, read:()=>number, change:(value:number)=>void) {
  const slider = document.getElementById(id)!;
  const handle = document.getElementById(handleId)!;
  const fill = document.getElementById(fillId)!;
  let drag:{pointer:number; offset:number}|undefined;
  function set(value:number) { change(Math.max(1,Math.min(100,Math.round(value)))); }
  slider.addEventListener("pointerdown",event=>{
    if (event.button!==0) return;
    event.preventDefault(); slider.focus();
    const thumb = handle.getBoundingClientRect();
    if (event.clientX<thumb.left || event.clientX>thumb.right) {
      set(read()+(event.clientX<thumb.left ? -10 : 10));
      return;
    }
    drag={pointer:event.pointerId,offset:event.clientX-(thumb.left+thumb.width/2)};
    slider.setPointerCapture?.(event.pointerId);
  });
  document.addEventListener("pointermove",event=>{
    if (drag?.pointer!==event.pointerId || !drag) return;
    const track=slider.getBoundingClientRect(), size=handle.getBoundingClientRect().width;
    if (track.width>size) set(1+99*(event.clientX-drag.offset-track.left-size/2)/(track.width-size));
  });
  const finish=(event:PointerEvent)=>{ if (drag?.pointer===event.pointerId) drag=undefined; };
  document.addEventListener("pointerup",finish);
  document.addEventListener("pointercancel",finish);
  slider.addEventListener("keydown",event=>{
    const delta:Record<string,number>={ArrowLeft:-5,ArrowDown:-5,ArrowRight:5,ArrowUp:5,PageDown:-10,PageUp:10};
    const step=delta[event.key];
    if (event.key==="Home" || event.key==="End" || step!==undefined) {
      event.preventDefault(); set(event.key==="Home"?1:event.key==="End"?100:read()+step!);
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
  private running = false;
  private times:number[] = [];
  constructor(private input:()=>string|undefined, private capture:()=>Promise<T>,
    private generate:(input:T,current:()=>boolean)=>Promise<void>, private changed:()=>void,
    private error:(message:string)=>void, private wait=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms)),
    private now=()=>Date.now()) {}

  start() {
    if (this.active) return;
    this.active = true; this.epoch++; this.changed();
    if (!this.running) void this.loop();
  }
  stop() {
    if (!this.active) return;
    this.active = false; this.epoch++; this.changed();
  }
  private async loop() {
    this.running = true;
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
                await this.generate(packet,current);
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
    } finally { this.running = false; }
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
