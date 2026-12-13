import { PerspectiveCamera } from './vendor/three/build/three.module.js'

export function cameraFor(aspect, side=false){
  // 目の高さは台から24 cm。軸の延長線上から、ほぼ水平に見る。
  const distance=145
  const span=Math.max(104,76/aspect)
  const camera=new PerspectiveCamera(2*Math.atan(span/(2*distance))*180/Math.PI,aspect,1,300)
  camera.position.set(side?distance:0,24,side?0:distance)
  camera.lookAt(0,14,0)
  camera.updateMatrixWorld()
  return camera
}
