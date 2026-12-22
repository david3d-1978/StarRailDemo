import * as T from 'three'

const {clamp,smoothstep,lerp,damp}=T.MathUtils
export const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a))
const forward=yaw=>new T.Vector3(Math.sin(yaw),0,Math.cos(yaw))
const pi=Math.PI
export const bounds={x:6.25,z:14.25}

export async function movementClips(choose){
  const clips={}
  async function load(name){clips[name]=await choose(name)}
  await Promise.all(['idle','walk','run','startL'].map(load))
  // The small movement set is warmed in order. Other previews stay on demand.
  async function warm(){
    for(const key of ['walkStopL','walkStopR','runStopL','runStopR','startR',
      'turn90L','turn90R','turn180L','turn180R','reverseL','reverseR'])await load(key)
  }
  return {clips,warm}
}

// Normalise interrupted blends too, so rapid input never exposes the bind pose.
class Blend {
  constructor(model){
    this.mixer=new T.AnimationMixer(model)
    this.actions=new Map()
  }
  clear(){
    this.mixer.stopAllAction()
    this.actions.clear()
    this.current=null
  }
  play(clip,duration,loop,offset=0){
    this.elapsed=0
    this.duration=duration
    for(const [action] of this.actions)this.actions.set(action,action.getEffectiveWeight())
    if(!clip){this.clear();return}
    const action=this.mixer.clipAction(clip)
    if(!this.actions.has(action))this.actions.set(action,this.actions.size?0:1)
    action.reset().setLoop(loop?T.LoopRepeat:T.LoopOnce,loop?Infinity:1)
    action.clampWhenFinished=!loop
    action.time=offset
    this.current=action.play()
  }
  update(dt,rate){
    if(!this.current)return
    this.elapsed+=dt
    const u=this.duration?smoothstep(this.elapsed,0,this.duration):1
    for(const [action,initial] of this.actions){
      const weight=lerp(initial,action===this.current?1:0,u)
      if(weight<1e-6&&action!==this.current){
        action.stop()
        this.actions.delete(action)
      }else action.setEffectiveWeight(weight)
    }
    this.current.setEffectiveTimeScale(rate)
    this.mixer.update(dt)
  }
}

export class Locomotion{
  constructor(model,clips,world=null){
    this.world=world
    this.model=model
    this.clips=clips
    this.blend=new Blend(model)
    this.velocity=new T.Vector3()
    this.reset()
  }
  reset(){
    this.model.position.setScalar(0)
    if(this.world)this.model.position.copy(this.world.spawn)
    this.model.rotation.y=this.world?.yaw??pi
    this.velocity.setScalar(0)
    this.speed=0
    this.lastSide='R'
    this.blend.clear()
    this.enter('idle','idle',0)
    this.blend.update(0,1)
  }
  enter(state,key,fade=.15,phase=0){
    this.state=state
    this.clip=typeof key==='string'?this.clips[key]:key
    this.clock=(this.clip?.duration||1)*phase
    this.age=0
    this.blend.play(this.clip,fade,!['stop','start','pivot','reverse'].includes(state),this.clock)
  }
  get phase(){return this.clock/(this.clip?.duration||1)%1}
  turn(angle,stationary){
    const from=this.model.rotation.y
    const side=angle>0?'L':'R'
    const exitingRun=this.state==='run'||(this.state==='stop'&&this.age<.14&&this.wasRunning)
    const reverse=exitingRun&&Math.abs(angle)>2.52&&this.clips['reverse'+side]
    const key=reverse?'reverse'+side:'turn'+(Math.abs(angle)>2.34?'180':'90')+side
    if(!this.clips[key])return false
    this.turnStart=from
    this.turnDelta=angle
    this.stationary=stationary
    this.enter(reverse?'reverse':'pivot',key,.095)
    this.turnDuration=reverse ? this.clip.duration : stationary ? .78 : .32
    return true
  }
  move(run){
    const wasMoving=this.state==='walk'||this.state==='run'
    const key=run?'run':'walk'
    if(this.state===key)return
    const phase=wasMoving?this.phase:0
    const side=this.lastSide==='L'?'R':'L'
    if(run&&!wasMoving&&this.state!=='start'&&this.state!=='reverse'&&this.speed<.7&&this.clips.startL){
      this.lastSide=this.clips['start'+side]?side:'L'
      this.enter('start','start'+this.lastSide,.13)
    }else{
      const startPhase=this.state==='start'&&this.lastSide==='R' ? .5 : phase
      this.enter(key,this.clips[key]||this.clips.idle,wasMoving ? .18 : .14,startPhase)
    }
  }
  brake(){
    const run=this.state==='run'||this.state==='start'
    this.wasRunning=run
    const side=this.phase>.22&&this.phase<.72?'L':'R'
    const key=(run?'runStop':'walkStop')+side
    this.lastSide=side
    this.stopScale=clamp(this.speed/(run?5:1),0,1)
    if(this.clips[key]&&this.stopScale>.13)this.enter('stop',key,.15)
    else this.enter('idle','idle')
  }
  update(dt,{direction,run,turn,preview}){
    const pos=this.model.position
    const yaw=this.model.rotation.y
    const before=pos.clone()
    const dir=direction.clone()
    if(this.world&&dir.lengthSq()){
      const probe=pos.clone()
      this.world.collision.move(probe,dir.clone().multiplyScalar(.035))
      if(probe.distanceToSquared(pos)<1e-8)dir.setScalar(0)
    }else if(!this.world){
      for(const axis of ['x','z']){
        if(Math.abs(pos[axis])>=bounds[axis]-.001&&pos[axis]*dir[axis]>0)dir[axis]=0
      }
    }
    const moving=dir.lengthSq()>.00001
    const target=moving?Math.atan2(dir.x,dir.z):yaw
    const diff=wrap(target-yaw)
    const running=run&&!!this.clips.run
    const turning=this.state==='pivot'||this.state==='reverse'
    if(preview){
      if(this.state!=='preview'||this.clip!==preview)this.enter('preview',preview)
    }else if(!moving&&turn){
      this.turn(turn*pi/2,true)
    }else if(turning&&(
      (this.stationary&&!moving)||(moving&&!this.stationary&&Math.abs(wrap(target-this.turnStart-this.turnDelta))<.6)
    )&&this.age<this.turnDuration-dt*.5){
      // Continue a turn only while the requested heading is unchanged.
    }else if(moving){
      const bigTurn=Math.abs(diff)>(this.state==='run'?2.52:2.28)
      const fromRest=(this.state==='idle'||this.state==='stop')&&Math.abs(diff)>1.2
      if(!turning&&(bigTurn||fromRest)&&this.turn(diff,false)){
        // The turn supplies this frame's yaw.
      }else if(this.state!=='start'||!running||this.clock>=this.clip.duration-.035){
        this.move(running)
      }
    }else if(['walk','run','start'].includes(this.state)){
      this.brake()
    }else if(this.state!=='idle'&&(this.state!=='stop'||this.clock>=this.clip.duration-.23)){
      this.enter('idle','idle',.24)
    }

    let rate=1,distance=0,heading=yaw
    const d=this.clip?.duration||1
    if(this.state==='walk'||this.state==='run'||this.state==='start'){
      heading=yaw+clamp(diff,-dt*12,dt*12)
      this.model.rotation.y=heading
      if(this.state!=='start'){
        const pace=this.clip?.speed||(this.state==='run'?4.8:2)
        this.speed=damp(this.speed,pace,14,dt)
        rate=clamp(this.speed/pace,.24,1.18)
        distance=this.clip?.distance ? this.clip.distance(this.clock+dt*rate)-this.clip.distance(this.clock) : this.speed*dt
      }else{
        // Run wind-up used to hold the character still for the full clip
        // (0.65s) because these clips carry no root-motion distance. Move
        // immediately and play the wind-up faster so starts feel responsive.
        const pace=this.clips.run?.speed||4.8
        this.speed=damp(this.speed,pace,20,dt)
        distance=this.speed*dt
        rate=1.9
      }
    }else if(this.state==='stop'){
      distance=this.stopScale*(this.clip.distance?.(this.clock+dt)-this.clip.distance?.(this.clock)||0)
      this.speed=Math.abs(distance)/Math.max(.001,dt)
    }else if(this.state==='pivot'||this.state==='reverse'){
      const reversing=this.state==='reverse'
      rate=d/this.turnDuration
      const t=Math.min(this.clock+dt*rate,d)
      const u=reversing&&this.clip.pivot?this.clip.pivot(t):smoothstep(t/d,.04,.79)
      this.model.rotation.y=this.turnStart+this.turnDelta*u
      if(reversing){
        heading=this.turnStart
        distance=this.clip.distance(t)-this.clip.distance(this.clock)
      }else if(!this.stationary){
        heading=this.model.rotation.y
        distance=.42*dt*u
      }
      this.speed=Math.abs(distance)/Math.max(dt,.001)
    }else this.speed=0
    if(this.world){
      if(distance)this.world.collision.move(pos,forward(heading).multiplyScalar(distance))
    }else{
      pos.addScaledVector(forward(heading),distance)
      pos.x=clamp(pos.x,-bounds.x,bounds.x)
      pos.z=clamp(pos.z,-bounds.z,bounds.z)
    }
    if(dt>0)this.velocity.copy(pos).sub(before).divideScalar(dt)
    this.age+=dt
    this.clock+=dt*rate
    this.blend.update(dt,rate)
  }
}
