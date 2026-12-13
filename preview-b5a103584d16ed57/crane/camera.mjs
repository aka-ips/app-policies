import { PerspectiveCamera } from './vendor/three/build/three.module.js'

export function cameraFor(aspect, side=false){
  // 視点・傾き・遠近感は元のまま。画角だけで台、輪、鎖、ケースを一律に拡大する。
  const distance=145
  const span=Math.max(91.5,72.8/aspect,Math.min(103,80/aspect))
  const camera=new PerspectiveCamera(2*Math.atan(span/(2*distance))*180/Math.PI,aspect,1,300)
  camera.position.set(side?distance:0,24,side?0:distance)
  camera.lookAt(0,14,0)
  // 縦の余裕が少ない時だけ構図を平行移動。出口の手前の縁と巻き取り口を画面内に保つ。
  const shift=Math.max(0,51-span/2)
  if(shift>0) camera.setViewOffset(span*aspect,span,0,shift,span*aspect,span)
  camera.updateMatrixWorld()
  return camera
}
