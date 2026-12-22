import * as T from 'three'
import {wrap} from './movement.js'
const {clamp,damp}=T.MathUtils

// Camera azimuth is the input reference. No automatic orbit around the
// player during strafing: holding A/D must not steer the camera in a circle.
export class FollowCamera{
  constructor(camera,canvas,model,height,obstacles,collision=null,entryPitch=.195){
    this.entryPitch=entryPitch
    this.camera=camera
    this.model=model
    this.collision=collision
    this.height=height
    this.obstacles=obstacles.map(parts=>{
      const box=new T.Box3()
      for(const part of parts)box.expandByObject(part)
      return {parts,box:box.expandByScalar(.19)}
    })
    this.anchor=new T.Vector3()
    this.lead=new T.Vector3()
    this.ray=new T.Ray()
    this.hit=new T.Vector3()
    this.drag=null
    canvas.style.touchAction='none'
    canvas.onpointerdown=e=>{
      canvas.setPointerCapture(e.pointerId)
      this.drag=e.pointerId
      this.centering=false
    }
    canvas.onlostpointercapture=()=>{this.drag=null}
    canvas.onpointermove=e=>{
      if(this.drag!==e.pointerId)return
      this.targetYaw-=e.movementX*.005
      this.targetPitch=clamp(this.targetPitch+e.movementY*.004,-.19,1.1)
    }
    canvas.addEventListener('wheel',e=>{
      e.preventDefault()
      this.zoom=clamp(this.zoom*Math.exp(clamp(e.deltaY*(e.deltaMode?16:1),-300,300)*.001),.55,7.8)
    },{passive:false})
    this.reset()
  }
  setModel(model,height){
    this.model=model
    this.height=height
    this.reset()
  }
  reset(){
    this.centering=false
    this.portrait=false
    this.yaw=this.targetYaw=this.model.rotation.y-Math.PI
    this.pitch=this.targetPitch=this.entryPitch
    this.radius=this.zoom=this.height*2.12
    this.arm=this.radius
    this.lead.setScalar(0)
    this.anchor.copy(this.model.position)
    this.anchor.y+=this.height*.665
    this.camera.fov=45
    this.update(0,new T.Vector3())
  }
  align(){
    this.portrait=false
    this.centering=true
    this.targetPitch=.195
    this.zoom=this.height*2.12
    this.targetYaw=this.yaw+wrap(this.model.rotation.y-Math.PI-this.yaw)
  }
  inspect(){
    this.portrait=true
    this.centering=false
    this.yaw=this.targetYaw=this.model.rotation.y+.06
    this.pitch=this.targetPitch=.016
    this.radius=this.zoom=this.arm=this.height*.465
    this.lead.setScalar(0)
    this.anchor.copy(this.model.position)
    this.anchor.y+=this.height*.89
    this.camera.fov=39
    this.update(0,new T.Vector3())
  }
  update(dt,velocity){
    const boost=clamp((velocity.length()-1)/4.1,0,1)
    if(this.centering&&Math.abs(this.targetYaw-this.yaw)<.003)this.centering=false
    this.yaw=damp(this.yaw,this.targetYaw,this.centering?10:23,dt)
    this.pitch=damp(this.pitch,this.targetPitch,20,dt)
    this.radius=damp(this.radius,this.zoom+boost*.23,9,dt)
    const cam=this.camera
    cam.fov=damp(cam.fov,this.portrait?39:45+boost*4,6,dt)
    cam.updateProjectionMatrix()
    // Follow the controller root, independent of the vertical stride of the pelvis.
    this.lead.lerp(velocity,1-Math.exp(-5*dt))
    const zoomFocus=this.portrait?0:T.MathUtils.smoothstep(this.radius,.65,2.1)
    const height=damp(this.anchor.y,this.model.position.y+this.height*T.MathUtils.lerp(.89,.665,zoomFocus),12,dt)
    this.anchor.lerp(this.model.position,1-Math.exp(-17*dt))
    this.anchor.y=height
    const focus=this.ray.origin.copy(this.anchor).addScaledVector(this.lead,.103)
    const c=Math.cos(this.pitch)
    const dir=this.ray.direction.set(c*Math.sin(this.yaw),Math.sin(this.pitch),c*Math.cos(this.yaw))
    let allowed=this.radius
    for(const {box,parts} of this.obstacles){
      const gap=this.ray.intersectBox(box,this.hit)?this.hit.distanceTo(focus):Infinity
      // At the rail there may be less than 30 cm of clearance. Fade the
      // obstruction instead of forcing the camera through the character.
      const occluded=gap<this.radius+.12&&gap<2.15
      if(!occluded)allowed=Math.min(allowed,gap-.04)
      for(const part of parts){
        const mat=part.material
        const alpha=dt===0?Number(!occluded):damp(mat.opacity,occluded?0:1,occluded?31:11,dt)
        mat.opacity=alpha>.995?1:alpha
        part.visible=mat.opacity>.01
        mat.transparent=mat.opacity<1
        mat.depthWrite=!mat.transparent
      }
    }
    if(this.collision){
      const gap=this.collision.cast(this.ray,allowed+.14)
      allowed=Math.min(allowed,gap-.14)
    }else if(dir.y<0)allowed=Math.min(allowed,(focus.y-.14)/-dir.y)
    allowed=Math.max(this.collision ? .075 : .4,allowed)
    this.arm=allowed<this.arm?allowed:damp(this.arm,allowed,9,dt)
    cam.position.copy(focus).addScaledVector(dir,this.arm)
    cam.lookAt(focus)
  }
}
