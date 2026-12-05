export type LiveInput = {body:Uint8Array; location:string};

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
