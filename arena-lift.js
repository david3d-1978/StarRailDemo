import * as T from 'three'
import {bakeCollision} from './collision.js'
import {wrap} from './movement.js'

const {smoothstep,lerp,clamp}=T.MathUtils
const vec=(...v)=>new T.Vector3(...v)
const metal=(color,metalness=.42)=>new T.MeshStandardMaterial({color,metalness,roughness:.54})
function box(parent,mat,x,y,z,w,h,d){
  const mesh=new T.Mesh(new T.BoxGeometry(w,h,d),mat)
  mesh.position.set(x,y,z)
  mesh.receiveShadow=true
  parent.add(mesh)
  return mesh
}

// There is no climb action. Bridge the actual platform lip with a visible
// loading ramp. A single smooth walking surface runs under the anti-slip bars.
function ringRamp(scene,collision){
  const x=4.28,z=146,end=150.02,foot=-24.75,head=-23.875
  const run=end-z,rise=head-foot,d=Math.hypot(run,rise)
  const ramp=new T.Group()
  ramp.name='ArenaAccessRamp'
  ramp.rotation.x=-Math.atan2(rise,run)
  ramp.position.set(x,foot,z)
  scene.add(ramp)
  const steel=metal(0x424758),edge=metal(0xc59051),grip=metal(0x677387)
  const deck=box(ramp,steel,0,-.07,d/2,3.8,.14,d+.1)
  for(const sign of [-1,1]){
    box(ramp,edge,1.82*sign,.01,d/2,.1,.05,d)
    box(ramp,steel,1.89*sign,-.11,d/2,.08,.31,d)
  }
  for(let j=0;j<15;j++)box(ramp,grip,0,.006,(j+.5)*d/15,3.48,.015,.061)
  collision.trees.add(bakeCollision(deck))
}

// Blend the measured tread profile with its grade so the bevels cannot
// present the capsule with a double riser or the ground one storey below.
function stairs(collision){
  const samples=[],step=.02
  for(let i=0;i<=650;i++){
    const z=64+i*step,grade=lerp(10.79,5.5,i/650)
    const h=collision.ground(vec(4.2,grade,z),.24,.24)
    if(Number.isFinite(h))samples.push({z,h})
  }
  return z=>{
    const i=samples.findIndex(s=>s.z>=z)
    if(i<1)return lerp(10.79,5.5,(z-64)/13)
    const a=samples[i-1],b=samples[i]
    const measured=lerp(a.h,b.h,(z-a.z)/(b.z-a.z))
    return lerp(lerp(10.79,5.5,(z-64)/13),measured,.22)
  }
}

export function arenaLift(scene,collision,group,landing,car){
  const docks=group.children.filter(o=>o.userData.layoutAsset===landing)
    .sort((a,b)=>b.position.y-a.position.y)
  const platform=car.meshes.find(m=>/_lift_03_c$/i.test(m.name))
  if(docks.length!==2||!platform)throw Error('缺少升降台网格或停靠点')
  const [top,bottom]=docks.map(o=>new T.Box3().setFromObject(o,true).max.y)
  const {x:cx,z:cz}=docks[0].position
  // The landing pivots are offset, but the upper pivot matches the shaft axis.
  // The lift FBX includes a stationary base and an overlapping landing as well.
  for(const mesh of car.meshes)mesh.visible=mesh===platform
  const carTree=bakeCollision(platform)
  const stage=new T.Group()
  stage.name='M305Lift'
  stage.position.set(cx,top,cz)
  car.root.position.y=-8.318
  stage.add(car.root)
  scene.add(stage)
  const ray=new T.Ray(vec(),vec(0,-1,0))
  function deckHeight(x,z){
    ray.origin.set(x-cx,9,z-cz)
    const hit=carTree.raycastFirst(ray,T.DoubleSide,0,1)
    return stage.position.y+(hit?hit.point.y-8.318:0)
  }
  const light=new T.MeshBasicMaterial({color:new T.Color(.25,2.1,1.72)})
  // Exits meet at right angles. Keep the boarding zone narrow enough that
  // a straight step off either landing also clears the rounded deck corners.
  const boardingRadius=1.32
  const stripe=new T.Mesh(new T.RingGeometry(boardingRadius,boardingRadius+.048,80),light)
  stripe.rotation.x=-Math.PI/2
  stripe.position.y=.097
  stage.add(stripe)
  const bulb=new T.PointLight(0x80e7ff,16,7)
  bulb.position.y=2.7
  stage.add(bulb)
  const bronze=metal(0xb48a58),blue=metal(0x223347)
  function consoleAt(x,y,z,angle){
    const panel=new T.Group()
    panel.position.set(x,y,z)
    panel.rotation.y=angle
    box(panel,blue,0,.62,0,.27,1.24,.26)
    box(panel,bronze,0,1.22,0,.41,.48,.25)
    box(panel,blue,0,1.22,.13,.37,.44,.04)
    for(const sign of [-1,1]){
      box(panel,light,.06*sign,1.22,.16,.16,.037,.025).rotation.z=sign*.68
    }
    box(panel,light,0,.33,0,.275,.041,.27)
    scene.add(panel)
  }
  consoleAt(cx-2.21,top,cz-5.6,Math.PI)
  consoleAt(cx-5.68,bottom,cz+2.22,-Math.PI/2)
  ringRamp(scene,collision)
  const stairHeight=stairs(collision)
  const stops=[bottom,top]
  let at=1,trip=null,arrived=false
  const floor=p=>Number(p.y>(top+bottom)*.5)
  const radius=p=>Math.hypot(p.x-cx,p.z-cz)
  collision.support=p=>{
    const {x,y,z}=p
    if(y>4&&x>1.6&&x<6.8&&z>=64&&z<=77)return stairHeight(z)
    if(y< -22&&Math.abs(x-4.28)<1.78&&z>=146&&z<=150.7)
      return lerp(-24.75,-23.875,Math.min(1,(z-146)/4.02))
    // Bridge expansion joints occasionally expose the shaft floor 25 cm
    // below the deck. Keep the centre lanes continuous, retain side barriers.
    if(y< -23&&x>=.9&&x<8.3&&z>=86.65&&z<=140.45)return -24.83
    if(Math.abs(x-cx)>7||Math.abs(z-cz)>7)return
    const level=floor(p)
    const platformHere=!trip&&level===at
    const r=radius(p)
    if(platformHere&&r<2.87)return deckHeight(x,z)
    // Fixed lips remain walkable at either end. Block the empty shaft even
    // though the lower PB ground proxy extends underneath the moving car.
    if(level&&Math.abs(x-cx)<2.49&&z>=cz-6.01&&z<=cz-2.05)return top
    if(!level&&Math.abs(z-cz)<2.42&&x>=cx-6.51&&x<=cx-2.45)return bottom
    if(Math.abs(x-cx)<3.1&&Math.abs(z-cz)<3.14)return -Infinity
  }
  return {
    get riding(){return !!trip?.rider},
    get moving(){return !!trip},
    reset(){
      at=1
      trip=null
      arrived=false
      stage.position.y=stops[at]
    },
    action(p){
      if(trip)return ''
      const level=floor(p)
      if(Math.abs(p.y-stops[level])>.32)return ''
      if(level===at&&radius(p)<boardingRadius)return at?'下行至擂台层':'上行至入口层'
      if(level!==at&&radius(p)<6.9)return '呼叫升降台'
      return ''
    },
    activate(player,camera){
      const p=player.model.position
      if(!this.action(p))return false
      const rider=at===floor(p)
      trip={rider,t:0,start:stops[at],end:stops[1-at],offset:p.y-stops[at],
        yaw:player.model.rotation.y,view:camera.yaw}
      if(rider){
        player.velocity.setScalar(0)
        player.speed=0
        player.enter('idle','idle',.14)
        camera.centering=false
      }
      return true
    },
    advance(dt,player,camera){
      if(!trip)return
      const u=clamp((trip.t+=dt)/5.6,0,1)
      const previousY=stage.position.y
      stage.position.y=lerp(trip.start,trip.end,smoothstep(u,0,1))
      if(trip.rider){
        camera.anchor.y+=stage.position.y-previousY
        const q=smoothstep(u,.16,.86)
        const exit=at?-Math.PI/2:Math.PI
        player.model.position.y=stage.position.y+trip.offset
        player.model.rotation.y=trip.yaw+wrap(exit-trip.yaw)*q
        camera.targetYaw=trip.view+wrap(exit-Math.PI-trip.view)*q
        camera.targetPitch=.23
      }
      if(u===1){at=1-at;arrived=trip.rider;trip=null}
    },
    guide(p){
      if(trip){
        const pct=Math.round(100*Math.abs(stage.position.y-trip.start)/(top-bottom))
        return {text:(trip.rider?(at?'正在下行':'正在上行'):'升降台到站中')+' · '+pct+'%'}
      }
      const action=this.action(p)
      if(action)return {text:arrived?'已到站 · 向前出梯 / '+action:action,key:'F'}
      const upper=floor(p)
      let target
      if(arrived&&(upper?p.z<63:p.z>151))arrived=false
      if(arrived&&!upper){
        target=p.x>5.5||p.z<87?[4.28,89,'通往擂台']:[4.28,153,'擂台坡道']
      }else if(arrived){
        target=p.z>81?[cx,79,'上层通道']:p.x>5.7?[4.2,79,'上行楼梯']:[4.2,56,'上层入口']
      }else if(upper){
        if(p.z<64)target=[4.2,64,'下行楼梯']
        else if(p.z<77)target=[4.2,79,'楼梯下方']
        else if(Math.abs(p.x-cx)>1.5)target=[cx,79,'升降台入口']
      }else{
        if(p.z>151)target=[4.28,148,'擂台坡道']
        else if(p.z>94)target=[4.28,89,'升降台方向']
      }
      if(!target)target=[cx,cz,'升降台中心']
      const dx=target[0]-p.x,dz=target[1]-p.z
      return {text:target[2]+' · '+Math.round(Math.hypot(dx,dz))+' m',key:'G',yaw:Math.atan2(dx,dz)}
    }
  }
}
