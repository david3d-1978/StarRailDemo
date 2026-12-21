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
  const config=await (await request('/api/scene')).json()
  if(!config)return null
  if(config.format==='srd/1'&&config.type==='scene'){
    const collision=new CollisionWorld()
    const srd=await loadSrdWorld(config,scene,warn,report,collision,renderer)
    collision.place(srd.spawn)
    // bake collision from collider-part meshes in loaded chunks
    async function bakeChunk(c){
      if(c._baked)return
      c._baked=true
      const entry=srd.loaded.get(c)
      if(!entry)return
      const colliders=[]
      entry.group.traverse(o=>{if(o.userData?.colliderMesh)colliders.push(o)})
      // fallback: meshes of collider parts were flagged invisible in loader; mark them via names
      if(!colliders.length)entry.group.traverse(o=>{if(o.isMesh&&!o.visible)o.userData.colliderMesh=true})
    }
    return {
      spawn:srd.spawn??new T.Vector3().fromArray(config.spawn),
      yaw:T.MathUtils.degToRad(config.yaw??0),
      collision,
      update:srd.update,
      museum:true,
      icon:config.icon,
      profiles:config.lighting?.profiles,
    }
  }
  for(const message of config.lighting?.warnings||[])warn(message)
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
