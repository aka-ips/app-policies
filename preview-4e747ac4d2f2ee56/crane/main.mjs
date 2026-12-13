import { Machine } from './game.mjs'
import { createView } from './scene.mjs'
import { Sound } from './sound.mjs'

const get=id=>document.getElementById(id)
const buttons=[...document.querySelectorAll('.play')]
const status=get('status')
const sound=new Sound()
const machine=new Machine(event=>sound.play(event))
let side=false, active=null, view, last, previous=''
let dirty=true, still=0

function message(){
  if(machine.won) return 'ピンポーン！'
  if(machine.phase==='done') return 'はずれ'
  if(machine.phase==='home') return '元の位置に戻ります'
  if(machine.phase!=='aim') return '巻き上げ中'
  const title=['リングをフックに掛けよう','② 前後　手前から奥へ','③ 下げる　底で自動巻き上げ'][machine.step]
  const hint=machine.step===2?'押している間だけ下降・離すと上昇':
    machine.step===0?'① 左右　押して移動・離すと決定':'押して移動・離すと決定'
  return title+'<small>'+hint+'</small>'
}
function refresh(){
  const msg=message()
  if(previous!==msg){
    previous=msg
    status.innerHTML=msg
    status.classList.toggle('result',machine.won)
  }
  const done=machine.phase==='done'
  get('retry').hidden=!done
  buttons.forEach((b,i)=>{
    b.disabled=machine.step!==i
    b.classList.toggle('used',i<machine.step)
    b.classList.toggle('pushed',machine.held&&machine.step===i)
  })
  if(!machine.held) active=null
}
function sync(){
  const now=performance.now()
  if(last!==undefined && !document.hidden){
    const dt=Math.min(.5,(now-last)/1000)
    const resting=machine.phase==='done'||(machine.phase==='aim'&&!machine.held)
    if(!resting || still<3){
      machine.advance(dt)
      still=resting?still+dt:0
      dirty=true
    }
  }
  last=now
}
function frame(){
  sync()
  if(dirty){
    view.draw(machine)
    refresh()
    dirty=false
  }
  requestAnimationFrame(frame)
}
function begin(i,id){
  sync()
  if(active || !machine.press(i)) return false
  active={i,id}
  still=0
  dirty=true
  refresh()
  return true
}
function finish(id){
  if(!active || active.id!==id) return
  sync()
  machine.release(active.i)
  active=null
  dirty=true
  refresh()
}
function resize(){
  view.resize(side)
  dirty=true
}
function changeView(next){
  side=next
  get('front').setAttribute('aria-pressed',String(!side))
  get('side').setAttribute('aria-pressed',String(side))
  resize()
}
function bind(){
  for(const type of ['pointerdown','touchend','keydown','click']){
    window.addEventListener(type,()=>sound.unlock(),{capture:true,passive:true})
  }
  buttons.forEach((b,i)=>{
    b.addEventListener('pointerdown',e=>{
      if(e.button!==0) return
      e.preventDefault()
      if(begin(i,e.pointerId)) b.setPointerCapture(e.pointerId)
    })
    b.addEventListener('lostpointercapture',e=>finish(e.pointerId))
    b.addEventListener('keydown',e=>{
      if(!['Enter','Space'].includes(e.code)) return
      e.preventDefault()
      if(!e.repeat) begin(i,e.code)
    })
  })
  for(const type of ['pointerup','pointercancel']){
    window.addEventListener(type,e=>finish(e.pointerId),true)
  }
  window.addEventListener('keyup',e=>finish(e.code))
  window.addEventListener('blur',()=>finish(active?.id))
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden) finish(active?.id)
    last=performance.now()
    dirty=true
  })
  get('front').onclick=()=>changeView(false)
  get('side').onclick=()=>changeView(true)
  get('sound').onclick=()=>{
    sound.toggle()
    get('sound').setAttribute('aria-pressed',String(sound.enabled))
  }
  get('retry').onclick=()=>{
    if(machine.retry()){
      active=null
      still=0
      last=performance.now()
      sound.play('press')
      changeView(false)
      refresh()
    }
  }
  window.addEventListener('resize',resize)
  new ResizeObserver(resize).observe(document.querySelector('canvas'))
}
try{
  view=createView(document.querySelector('canvas'))
  resize()
  view.draw(machine)
  bind()
  refresh()
  requestAnimationFrame(frame)
}catch(error){
  console.error(error)
  document.querySelector('.error').hidden=false
  buttons.forEach(b=>b.disabled=true)
}
