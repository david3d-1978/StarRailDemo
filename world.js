import {placeGates,landingFor} from './chapter.js'
import {isOutdoor} from './stage-effects.js'
import * as T from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {FBXLoader} from 'three/addons/loaders/FBXLoader.js'
import {OBJLoader} from 'three/addons/loaders/OBJLoader.js'
import {CollisionWorld,bakeCollision} from './collision.js'
import {gallery} from './gallery.js'
import {loadSrdWorld} from './srd-scene.js'

async function request(url){
  const res=await fetch(url,{signal:AbortSignal.timeout(45000)})
  if(!res.ok)throw Error('场景资源 '+res.status+' '+(await res.text()).slice(0,120))
  return res
}

async function loadGeometry(file,chunk,warn){
  const manager=new T.LoadingManager()
  manager.setURLModifier(url=>{
    if(/^(blob:|data:image\/)/.test(url))return url
    const path=url.replaceAll('\\','/').toLowerCase()
    const matches=chunk.textures.filter(t=>t.name.toLowerCase().split('/').pop()===path.split('/').pop())
    const texture=chunk.textures.find(t=>t.name.toLowerCase()===path)||(matches.length===1&&matches[0])
    if(texture)return texture.url
    warn('场景贴图缺失或重名 '+path.split('/').pop())
    return 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=='
  })
  const response=await request(file.url)
  let object
  if(file.ext==='.obj')object=new OBJLoader(manager).parse(await response.text())
  else if(file.ext==='.fbx')object=new FBXLoader(manager).parse(await response.arrayBuffer(),'')
  else object=(await new GLTFLoader(manager).parseAsync(await response.arrayBuffer(), '')).scene
  const group=new T.Group()
  group.add(object)
  group.position.fromArray(chunk.position)
  group.rotation.set(...chunk.rotation.map(T.MathUtils.degToRad),'YXZ')
  group.scale.setScalar(chunk.scale)
  group.traverse(o=>{
    if(o.isMesh)o.receiveShadow=true
    if(o.isLight)o.visible=false
  })
  return group
}

function dispose(group){
  const assets=new Set()
  group.traverse(o=>{
    if(o.geometry)assets.add(o.geometry)
    for(const m of [o.material].flat()){
      if(!m)continue
      assets.add(m)
      for(const v of Object.values(m))if(v?.isTexture)assets.add(v)
    }
  })
  for(const a of assets)a.dispose()
}

// Sample the actual outdoor ground surfaces from above. Their elevations
// can be tens of metres above the scene origin, with several stacked decks.
function outdoorEntry(group,collision,box){
  const bounds=box.getSize(new T.Vector3())
  const center=box.getCenter(new T.Vector3())
  const step=Math.max(4,Math.max(bounds.x,bounds.z)/23)
  const ray=new T.Ray()
  const landmarks=group.children.filter(o=>/lamp|sign|poster|cart|tent|box|bench/i.test(o.userData.layoutAsset))
  const candidates=[]
  for(let x=box.min.x+step*.5;x<box.max.x;x+=step){
    for(let z=box.min.z+step*.5;z<box.max.z;z+=step){
      const p=new T.Vector3(x,box.max.y+1,z)
      p.y=collision.ground(p,.1,bounds.y+2)
      if(!Number.isFinite(p.y))continue
      try{collision.place(p)}catch{continue}
      // Reject narrow ledges and places inside the camera barrier.
      const focus=p.clone().setY(p.y+1.25)
      const gaps=[]
      for(let i=0;i<8;i++){
        const a=i*Math.PI/4
        ray.set(focus,new T.Vector3(Math.sin(a),0,Math.cos(a)))
        gaps.push(collision.cast(ray,28))
      }
      if(Math.min(...gaps)<1.35)continue
      const features=landmarks.filter(o=>o.position.distanceToSquared(p)<28*28).length
      for(let i=0;i<8;i++){
        if(gaps[i]<9||gaps[(i+4)%8]<5)continue
        const yaw=i*45,a=yaw*Math.PI/180
        const dir=new T.Vector3(Math.sin(a),0,Math.cos(a))
        const walk=p.clone()
        let run=0
        for(let n=0;n<28;n++){
          walk.addScaledVector(dir,.46)
          const y=collision.ground(walk)
          if(!Number.isFinite(y))break
          walk.y=y
          if(!collision.resolve(walk)||walk.distanceTo(p)<run+.25)break
          run+=.46
        }
        const score=run*2+Math.min(20,features)*.33+gaps[i]*.24+
          Math.min(10,gaps[(i+1)%8],gaps[(i+7)%8])*.46-p.distanceTo(center)*.03
        if(run>=4)candidates.push({p,yaw,score})
      }
    }
  }
  return candidates.sort((a,b)=>b.score-a.score)[0]
}

// Rank walkable locations along the longest floor axis. Prefer a long
// sightline with clear space behind the avatar for the chase camera.
function findEntry(group,collision){
  const box=new T.Box3(),center=new T.Vector3()
  for(const p of group.children){
    const id=p.userData.layoutAsset
    if(/collider/i.test(id)&&!/camera|airwall|wall_collider/i.test(id))box.expandByObject(p)
  }
  if(box.isEmpty())return null
  const size=box.getSize(new T.Vector3())
  box.getCenter(center)
  if(Math.max(size.x,size.z)>90){
    const entry=outdoorEntry(group,collision,box)
    if(entry)return entry
  }
  let best=null
  const headings=size.x>size.z?[90,-90,0,180]:[0,180,90,-90]
  for(const yaw of headings){
    const angle=T.MathUtils.degToRad(yaw)
    const dir=new T.Vector3(Math.sin(angle),0,Math.cos(angle))
    const span=Math.abs(dir.x)*size.x+Math.abs(dir.z)*size.z
    const side=new T.Vector3(dir.z,0,-dir.x)
    for(const fraction of [.22,.12,0,.34,-.08]){
      for(const offset of [0,-1,1,-2.5,2.5,-4,4]){
        const p=center.clone().addScaledVector(dir,-span*fraction).addScaledVector(side,offset)
        if(p.x<box.min.x+.4||p.x>box.max.x-.4||p.z<box.min.z+.4||p.z>box.max.z-.4)continue
        // Prefer the floor near the authoring origin over the tops of walls.
        p.y=box.min.y>1?box.max.y+1:T.MathUtils.clamp(1,box.min.y+1,box.max.y+1)
        const y=collision.ground(p,.1,size.y+2)
        if(!Number.isFinite(y))continue
        p.y=y
        try{collision.place(p)}catch{continue}
        const focus=p.clone().addScaledVector(new T.Vector3(0,1,0),1.22)
        // Sample the chase camera's pitched ray and lower edge of view.
        const rear=dir.clone().negate()
        rear.y=.095
        const back=collision.cast(new T.Ray(focus,rear.normalize()),3.9)
        const below=collision.cast(new T.Ray(focus.clone().setY(p.y+.68),dir.clone().negate()),3.9)
        const forward=collision.cast(new T.Ray(focus,dir),14)
        if(back<.7||forward<1.2)continue
        const walk=p.clone(),start=p.clone()
        let clear=0
        for(let i=0;i<14;i++){
          walk.addScaledVector(dir,.45)
          const level=collision.ground(walk)
          if(!Number.isFinite(level))break
          walk.y=level
          if(!collision.resolve(walk)||Math.abs(walk.clone().sub(start).dot(side))>.15)break
          clear+=.45
        }
        const framingPenalty=Math.max(0,3.2-back)*6
        const score=forward*.4+back*2.4+below*1.3+clear*1.8-Math.abs(offset)*.25-Math.abs(y)*.35-framingPenalty
        if(!best||score>best.score)best={p,yaw,score}
      }
    }
  }
  return best
}

export async function loadWorld(scene,warn,report,renderer){
  const q=new URLSearchParams(location.search).get('scene')
  const config=await (await request('/api/scene'+(q?'?scene='+encodeURIComponent(q):''))).json()
  if(!config)return null
  for(const message of config.lighting?.warnings||[])warn(message)
  if(config.format==='srd/1'&&config.type==='scene'){
    config.large=!!(config.requiresLayout&&config.layout?.instances.length>1200)
    // Town stairs have risers above the normal 22 cm step.
    const collision=new CollisionWorld(['undercity','square','m202'].includes(config.sceneId) ? .30 : undefined)
    if(config.sceneId==='m305'&&config.chapter?.defaults)config.name='旧武器试验场'
    const srd=await loadSrdWorld(config,scene,warn,report,collision,renderer)
    const params=new URLSearchParams(location.search)
    const landing=landingFor(config.chapter,params,collision)
    if(landing?.position){
      srd.spawn.copy(landing.position)
      config.yaw=landing.yaw
    }else if(landing)warn('原始锚点下方无可走地面，已改用安全出生点')
    let entryPitch
    if(config.requiresLayout){
      if(config.areas?.length>1){
        const picker=document.getElementById('area')
        for(const area of config.areas)picker.add(new Option(area.name,area.id))
        picker.value=config.selectedArea
        document.getElementById('areaPicker').hidden=false
        picker.onchange=()=>{
          const url=new URL(location.href)
          url.searchParams.set('scene',picker.value)
          for(const k of ['entry','from','goal','via'])url.searchParams.delete(k)
          location.href=url.href
        }
      }
      if(config.autoSpawn&&!landing?.position){
        const entry=findEntry(srd.layoutInfo.group,collision)
        if(entry){srd.spawn.copy(entry.p);config.yaw=entry.yaw}
      }
      entryPitch=.095
      if(config.layout.stats.skipped)warn('跳过 '+config.layout.stats.skipped+' 个布局实例')
      const label=document.getElementById('areaLight')
      label.hidden=false
      label.textContent=(config.layout.layoutSource==='blocks'?'原始布局':'模块预览')+
        (config.lighting?.profiles?.length?' · V2 环境':' · 默认照明')
      label.title=config.lighting?.profiles?.[0]?.file||''
    }
    if(config.sceneId==='m305'){
      const url=new URL(location.href)
      const entry=document.getElementById('arenaEntry')
      const requested=url.searchParams.get('entry')
      entry.value=landing?.position?'original':['stairs','ring','lift'].includes(requested)?requested:'upper'
      entry.onchange=()=>{
        url.searchParams.delete('from')
        url.searchParams.delete('via')
        url.searchParams.set('entry',entry.value)
        location.href=url.href
      }
      // The authored stair spawn sits inside the camera blocker on this map.
      // Both alternative test entries use the same ground snapping as normal.
      if(entry.value==='upper'){
        srd.spawn.set(4.2,12,49)
        config.yaw=0
        entryPitch=.19
      }
      if(entry.value==='lift')srd.spawn.set(14.78,6,79)
      if(entry.value==='ring'){
        srd.spawn.set(4.28,-22,152)
        entryPitch=-.035
      }
    }
    // Optional inspection entrance derived from the actual projection plane.
    if(params.get('entry')==='projection'){
      const panel=srd.layoutInfo?.group.getObjectsByProperty('isMesh',true)
        .find(o=>[o.material].flat().some(m=>m.userData.projection))
      if(panel){
        const box=new T.Box3().setFromObject(panel)
        const size=box.getSize(new T.Vector3())
        const facing=panel.getWorldDirection(new T.Vector3()).setY(0).normalize()
        const width=Math.hypot(size.x,size.z)
        const pos=box.getCenter(new T.Vector3()).addScaledVector(facing,-width*.65)
        // Leave the centre of the slide clear of the third-person avatar.
        pos.addScaledVector(new T.Vector3(facing.z,0,-facing.x),width*.18)
        try{
          collision.place(pos)
          srd.spawn.copy(pos)
          config.yaw=T.MathUtils.radToDeg(Math.atan2(facing.x,facing.z))
          entryPitch=-.19
        }catch{warn('投影前方无可行走地面，保留场景起点')}
      }
    }
    window.__collision=collision
    // spawn auto-correction: layout-driven scenes may have the authored spawn over void
    // or non-walkable collision. Spiral-scan outward for the nearest x/z where solid
    // ground exists within a sane drop, then relocate the spawn there.
    try{collision.place(srd.spawn)}
    catch(e){
      const probe=srd.spawn.clone()
      let fixed=false
      for(let r=2;r<=40&&!fixed;r+=2){
        for(let a=0;a<16&&!fixed;a++){
          const t=a/16*Math.PI*2
          probe.x=srd.spawn.x+Math.cos(t)*r
          probe.z=srd.spawn.z+Math.sin(t)*r
          probe.y=srd.spawn.y+30
          const g=collision.ground(probe,32,60)
          if(Number.isFinite(g)){
            srd.spawn.set(probe.x,g+1,probe.z)
            console.log('spawn relocated to',srd.spawn.x.toFixed(1),srd.spawn.y.toFixed(1),srd.spawn.z.toFixed(1))
            fixed=true
          }
        }
      }
      if(!fixed){console.warn("place fail at",srd.spawn.x,srd.spawn.y,srd.spawn.z,e.message);throw e}
      collision.place(srd.spawn)
    }
    const yaw=T.MathUtils.degToRad(config.yaw??0)
    const travel=placeGates(config.chapter,srd.spawn,yaw,collision,params.get('from'),landing)
    if(travel?.missing?.length)warn(travel.missing.length+' 个入口未找到可走地面，可从地图换区')
    window.__travel=travel
    return {
      travel,spawn:srd.spawn??new T.Vector3().fromArray(config.spawn),
      yaw:travel?.yaw??yaw,
      collision,
      update:srd.update,
      prepareView:srd.layoutInfo?.prepareView,
      // Profiles are independent of whether this manifest requires a layout.
      stage:!!config.lighting?.profiles?.length,
      large:config.large,
      outdoor:config.lighting?.profiles?.some(isOutdoor),
      lift:srd.layoutInfo?.lift,
      entryPitch,
      profiles:config.lighting?.profiles,
    }
  }
  const collision=new CollisionWorld()
  const room=config.surfaces?gallery(config,scene,renderer,request):null
  const spawn=new T.Vector3().fromArray(config.spawn)
  const loaded=new Map(),pending=new Map(),retry=new Map()
  const distance=(c,p)=>Math.hypot(c.center[0]-p.x,c.center[1]-p.z)-c.radius
  function refresh(){
    report(config.name,loaded.size,config.chunks.length,pending.size)
  }
  async function mount(c){
    if(room){
      const data=await room(c)
      collision.trees.add(data.tree)
      collision.walls.add(data.walls)
      collision.camera.add(data.camera)
      scene.add(data.group)
      loaded.set(c,data)
      return
    }
    const group=await loadGeometry(c.model,c,warn)
    let proxy,tree
    try{
      if(c.collider){
        proxy=c.collider===true?group:await loadGeometry(c.collider,c,warn)
        tree=bakeCollision(proxy)
      }
    }catch(e){
      dispose(group)
      throw e
    }finally{
      if(proxy&&proxy!==group)dispose(proxy)
    }
    // Commit the picture and its collision surface together.
    if(tree)collision.trees.add(tree)
    scene.add(group)
    loaded.set(c,{group,tree})
  }
  function unload(c){
    const {group,tree,walls,camera}=loaded.get(c)
    scene.remove(group)
    if(tree){
      collision.trees.delete(tree)
      tree.geometry.dispose()
    }
    if(room){
      collision.walls.delete(walls)
      collision.camera.delete(camera)
      walls.geometry.dispose()
      camera.geometry.dispose()
      // The material palette is shared by all rooms.
      group.traverse(o=>o.geometry?.dispose())
    }else dispose(group)
    loaded.delete(c)
    refresh()
  }
  function ensure(c){
    if(loaded.has(c))return
    if(pending.has(c))return pending.get(c)
    const task=mount(c).finally(()=>{pending.delete(c);refresh()})
    pending.set(c,task)
    refresh()
    return task
  }
  const nearby=p=>config.chunks.filter(c=>distance(c,p)<=config.range)
    .sort((a,b)=>distance(a,p)-distance(b,p))
  const initial=nearby(spawn)
  if(!initial.length)throw Error('出生点附近没有场景分块，请检查 center 和 range')
  for(const c of initial)await ensure(c)
  collision.place(spawn)
  const spawnRay=new T.Ray(spawn.clone().add(new T.Vector3(0,.1,0)),new T.Vector3(0,-1,0))
  const pinned=new Set(initial.filter(c=>loaded.get(c).tree?.raycastFirst(spawnRay,T.DoubleSide,0,.12)))
  const retain=config.range+Math.min(6,config.range*.5)
  let next=0
  function update(position,time){
    if(time<next)return
    next=time+125
    for(const c of loaded.keys()){
      // Keep the spawn chunk resident so reset is synchronous.
      if(!pinned.has(c)&&distance(c,position)>retain)unload(c)
    }
    for(const c of nearby(position)){
      if(pending.size>=2)break
      if(loaded.has(c)||pending.has(c)||retry.get(c)>time)continue
      ensure(c).catch(e=>{
        retry.set(c,performance.now()+5000)
        warn('分块 '+(c.key||c.model.name)+' '+e.message)
      })
    }
  }
  return {spawn,yaw:T.MathUtils.degToRad(config.yaw),collision,update,museum:!!room,icon:config.icon,profiles:config.lighting?.profiles}
}
