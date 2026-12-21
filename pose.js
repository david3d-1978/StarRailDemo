import * as T from 'three'

const vec=(...v)=>new T.Vector3(...v)
const quat=()=>new T.Quaternion()
const euler=(x,y,z)=>quat().setFromEuler(new T.Euler(x,y,z))
const {smoothstep,clamp,lerp}=T.MathUtils
const tau=2*Math.PI
// The four corrective weights in the local export. Checked against the joint
// angles in its fully keyed clips. They constrain flexion, not full bone poses.
const correctives=[
  ['839438197','Elbow_front_120_L'],['3355963926','Elbow_front_120_R'],
  ['2718742116','Knee_back_120_L'],['1476627207','Knee_back_120_R']
]
function channelsFor(raw,clip,body){
  const channels=new Map()
  for(const [key,{times,values}] of Object.entries(raw.scalar)){
    if(times.length)channels.set(key,new T.NumberKeyframeTrack(key,times,values).createInterpolant())
  }
  for(const [id,name] of correctives){
    const weights=raw.scalar['blendShape.'+id]
    const index=body?.morphTargetDictionary?.[name]
    if(weights&&index!==undefined)clip.tracks.push(new T.NumberKeyframeTrack(
      body.uuid+'.morphTargetInfluences['+index+']',weights.times,weights.values.map(v=>clamp(v*.01,0,1))))
  }
  const read=(key,t)=>channels.get(key)?.evaluate(t)[0]??0
  const z0=read('MotionT.z',0)
  const distance=t=>read('MotionT.z',t)-z0
  const yaw=t=>2*Math.acos(clamp(Math.abs(read('MotionQ.w',t)),0,1))
  const travel=distance(clip.duration)
  if(Math.abs(travel)>.001){
    clip.distance=t=>{
      const cycles=Math.floor(t/clip.duration)
      return cycles*travel+distance(t-cycles*clip.duration)
    }
    clip.speed=Math.abs(travel)/clip.duration
  }
  const reversing=/_Run_Turn/.test(clip.name)
  if(reversing&&channels.has('MotionQ.w'))clip.pivot=t=>yaw(t)/Math.PI
  return read
}

// Piecewise cubic ankle path for the recovery part of a running stride.
function recovery(p){
  // Match the derivative of the planted section at both heel strike and lift.
  if(p>=.45&&p<.65)return 3.41*(.55-p)
  const x=p<.45?p+1:p
  if(x<.74)return -.341-.15345*(1-((.74-x)/.09)**2)
  if(x<1.39)return lerp(-.49445,.4433,smoothstep(x,.875,1.39))
  return .4433-.1023*((x-1.39)/.06)**2
}

export function poseCompletion(model){
  const get=name=>model.getObjectByName(name)
  const pelvis=get('Root_M'),spine=get('Spine1_M'),body=get('Body')
  if(!pelvis||!spine)return
  // Snapshot local offsets before the first animation. Lazy previews must not
  // inherit the pose or facing of the previously active clip.
  const rest=new Map(),offset=new Map()
  model.updateMatrixWorld(true)
  model.traverse(o=>{
    rest.set(o,o.getWorldQuaternion(quat()))
    offset.set(o,o.position.clone())
  })
  const limbs=['L','R'].map(side=>{
    const [thigh,knee,foot,arm,elbow,wrist]=['Hip','Knee','Ankle','Shoulder','Elbow','Wrist'].map(n=>get(n+'_'+side))
    return {s:side==='L'?1:-1,thigh,knee,foot,arm,elbow,wrist}
  })
  if(limbs.some(l=>Object.values(l).some(v=>!v)))return

  return function complete(raw,clip){
    if(!raw.scalar)return
    const at=channelsFor(raw,clip,body)
    const existing=new Set(clip.tracks.map(t=>t.name))
    if(existing.has(pelvis.uuid+'.quaternion')||!raw.scalar['RootQ.w']||!raw.scalar['RootT.y'])return
    const name=clip.name
    const walk=/_Walk$/.test(name),run=/_(Fast)?Run$/.test(name)
    const start=/_Run_BS_/.test(name),stop=/(Walk|Run)Stop_/.test(name)
    const pivot=/_Turn_\d+_/.test(name),reverse=/_Run_Turn/.test(name)
    const side=name.endsWith('_L')?1:-1
    const times=[],positions=[],rotations=new Map()
    const steps=Math.max(2,Math.round(clip.duration*60))
    const world=new Map()
    function rotate(node,orientation){
      world.set(node,orientation)
      const parent=world.get(node.parent)||rest.get(node.parent)
      if(!rotations.has(node))rotations.set(node,[])
      rotations.get(node).push(...parent.clone().invert().multiply(orientation).normalize().toArray())
    }
    function aim(bone,child,direction){
      const initial=offset.get(child).clone().applyQuaternion(rest.get(bone)).normalize()
      rotate(bone,quat().setFromUnitVectors(initial,direction.normalize()).multiply(rest.get(bone)))
    }
    for(let i=0;i<=steps;i++){
      const phase=i/steps,t=phase*clip.duration
      times.push(t)
      const read=key=>at(key,t)
      const center=vec(-read('RootT.x')+read('MotionT.x'),read('RootT.y'),
        read('RootT.z')-read('MotionT.z')+offset.get(pelvis).z)
      const q=quat().set(read('RootQ.x'),-read('RootQ.y'),-read('RootQ.z'),read('RootQ.w')).normalize()
      if(reverse&&clip.pivot){
        const turn=euler(0,(name.includes('Left')?-1:1)*Math.PI*clip.pivot(t),0)
        q.premultiply(turn)
        center.applyQuaternion(turn)
      }
      rotate(pelvis,q)
      const intensity=run?1:start?smoothstep(phase,0,.68):reverse?1:0
      const twist=(walk||run ? .105*Math.cos(tau*phase) : pivot ? side*.27*Math.sin(tau*phase) : -.035)
      const lean=.21*intensity+.012*Math.sin(tau*phase)+(stop ? .09*Math.sin(tau*phase) : 0)
      const chest=euler(lean,twist,reverse ? .15*Math.sin(Math.PI*phase) : 0)
      rotate(spine,chest.clone().multiply(rest.get(spine)))
      const legs=[]
      let lowerPelvis=0
      for(const {s,thigh,knee,foot,arm,elbow,wrist} of limbs){
        const p=(phase+(s<0 ? .5 : 0))%1
        const same=s===side
        const hip=offset.get(thigh).clone().applyQuaternion(q).add(center)
        const a=offset.get(knee).length(),b=offset.get(foot).length()
        const kneeWeight=read('blendShape.'+correctives[s>0?2:3][0])
        const elbowWeight=read('blendShape.'+correctives[s>0?0:1][0])
        const flex=2.27*Math.cbrt(clamp(kneeWeight*.01,0,1))
        const elbowFlex=2.14*Math.cbrt(clamp(elbowWeight*.01,0,1))
        let z=s*.023,lift=0,ankle=0,armSwing=0,footYaw=0
        if(walk){
          // Fix the planted ankle relative to the exported displacement, not a timer.
          const travel=clip.distance?.(t)??phase*1.28
          const contactPhase=s>0 ? .75 : .25
          const contact=clip.distance?.(contactPhase*clip.duration)??contactPhase*1.28
          const stride=clip.distance?.(clip.duration)??1.28
          const previous=phase<(s>0 ? 1 : .5) ? 1 : 0
          z=contact-travel+stride*(smoothstep(p,.025,.48)-previous)
          lift=smoothstep(p,0,.14)*(1-smoothstep(p,.29,.485))
          ankle=.55*lift*(1-smoothstep(p,.2,.41))+.18*smoothstep(p,.88,1)
          if(p<.12)ankle+=.18*(1-smoothstep(p,0,.12))
          armSwing=-z*1.02
        }else if(run){
          z=recovery(p)
          lift=1-smoothstep(p,.36,.48)+smoothstep(p,.615,.76)
          ankle=lift*(.84+.2*Math.cos(tau*p))
          armSwing=.69*Math.cos(tau*(p+.13))
        }else if(start){
          z=(same?1:-1)*.27*Math.sin(tau*(phase-.05))*smoothstep(phase,.04,.31)
          z=lerp(z,recovery(same?0:.5),smoothstep(phase,.79,1))
          lift=smoothstep(kneeWeight,1,18)
          ankle=lift*.55
          armSwing=-1.24*z
        }else if(stop){
          z=(same?1:-1)*.285*(1-smoothstep(phase,.01,.54))
          lift=smoothstep(kneeWeight,1,13)
          ankle=lift*.4
          armSwing=-z
        }else if(pivot||reverse){
          lift=smoothstep(kneeWeight,.15,3)
          if(pivot){
            const amount=name.includes('180')?Math.PI:Math.PI/2
            const step=same?smoothstep(phase,.12,.36):smoothstep(phase,.34,.65)
            footYaw=side*amount*(step-smoothstep(phase,.04,.79))
            z-=s*.068*Math.sin(footYaw)
          }else z+=s*.18*Math.cos(Math.PI*phase)
          armSwing=-s*.17*Math.sin(tau*phase)
        }
        const target=vec(.068*s,.116,-.031+z)
        // Use the corrective curve to infer the reach of the bent leg. The
        // floor contact phase takes precedence over the estimated angle.
        const reachSq=a*a+b*b+2*a*b*Math.cos(flex)
        const vertical=Math.sqrt(Math.max(.035,reachSq-(target.z-hip.z)**2-(target.x-hip.x)**2))
        const minLift=.028*lift+.065*Math.sin(ankle)
        target.y+=Math.max(minLift,clamp(hip.y-vertical-.116,0,walk ? .089 : .46)*lift)
        // Lower the shared pelvis a little if a planted leg would overextend.
        const span=(a+b-.003)**2-(hip.x-target.x)**2-(hip.z-target.z)**2
        if(walk||run)lowerPelvis=Math.max(lowerPelvis,
          clamp(hip.y-target.y-Math.sqrt(Math.max(0,span)),0,.032)*(1-lift))
        legs.push({target,hip,a,b,thigh,knee,foot,ankle,s,footYaw})
        const upper=armSwing-.16-.27*intensity+.024*Math.sin(tau*p)
        const lower=upper+clamp(elbowFlex,.16,1.82)
        aim(arm,elbow,vec(s*.31,-Math.cos(upper),Math.sin(upper)))
        aim(elbow,wrist,vec(s*.18,-Math.cos(lower),Math.sin(lower)))
      }
      center.y-=lowerPelvis
      positions.push(...center.toArray())
      for(const {target,hip,a,b,thigh,knee,foot,ankle,s,footYaw} of legs){
        hip.y-=lowerPelvis
        const line=target.sub(hip)
        const d=clamp(line.length(),Math.abs(a-b)+1e-5,a+b-1e-5)
        const along=(a*a-b*b+d*d)/(2*d)
        const forward=vec(0,0,1).projectOnPlane(line).normalize()
        line.normalize()
        const bend=line.clone().multiplyScalar(along).addScaledVector(forward,Math.sqrt(Math.max(0,a*a-along*along)))
        aim(thigh,knee,bend.clone())
        aim(knee,foot,line.clone().multiplyScalar(d).sub(bend))
        rotate(foot,euler(ankle,s*.065+footYaw,0).multiply(rest.get(foot)))
      }
    }
    const pos=pelvis.uuid+'.position'
    if(!existing.has(pos))clip.tracks.push(new T.VectorKeyframeTrack(pos,times,positions))
    for(const [node,values] of rotations){
      const key=node.uuid+'.quaternion'
      if(!existing.has(key))clip.tracks.push(new T.QuaternionKeyframeTrack(key,times,values))
    }
    clip.supplemented=true
  }
}
