export class Sound {
  enabled=true
  // Safari で最初の指の操作中に音声出力を開始する。
  unlock(){
    const AC=window.AudioContext||window.webkitAudioContext
    if(!AC || !this.enabled) return
    try {
      if(!this.ctx){
        const c=this.ctx=new AC()
        const out=this.out=c.createGain()
        out.gain.value=.56
        out.connect(c.destination)
        const silent=c.createBufferSource()
        silent.buffer=c.createBuffer(1,1,c.sampleRate)
        silent.connect(out)
        silent.start()
      }
      if(this.ctx.state!=='running') this.ctx.resume().catch(()=>{})
    }catch{ this.enabled=false }
  }
  toggle(){
    this.enabled=!this.enabled
    this.unlock()
    if(this.out) this.out.gain.value=this.enabled?.56:0
    if(this.enabled) this.play('press')
  }
  note(hz,delay,length,volume,type='sine'){
    const c=this.ctx
    const t=c.currentTime+delay
    const osc=c.createOscillator(), amp=c.createGain()
    osc.frequency.value=hz
    osc.type=type
    osc.connect(amp)
    amp.connect(this.out)
    amp.gain.setValueAtTime(0,t)
    amp.gain.linearRampToValueAtTime(volume,t+.008)
    amp.gain.exponentialRampToValueAtTime(.0001,t+length)
    osc.start(t)
    osc.stop(t+length+.01)
  }
  play(event){
    if(!this.enabled||!this.out) return
    if(event==='press') this.note(294,0,.12,.24,'triangle')
    if(event==='metal') this.note(2250,0,.19,.065)
    if(event==='latch') this.note(740,0,.13,.14,'triangle')
    if(event==='chime'){
      for(const [f,delay] of [[988,0],[784,.31]]){
        this.note(f,delay,1.15,.44)
        this.note(f*2,delay,.42,.09)
      }
    }
  }
}
