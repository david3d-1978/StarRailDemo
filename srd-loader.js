import * as T from 'three'
import {buildModel,buildTexture,buildClip} from './srd.js'

// Character assembly for data-service manifests (format 'srd/1').
// Mirrors loader.js semantics: materials/toon/clip library/pivot scaling.

async function get(url){
  const res=await fetch(url,{signal:AbortSignal.timeout(120000)})
  if(!res.ok)throw Error(url+' '+res.status)
  return res
}

function resolver(nodes){
  // map full hierarchy path -> node, plus unique leaf names
  const byPath=new Map(),byLeaf=new Map()
  function walk(node,path){
    const p=path?path+'/'+node.name:node.name
    byPath.set(p,node)
    if(!byLeaf.has(node.name))byLeaf.set(node.name,node)
    else if(byLeaf.get(node.name)!==node)byLeaf.set(node.name,null)
    for(const c of node.children)walk(c,p)
  }
  return root=>{
    walk(root,'')
    return path=>{
      if(byPath.has(path))return byPath.get(path)
      // tracks use full path incl. root name; try suffix match
      for(const [p,n] of byPath)if(p.endsWith('/'+path)||p===path)return n
      const leaf=path.split('/').at(-1)
      const hit=byLeaf.get(leaf)
      return hit||null
    }
  }
}

// Sample the actual boot sole, including the toe and heel. Keep only the lowest
// bind-pose vertex per small XZ cell so evaluating a pose stays cheap.
export function soleSupport(body){
  const v=new T.Vector3(),cells=new Map()
  const point=i=>body.getVertexPosition(i,v).applyMatrix4(body.matrixWorld)
  const total=body.geometry.attributes.position.count
  let min=Infinity
  for(let i=0;i<total;i++)min=Math.min(min,point(i).y)
  for(let i=0;i<total;i++){
    const {x,y,z}=point(i)
    if(y>min+.105)continue
    const key=Math.round(x*65)+','+Math.round(z*65)
    if(!cells.has(key)||cells.get(key).y>y)cells.set(key,{i,y})
  }
  const ids=[...cells.values()].map(c=>c.i)
  return ()=>{
    let low=Infinity
    for(const i of ids)low=Math.min(low,point(i).y)
    return low
  }
}

// Some shared locomotion clips use a different pelvis origin from StandBy.
// Fit a constant vertical translation before blending. Using a low percentile
// preserves the airborne phase of a run and ignores isolated toe penetrations.
export function fitStride(root,clip,sole){
  const pelvis=root.getObjectByName('Root_M')
  const track=clip.tracks.find(t=>t.name===pelvis?.uuid+'.position')
  if(!track||!sole||!clip.duration)return
  const mixer=new T.AnimationMixer(root)
  const samples=[],origin=new T.Vector3()
  mixer.clipAction(clip).play()
  try{
    for(let k=0;k<20;k++){
      mixer.setTime(k*clip.duration/20)
      root.updateWorldMatrix(true,true)
      const scale=root.matrixWorld.elements[5]
      samples.push((sole()-root.getWorldPosition(origin).y)/scale)
    }
  }finally{
    mixer.stopAllAction()
    mixer.uncacheRoot(root)
    root.updateWorldMatrix(true,true)
  }
  const delta=-samples.sort((a,b)=>a-b)[4]
  if(!Number.isFinite(delta)||Math.abs(delta)>.35)return
  for(let j=1;j<track.values.length;j+=3)track.values[j]+=delta
}

export async function loadSrdCharacter(config,warn){
  const modelBuf=await (await get(config.model.url)).arrayBuffer()
  const {root,meshes,nodes}=buildModel(modelBuf)

  // node path resolver for animation binding
  const rootNode=nodes[0]
  const resolve=resolver(nodes)(rootNode)

  // materials: build textures lazily with cache
  const texCache=new Map()
  async function tex(ref,srgb){
    if(!ref?.url)return null
    if(!texCache.has(ref.url))texCache.set(ref.url,(async()=>{
      const buf=await (await get(ref.url)).arrayBuffer()
      return buildTexture(buf,{srgb})
    })().catch(e=>{warn('贴图失败 '+ref.url.slice(-12)+' '+e.message);return null}))
    return texCache.get(ref.url)
  }

  // prefetch every referenced texture in parallel — otherwise the material loop
  // below serialises fetches one material at a time.
  {
    const matDefs0=config.materials||{}
    for(const def of Object.values(matDefs0))
      for(const key of ['map','mask','rampWarm','rampCool'])
        if(def[key]?.url)tex(def[key],key!=='mask')
  }

  // apply materials by unity material name
  const matDefs=config.materials||{}
  const hiddenSpec=config.meshes||{}
  for(const mesh of meshes){
    const spec=hiddenSpec[mesh.name]
    if(spec===false){mesh.visible=false;continue}
    const names=mesh.userData.materialNames
    const mats=[mesh.material].flat()
    for(let i=0;i<mats.length;i++){
      let name=names[i]
      if(!name){
        // some FBX exports (e.g. seele) carry no material slot names — fall back to
        // the descriptor's mesh mapping in slot order, then to family matching
        if(Array.isArray(spec)&&spec[i])name=spec[i]
        else if(typeof spec==='string')name=spec
        else{
          const family=Object.keys(matDefs).filter(k=>k.toLowerCase().includes(mesh.name.toLowerCase())&&!k.toLowerCase().includes('eff_'))
          name=family[i]||family[0]
        }
        if(!name){mats[i].visible=false;continue}
      }
      // The service exposes single- and double-sided variants separately.
      // Use the configured toon variant for both when they share the same map.
      const variant=Array.isArray(spec)&&spec.find(n=>n===name.replace(/_S$/,'_D')&&
        matDefs[n]?.toon&&matDefs[n].map?.url===matDefs[name]?.map?.url)
      const def=matDefs[variant||name]
      if(!def)continue
      const m=mats[i]
      m.visible=true // slots born nameless start hidden; a successful bind revives them
      m.name=name
      m.side=T.DoubleSide
      try{
        if(def.map)m.map=await tex(def.map,true)
        const colors=def.colors||{},floats=def.floats||{}
        const c=colors._BaseColor||colors._Color||colors._TintColor
        if(c)m.color.setRGB(c[0],c[1],c[2])
        const fill=def.fill
        if(m.map&&Number.isFinite(fill)){
          m.emissiveMap=m.map
          m.emissive.copy(m.color).multiplyScalar(Math.min(1,Math.max(0,fill)))
          m.color.multiplyScalar(1-Math.min(1,Math.max(0,fill)))
        }
        if(floats._AlphaCutoff)m.alphaTest=floats._AlphaCutoff
        if(def.toon&&m.map){
          const kind=def.toon.kind
          const maps=kind==='face'?[]:(await Promise.all([tex(def.mask,false),tex(def.rampWarm,true),tex(def.rampCool,true)]))
          for(const t of maps)if(t&&t.image&&t.image.height<=4&&!t.isCompressedTexture){t.flipY=true;t.needsUpdate=true}
          m.userData.toon={kind,maps,colors,floats}
        }
        m.needsUpdate=true
      }catch(e){warn(name+' '+(e.message||'材质失败'))}
    }
  }

  // clips come from SRD blobs: the server merges the shared body-type base layer
  // (main skeleton) with the character accessory layer into every clip.
  const library=[]
  for(const [alias,ref] of Object.entries(config.clips||{})){
    let cached
    const load=()=>cached??=(async()=>{
      const buf=await (await get(ref.url)).arrayBuffer()
      // stops/turns/starts are one-shot transitions — zero their root motion entirely
      const oneshot=/stop|turn|start|reverse|_bs_/i.test(ref.name||'')
      const {clip,missing}=buildClip(buf,resolve,oneshot?'zero':'linear')
      if(/^(idle|walk|run|start|turn|reverse)/i.test(alias))fitStride(root,clip,sole)
      if(missing.length)warn(ref.name+' 跳过 '+missing.length+' 个未匹配节点 '+missing.slice(0,2).join(', '))
      return clip
    })().catch(error=>{cached=undefined;throw error})
    library.push({name:ref.name,alias,load})
  }
  async function choose(kind){
    const entry=library.find(e=>e.alias===kind)
    if(!entry)return null
    try{return await entry.load()}catch(e){warn(entry.name+' '+e.message);return null}
  }

  // pivot scaling identical to loader.js
  const model=new T.Group(),pivot=new T.Group()
  model.add(pivot);pivot.add(root)
  pivot.updateMatrixWorld(true)
  const box=new T.Box3()
  pivot.traverseVisible(o=>{if(o.isMesh)box.expandByObject(o,true)})
  const height=box.max.y-box.min.y
  if(!(height>0&&Number.isFinite(height)))throw Error('模型没有可见几何体')
  const scale=(config.height||1.6)/height
  pivot.scale.setScalar(scale)
  pivot.position.copy(box.getCenter(new T.Vector3())).multiplyScalar(-scale)
  pivot.position.y=-box.min.y*scale
  model.userData.visibleHeight=height*scale
  const body=meshes.find(m=>m.visible&&m.isSkinnedMesh&&m.name==='Body')
  const sole=body&&root.getObjectByName('Ankle_L')&&soleSupport(body)
  if(sole){
    const rest=pivot.position.y
    const ray=new T.Ray(new T.Vector3(),new T.Vector3(0,-1,0))
    model.alignFeet=ringSurface=>{
      pivot.position.y=rest
      if(ringSurface){
        ray.origin.copy(model.position).y+=.1
        const contact=ringSurface.raycastFirst(ray,T.DoubleSide,0,.2)
        if(contact)pivot.position.y+=contact.point.y-model.position.y
      }
      const surface=model.position.y+pivot.position.y-rest
      model.updateMatrixWorld(true)
      // Only resolve residual penetration during blends. Never move the
      // collision capsule, camera target or an airborne foot down to the floor.
      pivot.position.y+=T.MathUtils.clamp(surface-sole(),0,.09)
    }
  }

  return {model,title:config.displayName||'srd',library,choose}
}
