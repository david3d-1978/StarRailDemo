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

export async function loadWorld(scene,warn,report,renderer){
  const q=new URLSearchParams(location.search).get('scene')
  const config=await (await request('/api/scene'+(q?'?scene='+encodeURIComponent(q):''))).json()
  if(!config)return null
  for(const message of config.lighting?.warnings||[])warn(message)
  if(config.format==='srd/1'&&config.type==='scene'){
    const collision=new CollisionWorld()
    const srd=await loadSrdWorld(config,scene,warn,report,collision,renderer)
    let entryPitch
    if(config.sceneId==='m305'){
      const url=new URL(location.href)
      const entry=document.getElementById('arenaEntry')
      const requested=url.searchParams.get('entry')
      entry.value=['stairs','ring','lift'].includes(requested)?requested:'upper'
      entry.onchange=()=>{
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
    return {
      spawn:srd.spawn??new T.Vector3().fromArray(config.spawn),
      yaw:T.MathUtils.degToRad(config.yaw??0),
      collision,
      update:srd.update,
      // museum-only dressing (atmosphere/SSR/reflector) gates on actual museum content
      museum:srd.museum,
      arena:config.sceneId==='m305',
      lift:srd.layoutInfo?.lift,
      entryPitch,
      icon:config.icon,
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
