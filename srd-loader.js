import * as T from 'three'
import {buildModel,buildTexture,buildClip} from './srd.js'
import {unityClip} from './animation.js'
import {poseCompletion} from './pose.js'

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
      const name=names[i]
      if(!name){mats[i].visible=false;continue}
      // The service exposes single- and double-sided variants separately.
      // Use the configured toon variant for both when they share the same map.
      const variant=Array.isArray(spec)&&spec.find(n=>n===name.replace(/_S$/,'_D')&&
        matDefs[n]?.toon&&matDefs[n].map?.url===matDefs[name]?.map?.url)
      const def=matDefs[variant||name]
      if(!def)continue
      const m=mats[i]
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

  // clip library, same shape as loader.js clipLibrary.
  // SR clips are ACL-compressed humanoid data and the upstream converter only
  // yields accessory-bone tracks — so animation comes from the exported YAML
  // pipeline (static art assets), while meshes/textures/materials stay direct-read.
  // Main's static height above the model root: the converted rig carries an offset the
  // game rig doesn't, so animated pelvis heights double-count it (floating character).
  let mainLift=0
  {
    // "Main" collides with same-named non-bone nodes — anchor on Root_M (a bone,
    // unique) and measure its bind-pose height above the model root: in the game rig
    // that height is supplied entirely by the animation track, so the whole static
    // part is lift to correct.
    let rm=null
    root.traverse(o=>{if(!rm&&o.isBone&&o.name==='Root_M')rm=o})
    if(rm){
      root.updateMatrixWorld(true)
      const mw=new T.Vector3(),rw=new T.Vector3()
      rm.getWorldPosition(mw)
      root.getWorldPosition(rw)
      // bind pelvis height minus what the animation will supply (~0.93 for march7):
      // simpler and rig-agnostic — the structural surplus above the root IS the lift
      let bone=rm.parent,lift=0
      while(bone&&bone!==root){
        if(!bone.isBone)lift+=bone.position.y
        bone=bone.parent
      }
      mainLift=Math.max(0,lift)
      if(typeof window!=="undefined")window.__mainLift=mainLift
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
      const {clip,missing}=buildClip(buf,resolve,oneshot?'zero':'linear',mainLift)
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

  return {model,title:config.displayName||'srd',library,choose}
}
