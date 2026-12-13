// 単位は cm と秒。+z が手前、+y が上。描画と判定で同じ座標を使う。
export const size = Object.freeze({
  travelX: 22, front: 21, back: -21, speedX: 10.5, speedZ: 10,
  reel: 48, rest: 38, low: 5.95, speedY: 16,
  ring: 5, wire: .65, rod: .83, crest: 9, lip: 7.15, reach: 4.6,
  lift: 22, angle: 29 * Math.PI / 180, outlet: -29
})
const S = size
export const hooks = [
  {x:-16, z:-9, dx:.94, dz:.34117444},
  {x: 16, z:-9, dx:-.94, dz:.34117444},
  {x:  0, z:17, dx:.42, dz:-.9075241}
].map(h => {
  const n = Math.hypot(h.dx,h.dz)
  return {...h, dx:h.dx/n, dz:h.dz/n}
})
const clamp = (x,l=0,h=1) => Math.max(l,Math.min(h,x))
const mix = (a,b,t) => a+(b-a)*t
const ease = t => (t=clamp(t), t*t*(3-2*t))
const point = (x,y,z) => ({x,y,z})
const idleYaw = .21
const arc = 2.15
const bottom = S.crest - S.wire - S.rod
const contact = bottom + S.ring
const radius = S.ring - S.wire - S.rod

// 三角台を、掛かった棒の付け根から台の中心に向かって傾ける。
// 回転軸は輪の下辺との接点を通る。反対側の辺も台座から浮く。
export function deckPoint(deck,x,y,z){
  const {cx,cz,ux,uz,angle,height} = deck
  const a = (x-cx)*ux+(z-cz)*uz, b = y-bottom
  const c = Math.cos(angle), s = Math.sin(angle)
  const shift = a*(c-1)-b*s
  return point(x+ux*shift, bottom+height+a*s+b*c, z+uz*shift)
}

function bendContact(x,z,h) {
  const a=x-h.x, b=z-h.z
  const along=a*h.dx+b*h.dz, side=b*h.dx-a*h.dz
  // 棒先が輪の穴を通る余裕。外側に逃げすぎると、戻っても届かない。
  const excess = Math.max(0, Math.abs(along-arc)-1.25)
  const fits = excess**2+side**2 < radius**2 && along > -.85 && along < S.reach+2.15
  const near = Math.hypot(side, Math.max(0,-along,along-S.reach))
  if(near>S.ring+S.rod+S.wire) return null
  const yaw = Math.atan2(h.dx,h.dz)
  return {h,side,fits,near,
    yaw:yaw-Math.round(yaw/Math.PI)*Math.PI}
}

export class Machine {
  constructor(onEvent=()=>{}) {
    this.emit=onEvent
    this.reset()
  }
  reset(){
    this.phase='aim'
    this.step=0
    this.held=false
    this.time=0
    this.x=-S.travelX
    this.z=S.front
    this.y=S.rest
    this.dir=1
    this.swing={x:0,z:0,vx:0,vz:0}
    this.touch=null
    this.entry=0
    this.caught=null
    this.won=false
    this.deck={cx:0,cz:0,ux:0,uz:1,height:0,angle:0}
    this.free=false
    this.fall=0
    this.dropY=this.homeX=this.homeZ=this.duration=0
    this.prize=point(0,-10,0)
    this.ring={...point(this.x,this.y,this.z),yaw:idleYaw}
  }
  press(i){
    if(this.phase!=='aim'||this.held||i!==this.step) return false
    this.held=true
    this.emit('press')
    return true
  }
  release(i){
    if(!this.held||i!==this.step) return false
    this.held=false
    this.step++
    this.dir=1
    if(i===2){
      const t=this.touch
      // 先端が穴の中に入り、下辺が返しをくぐった状態で巻き上げた時だけ掛かる。
      if(t?.fits && Math.hypot(t.side,S.lip-this.y)<radius && this.y<=S.lip+.65){
        this.entry=ease((this.y-6.05)/3.15)
        this.caught=t.h
        const {x,z,dx,dz}=t.h
        const len=Math.hypot(x,z)
        Object.assign(this.deck,{cx:x+arc*dx,cz:z+arc*dz,ux:x/len,uz:z/len})
      }
      this.start('raise')
    }
    return true
  }
  start(phase){
    this.phase=phase
    this.time=0
  }
  retry(){
    if(this.phase!=='done') return false
    this.reset()
    return true
  }
  advance(seconds){
    // 描画のリフレッシュレートに関係なく、短い刻みで棒先の通過を調べる。
    while(seconds>1e-9){
      const dt=Math.min(seconds,1/120)
      this.tick(dt)
      seconds-=dt
    }
  }
  moveAxis(key,speed,lo,hi,dt){
    const target=this[key]+this.dir*speed*dt
    this[key]=clamp(target,lo,hi)
    if(target!==this[key]) this.dir*=-1
  }
  pendulum(dx,dz,dt){
    const p=this.swing
    const length=S.reel-this.y
    for(const [a,delta] of [['x',dx],['z',dz]]){
      p[a]-=delta
      const v='v'+a
      p[v]+=(-981/length*p[a]-3.6*(p[v]-delta/dt))*dt
      p[a]+=p[v]*dt
    }
  }
  sense(){
    if(this.touch || this.y>S.crest+S.ring+S.rod+S.wire) return
    for(const h of hooks){
      const t=bendContact(this.x+this.swing.x,this.z+this.swing.z,h)
      if(t){ this.touch=t; this.emit('metal'); break }
    }
  }
  pose(){
    const r=this.ring, t=this.touch, d=this.deck
    r.x=this.x+this.swing.x
    r.z=this.z+this.swing.z
    r.y=this.y
    r.yaw=idleYaw
    if(!t) return
    const {h,side}=t
    const weight=ease((15.5-this.y)/4)
    if(!t.fits){
      // 穴の外に当たった棒が輪を横に押しのける。
      const shift=weight*(S.ring+S.rod+S.wire-t.near)*.64*Math.sign(side||1)
      r.x-=h.dz*shift
      r.z+=h.dx*shift
      r.yaw=mix(idleYaw,t.yaw,weight*.48)
      return
    }
    // 下辺が丸い肩を滑る。先端を越えたら鎖の張りで内側に戻る。
    const seated=this.caught && ['raise','lift','open','lower','slack'].includes(this.phase)
    let slide=ease((this.y-6.05)/3.15)
    if(seated) slide=this.phase==='raise'?this.entry*(1-ease(this.time/.16)):0
    if(this.phase==='slack') slide=ease(this.time/.38)
    if(this.phase==='unhook') slide=1
    const a=mix(arc,S.reach+S.rod+S.wire+.15,slide)
    const w=seated?1:weight
    const offset=side*.62*slide
    r.x=mix(r.x,h.x+h.dx*a-h.dz*offset,w)
    r.z=mix(r.z,h.z+h.dz*a+h.dx*offset,w)
    r.yaw=mix(idleYaw,t.yaw,w)
    if(seated) r.y=Math.min(this.y,contact)+d.height
  }
  lift(u){
    const f=ease(u)
    this.deck.height=S.lift*f
    this.deck.angle=S.angle*ease((f-.08)/.92)
  }
  prizeMotion(dt){
    const p=this.prize
    if(!this.free){
      const top=deckPoint(this.deck,0,-1,0)
      p.x=top.x
      p.y=top.y-9
      p.z=top.z
    }else if(!this.won){
      // 落下を少しスローで見せる。底が取り出し口を抜けた時だけ鳴らす。
      this.fall+=dt*.56
      p.y=this.dropY-490.5*this.fall**2
      if(p.y-3.25<=S.outlet){
        this.won=true
        this.emit('chime')
      }
    }else if(p.y>S.outlet-10) p.y-=dt*68
  }
  tick(dt){
    if(this.phase==='done'){
      this.pendulum(0,0,dt)
      this.pose()
      return
    }
    this.time+=dt
    const oldX=this.x, oldZ=this.z
    switch(this.phase){
      case 'aim':
        if(!this.held) break
        if(this.step===0) this.moveAxis('x',S.speedX,-S.travelX,S.travelX,dt)
        if(this.step===1) this.moveAxis('z',-S.speedZ,S.back,S.front,dt)
        if(this.step===2){
          this.y=Math.max(S.low,this.y-S.speedY*dt)
          this.sense()
          if(this.y===S.low) this.release(2)
        }
        break
      case 'raise':
        this.y+=dt*17
        if(this.caught && this.y>=contact){
          this.y=contact
          this.start('lift')
          this.emit('latch')
        }else if(!this.caught && this.y>=S.rest) this.goHome()
        break
      case 'lift':
        this.lift(this.time/1.25)
        if(this.time>=1.25){
          this.free=true
          this.dropY=this.prize.y
          this.start('open')
        }
        break
      case 'open':
        if(this.time>=.93 && this.won) this.start('lower')
        break
      case 'lower':
        this.lift(1-this.time/1.05)
        if(this.time>=1.05) this.start('slack')
        break
      case 'slack':
        this.y=mix(contact,S.low,ease(this.time/.38))
        if(this.time>=.38) this.start('unhook')
        break
      case 'unhook':
        this.y+=dt*22
        if(this.y>=S.rest) this.goHome()
        break
      case 'home': {
        const f=ease(this.time/this.duration)
        this.x=mix(this.homeX,-S.travelX,f)
        this.z=mix(this.homeZ,S.front,f)
        if(f>=1) this.start('done')
        break
      }
    }
    this.pendulum(this.x-oldX,this.z-oldZ,dt)
    this.pose()
    this.prizeMotion(dt)
  }
  goHome(){
    this.y=S.rest
    this.touch=null
    this.homeX=this.x
    this.homeZ=this.z
    this.duration=.52+Math.hypot(this.x+S.travelX,this.z-S.front)/55
    this.start('home')
  }
}
