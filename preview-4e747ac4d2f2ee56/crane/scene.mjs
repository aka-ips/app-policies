import * as T from './vendor/three/build/three.module.js'
import { hooks, size as S, deckPoint } from './game.mjs'
import { cameraFor } from './camera.mjs'

const V=(x,y,z)=>new T.Vector3(x,y,z)
const up=V(0,1,0)
const plain=color=>new T.MeshBasicMaterial({color})
const enamel=(color,shininess=52)=>new T.MeshPhongMaterial({color,shininess,specular:0x5b545a})
function mesh(parent,geo,material,x=0,y=0,z=0){
  const obj=new T.Mesh(geo,material)
  parent.add(obj)
  obj.position.set(x,y,z)
  return obj
}
function group(parent,x=0,y=0,z=0){
  const obj=new T.Group()
  parent.add(obj)
  obj.position.set(x,y,z)
  return obj
}
const box=(p,m,w,h,d,...xyz)=>mesh(p,new T.BoxGeometry(w,h,d),m,...xyz)
const cyl=(p,m,r,h,...xyz)=>mesh(p,new T.CylinderGeometry(r,r,h,36),m,...xyz)
const ball=(p,m,r,...xyz)=>mesh(p,new T.SphereGeometry(r,20,14),m,...xyz)
const hoop=(p,m,r,t,...xyz)=>mesh(p,new T.TorusGeometry(r,t,18,64),m,...xyz)
const pipe=(p,m,path,r)=>mesh(p,new T.TubeGeometry(path,32,r,16,false),m)
function span(obj,a,b){
  const delta=b.clone().sub(a)
  obj.position.copy(a).lerp(b,.5)
  obj.scale.y=delta.length()
  if(obj.scale.y>1e-5) obj.quaternion.setFromUnitVectors(up,delta.normalize())
}
function texture(w,h,draw){
  // Node での形状点検は材質用の画像だけを省く。
  if(typeof document==='undefined') return null
  const c=document.createElement('canvas')
  c.width=w
  c.height=h
  draw(c.getContext('2d'),w,h)
  const map=new T.CanvasTexture(c)
  map.colorSpace=T.SRGBColorSpace
  return map
}
function print(p,w,h,map,...xyz){
  return mesh(p,new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({map,transparent:true,depthWrite:false}),...xyz)
}

// 曲面に映る天井灯・窓枠・床の帯を球面上で焼く。小さな金属部品で共用する。
function reflection(){
  return texture(384,384,(ctx,w,h)=>{
    const data=ctx.createImageData(w,h)
    const stops=[
      [-1,[249,249,255]],[-.87,[119,130,157]],[-.62,[255,231,219]],
      [-.46,[143,125,147]],[-.38,[45,40,65]],[-.22,[106,89,117]],
      [-.19,[255,240,223]],[-.04,[244,250,255]],[0,[46,40,63]],
      [.12,[54,55,83]],[.23,[172,188,213]],[.46,[241,249,255]],
      [.53,[255,255,255]],[.64,[118,140,175]],[.88,[251,249,255]],[1,[253,251,255]]
    ]
    for(let j=0;j<h;j++) for(let i=0;i<w;i++){
      const x=i*2/w-1, y=1-j*2/h
      const z=Math.sqrt(Math.max(0,1-x*x-y*y))
      const u=Math.atan2(2*x*z,2*z*z-1)
      const v=Math.max(-1,Math.min(1,2*y*z+.07*Math.sin(3*u)))
      const k=stops.findIndex(([q])=>q>=v)
      const [lo,a]=stops[Math.max(k-1,0)],[hi,b]=stops[k]
      const f=(v-lo)/(hi-lo||1)
      const rim=Math.min(1,z*4)
      const white=Math.exp(-((u+.75)**2)*22)+.9*Math.exp(-((u-1.76)**2)*80)
      const dark=.72*Math.exp(-((u+.12)**2)*19)+.55*Math.exp(-((u-1.25)**2)*18)
      const n=(j*w+i)*4
      for(let c=0;c<3;c++){
        const light=(a[c]+(b[c]-a[c])*f)*(1-dark)+white*225
        data.data[n+c]=35+rim*(light-35)
      }
      data.data[n+3]=255
    }
    ctx.putImageData(data,0,0)
  })
}

function backdrop(){
  return texture(1024,1536,(g,w,h)=>{
    const grad=g.createLinearGradient(0,0,0,h)
    for(const [p,c] of [[0,'#e187aa'],[.19,'#ffc6dd'],[.56,'#ffe4eb'],[.83,'#f5b7d8'],[1,'#ae86ae']]) grad.addColorStop(p,c)
    g.fillStyle=grad
    g.fillRect(0,0,w,h)
    g.fillStyle='#ffffff45'
    for(let x=-h;x<w;x+=182){
      g.beginPath()
      g.moveTo(x,h)
      g.lineTo(x+72,h)
      g.lineTo(x+h+72,0)
      g.lineTo(x+h,0)
      g.fill()
    }
    for(let j=0;j<6;j++) for(let i=0;i<5;i++){
      const r=[43,85,29,64,35][(i+2*j)%5]
      g.save()
      g.translate(i*245+56+(j%2)*131,j*260+80)
      g.rotate(i*.33+j*.46)
      g.beginPath()
      for(let k=0;k<10;k++){
        const t=k*Math.PI/5, a=k%2?r*.49:r
        g.lineTo(Math.sin(t)*a,Math.cos(t)*a)
      }
      g.closePath()
      g.strokeStyle='#ffffff8a'
      g.lineWidth=7
      g.lineJoin='round'
      if(r<60) g.fill()
      else g.stroke()
      g.restore()
    }
    const shade=g.createLinearGradient(0,0,w,0)
    for(const [p,c] of [[0,'#4c254955'],[.13,'#ffffff00'],[.87,'#ffffff00'],[1,'#4c254955']]) shade.addColorStop(p,c)
    g.fillStyle=shade
    g.fillRect(0,0,w,h)
  })
}
function star(p,m,r,...xyz){
  const path=new T.Shape()
  for(let k=0;k<10;k++){
    const a=k*Math.PI/5,b=k%2?r*.54:r
    path[k?'lineTo':'moveTo'](Math.sin(a)*b,Math.cos(a)*b)
  }
  path.closePath()
  return mesh(p,new T.ExtrudeGeometry(path,{depth:.18,bevelSize:.08,bevelThickness:.09,bevelSegments:3}),m,...xyz)
}
function diskShadow(){
  return texture(128,128,g=>{
    const shade=g.createRadialGradient(64,64,0,64,64,64)
    shade.addColorStop(0,'#261633a0')
    shade.addColorStop(.51,'#36234766')
    shade.addColorStop(1,'#281d4200')
    g.fillStyle=shade
    g.fillRect(0,0,128,128)
  })
}

function cabinet(root,m){
  const rails=[]
  const paper=new T.MeshBasicMaterial({map:backdrop()})
  const trim=enamel(0xf8d8e4), lamp=plain(0xfffcfb), ice=plain(0xb7fcff)
  for(let i=0;i<4;i++){
    const wall=group(root)
    wall.rotation.y=i*Math.PI/2
    // 背板は片面。視点側の板は裏から透ける。
    mesh(wall,new T.PlaneGeometry(73,114),paper,0,22,-36)
    for(const x of [-34,34]){
      box(wall,m.steel,2.5,109,1,x,22,-34.8)
      box(wall,lamp,.66,109,.5,x,22,-34.16)
    }
    box(wall,m.steel,70,2,1.2,0,58,-34)
    box(wall,ice,69,.85,1.3,0,56.6,-34)
    const rail=group(wall)
    rails.push(rail)
    box(rail,trim,70,7,1,0,-26,-34.7)
    box(rail,m.steel,70,1.1,1.4,0,-22,-34)
    box(rail,lamp,70,.48,1,0,-21.35,-34)
    // 取り出し口の四周
    box(wall,trim,72,2,18,0,-30,-27)
    box(wall,m.steel,37,1.2,1.1,0,-28.45,-18)
    box(wall,ice,36,.45,.52,0,-27.84,-18)
    box(wall,m.ink,36,14,.8,0,-36,-17.5)
  }
  box(root,m.ink,72,1,72,0,-43,0)
  // 奥に残る棚受けと側枠
  for(const sign of [-1,1]){
    const x=sign*20
    box(root,m.steel,2.2,2.1,23,x,-3.15,-23)
    box(root,m.white,1.65,.42,23,x,-1.92,-23)
    box(root,m.steel,3,8,2,x,-5.6,-33)
    box(root,m.steel,2.3,2.2,70,sign*29,57.5,0)
    box(root,lamp,.86,.4,69,sign*29,56.3,0)
  }
  return side=>rails.forEach((rail,i)=>rail.visible=i!==(side?3:2))
}

function platform(root,m){
  const board=group(root)
  const outline=new T.Shape()
  outline.moveTo(-21,-13)
  outline.lineTo(21,-13)
  outline.quadraticCurveTo(24,-13,22.5,-10.4)
  outline.lineTo(1.6,23)
  outline.quadraticCurveTo(0,25.2,-1.6,23)
  outline.lineTo(-22.5,-10.4)
  outline.quadraticCurveTo(-24,-13,-21,-13)
  function layer(mat,height,depth,bevel){
    const g=new T.ExtrudeGeometry(outline,{depth,bevelSegments:3,bevelThickness:bevel,bevelSize:bevel})
    g.rotateX(Math.PI/2)
    mesh(board,g,mat,0,height,0)
  }
  const glass=new T.MeshPhongMaterial({color:0x86dafa,specular:0xffffff,transparent:true,opacity:.44,depthWrite:false})
  layer(glass,-.16,1.4,.16)
  const points=outline.getPoints(10)
  for(const [y,r,mat] of [[-.12,.21,m.blue],[-.33,.085,m.glint],[-1.58,.19,m.steel]]){
    const loop=new T.CurvePath()
    for(let i=1;i<points.length;i++){
      const a=points[i-1],b=points[i]
      loop.add(new T.LineCurve3(V(a.x,y,a.y),V(b.x,y,b.y)))
    }
    mesh(board,new T.TubeGeometry(loop,196,r,8,true),mat)
  }
  for(const h of hooks){
    const base=group(board,h.x,0,h.z)
    base.rotation.y=-Math.atan2(h.dz,h.dx)
    print(base,7.6,7.6,m.shadow,0,.025,0).rotation.x=-Math.PI/2
    cyl(base,m.steel,2.14,1.14,0,.36,0)
    cyl(base,m.steel,1.78,.52,0,-1.8,0)
    cyl(base,m.ink,1.16,.11,0,.97,0)
    for(let i=0;i<3;i++){
      const a=i*2*Math.PI/3
      cyl(base,m.ink,.19,.08,1.65*Math.cos(a),.95,1.65*Math.sin(a))
    }
    const bend=new T.CurvePath()
    bend.add(new T.LineCurve3(V(0,.9,0),V(0,6.8,0)))
    bend.add(new T.CubicBezierCurve3(V(0,6.8,0),V(0,8.1,0),V(.65,S.crest,0),V(1.85,S.crest,0)))
    bend.add(new T.CubicBezierCurve3(V(1.85,S.crest,0),V(2.7,S.crest,0),V(3.53,7.99,0),V(S.reach,S.lip,0)))
    pipe(base,m.steel,bend,S.rod)
    ball(base,m.steel,S.rod,S.reach,S.lip,0)
  }
  return board
}

function carriage(root,m){
  const bridge=group(root)
  for(const z of [-4,4]){
    cyl(bridge,m.steel,1.01,62,0,56.75,z).rotation.z=Math.PI/2
    for(const x of [-29,29]) box(bridge,m.white,4,3,4,x,56.75,z)
  }
  const head=group(bridge)
  head.scale.set(.92,1,.92)
  const pink=enamel(0xff6098)
  const profile=[[0,50.7],[6.7,50.7],[7.57,51],[8.07,51.6],[8.2,52.2],[8.2,54.4],[8.04,55.1],[7.32,55.7],[6.9,55.82],[0,55.82]]
  mesh(head,new T.LatheGeometry(profile.map(p=>new T.Vector2(...p)),64),m.white)
  cyl(head,m.steel,6.75,1,0,50.52,0)
  cyl(head,pink,8.24,1.5,0,53.22,0)
  cyl(head,m.steel,8.245,.23,0,52.38,0)
  cyl(head,m.glint,7,.29,0,50.91,0)
  cyl(head,m.ink,3.4,.52,0,49.83,0)
  cyl(head,m.steel,2.6,1.42,0,48.9,0)
  cyl(head,m.ink,1.44,.27,0,48.1,0)
  for(const a of [0,Math.PI/2]){
    const badge=group(head)
    badge.rotation.y=a
    cyl(badge,m.white,2.22,.47,0,53.3,8.22).rotation.x=Math.PI/2
    hoop(badge,m.gold,2.07,.21,0,53.3,8.46)
    star(badge,m.gold,1.56,0,53.3,8.52)
  }
  const chain=cyl(root,m.steel,.17,1)
  const beads=new T.InstancedMesh(new T.SphereGeometry(.48,12,10),m.steel,48)
  beads.frustumCulled=false
  root.add(beads)
  const ring=group(root)
  hoop(ring,m.steel,S.ring,S.wire)
  hoop(ring,m.gold,1,.3,0,5.82,0).rotation.y=Math.PI/2
  const matrix=new T.Matrix4()
  return machine=>{
    bridge.position.z=machine.z
    head.position.x=machine.x
    const r=machine.ring
    const a=V(machine.x,S.reel,machine.z), b=V(r.x,r.y+6.68,r.z)
    span(chain,a,b)
    const count=Math.max(0,Math.floor(a.distanceTo(b)/1.12))
    beads.count=count
    for(let i=0;i<count;i++){
      const q=b.clone().lerp(a,(i+.5)*1.12/chain.scale.y)
      beads.setMatrixAt(i,matrix.makeTranslation(q.x,q.y,q.z))
    }
    beads.instanceMatrix.needsUpdate=true
    ring.position.set(r.x,r.y,r.z)
    ring.rotation.y=r.yaw
  }
}

function gift(root,m){
  const prize=group(root)
  const coral=enamel(0xe42760), lid=enamel(0xff5082)
  const satin=enamel(0xffba36)
  box(prize,coral,14,5.2,10,0,-.65,0)
  box(prize,enamel(0xad214f),14.12,.24,10.12,0,1.46,0)
  box(prize,lid,14.6,1.75,10.6,0,2.375,0)
  box(prize,satin,1.85,6.55,10.67)
  box(prize,satin,14.68,6.58,1.85)
  for(const sign of [-1,1]){
    const bow=hoop(prize,satin,1.55,.42,sign*1.69,4.1,0)
    bow.scale.set(1.15,.55,1)
    bow.rotation.z=sign*.38
  }
  ball(prize,m.gold,.98,0,3.9,0)
  for(const a of [0,Math.PI/2]){
    const badge=group(prize)
    badge.rotation.y=a
    const z=a?7.38:5.38
    cyl(badge,m.gold,1.95,.27,0,-.45,z).rotation.x=Math.PI/2
    cyl(badge,m.white,1.65,.27,0,-.45,z+.1).rotation.x=Math.PI/2
    star(badge,coral,1.2,0,-.45,z+.3)
  }
  const ties=hooks.map(({x,z})=>{
    const end=V(x*.38,3.26,z>0?4.6:-4.3)
    hoop(prize,m.gold,.51,.16,...end.toArray())
    return {x,z,end,wire:cyl(root,m.steel,.114,1)}
  })
  return machine=>{
    const {deck,prize:p,free,fall}=machine
    prize.visible=p.y>S.outlet-7
    prize.position.set(p.x,p.y,p.z)
    prize.rotation.z=free?-fall*.7:0
    prize.rotation.y=free?fall*.75:0
    for(const {x,z,wire,end} of ties){
      const top=deckPoint(deck,x,-1.94,z)
      const a=V(top.x,top.y,top.z)
      const b=end.clone().add(prize.position)
      wire.visible=!free || fall<.117
      if(wire.visible) span(wire,a,b.lerp(a,Math.min(1,fall/.117)))
    }
  }
}

export function makeScene(){
  const world=new T.Scene()
  world.background=new T.Color(0xf9cadf)
  world.add(new T.HemisphereLight(0xfffaff,0xffdbcc,1.63))
  const key=new T.DirectionalLight(0xfff9f4,1.92)
  key.position.set(28,70,46)
  world.add(key)
  const rim=new T.DirectionalLight(0xb8e8ff,1.1)
  rim.position.set(-58,20,-15)
  world.add(rim)
  const matcap=reflection()
  const m={
    steel:new T.MeshMatcapMaterial({matcap}),
    gold:new T.MeshMatcapMaterial({matcap,color:0xffcc63}),
    glint:plain(0xc7ffff), blue:enamel(0x22acf4),
    white:enamel(0xfff7f5), ink:enamel(0x2d203f), shadow:diskShadow()
  }
  const setSide=cabinet(world,m)
  const board=platform(world,m), move=carriage(world,m), hang=gift(world,m)
  return {world,setSide,update(machine){
    const d=machine.deck
    const o=deckPoint(d,0,0,0)
    board.position.set(o.x,o.y,o.z)
    board.quaternion.setFromAxisAngle(V(-d.uz,0,d.ux),d.angle)
    move(machine)
    hang(machine)
  }}
}

export function createView(canvas){
  const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:false,powerPreference:'low-power'})
  const scene=makeScene()
  let camera
  return {
    resize(side){
      const w=Math.max(1,canvas.clientWidth), h=Math.max(1,canvas.clientHeight)
      renderer.setPixelRatio(Math.min(2,window.devicePixelRatio||1))
      renderer.setSize(w,h,false)
      scene.setSide(side)
      camera=cameraFor(w/h,side)
    },
    draw(machine){
      scene.update(machine)
      renderer.render(scene.world,camera)
    }
  }
}
