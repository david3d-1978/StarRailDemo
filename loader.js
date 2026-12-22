import * as T from 'three'
import {FBXLoader} from 'three/addons/loaders/FBXLoader.js'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {unityClip} from './animation.js'
import {poseCompletion} from './pose.js'
import {loadSrdCharacter} from './srd-loader.js'

async function get(url,label=url){
  const res=await fetch(url,{signal:AbortSignal.timeout(45000)})
  if(!res.ok)throw Error(label+' '+res.status+' '+(await res.text()).slice(0,180))
  return res
}
const filename=path=>path.split(/[\\/]/).pop()
const stem=path=>filename(path).replace(/\.[^.]+$/,'')
const norm=path=>path.replaceAll('\\','/').replace(/^\.\//,'').toLowerCase()
function find(files,name){
  if(!name)return
  const key=norm(name)
  const full=files.find(f=>norm(f.name)===key)
  if(full)return full
  const matches=files.filter(f=>norm(filename(f.name))===filename(key))
  if(matches.length===1)return matches[0]
}
function props(list){
  if(!Array.isArray(list))return list||{}
  return Object.assign({},...list.map(item=>item.first?{[item.first]:item.second}:item))
}
function parseMaterial(raw){
  const data=raw.Material??raw
  const saved=data.m_SavedProperties||{}
  const textures=props(saved.m_TexEnvs),colors=props(saved.m_Colors),floats=props(saved.m_Floats)
  function texture(entry){
    const tex=entry?.m_Texture
    const name=typeof tex==='string'?tex:tex?.m_Name||tex?.name
    if(name)return /\.png$/i.test(name)?name:name+'.png'
  }
  const unresolved=[textures._BaseMap,textures._MainTex].some(entry=>{
    const tex=entry?.m_Texture
    return !!tex && !texture(entry) && (Number(tex.m_PathID||tex.fileID||0)!==0 || !!tex.guid)
  })
  return {name:data.name||data.m_Name,map:data.map??texture(textures._BaseMap)??texture(textures._MainTex),unresolved,colors,floats,
    normalMap:data.normalMap??texture(textures._BumpMap),color:data.color??colors._BaseColor??colors._Color,
    opacity:data.opacity,alphaTest:data.alphaTest??floats._Cutoff,doubleSide:data.doubleSide}
}

// Some FBX exporters flatten submeshes into a single default material.
// Recover a separate material per horizontal UV tile without changing skin data.
function assignMeshes(root,meshes){
  root.traverse(mesh=>{
    if(!mesh.isMesh||!Object.hasOwn(meshes,mesh.name))return
    const spec=meshes[mesh.name]
    if(spec===false){mesh.visible=false;return}
    const material=name=>new T.MeshLambertMaterial({name,side:T.DoubleSide})
    if(typeof spec==='string'){mesh.material=material(spec);return}
    if(!Array.isArray(spec)||!spec.length)throw Error('无效网格配置 '+mesh.name)
    const geometry=mesh.geometry,uv=geometry.attributes.uv
    if(!uv||geometry.index)throw Error('分区贴图需要非索引 UV 网格 '+mesh.name)
    const groups=spec.map(()=>[])
    for(let i=0;i<uv.count;i+=3){
      const tile=Math.floor((uv.getX(i)+uv.getX(i+1)+uv.getX(i+2))/3)
      if(!groups[tile])throw Error(mesh.name+' 缺少 UV 分区 '+tile)
      groups[tile].push(i,i+1,i+2)
      for(let j=i;j<i+3;j++)uv.setX(j,uv.getX(j)-tile)
    }
    uv.needsUpdate=true
    geometry.clearGroups()
    geometry.setIndex(groups.flat())
    let offset=0
    groups.forEach((indices,i)=>{
      geometry.addGroup(offset,indices.length,i)
      offset+=indices.length
    })
    mesh.material=spec.map(material)
  })
}

async function applyMaterials(root,config,isFbx,warn){
  assignMeshes(root,config.meshes)
  const materials=new Set()
  root.traverseVisible(o=>{if(o.isMesh)for(const m of [o.material].flat())materials.add(m)})
  const png=config.entries.filter(x=>x.ext==='.png'),cache=new Map()
  const json=config.entries.filter(x=>x.ext==='.json')
  const byName=new Map()
  for(const file of json){
    try{
      const data=parseMaterial(await (await get(file.url,file.name)).json())
      file.data=data
      for(const key of new Set([data.name,stem(file.name).replace(/\.material$/i,'')].filter(Boolean))){
        byName.set(key,byName.has(key)?null:data)
      }
    }catch(e){warn(file.name+' '+e.message)}
  }
  async function loadTexture(name,slot){
    const file=find(png,name)
    if(!file)throw Error('贴图不存在或有重名 '+name)
    const key=file.url+slot
    if(!cache.has(key))cache.set(key,(async()=>{
      const url=URL.createObjectURL(await (await get(file.url,file.name)).blob())
      try{
        const texture=await new T.TextureLoader().loadAsync(url)
        texture.flipY=isFbx
        texture.colorSpace=slot==='map'||slot==='ramp'?T.SRGBColorSpace:T.NoColorSpace
        if(slot==='ramp'){
          texture.generateMipmaps=false
          texture.minFilter=T.LinearFilter
        }
        return texture
      }finally{URL.revokeObjectURL(url)}
    })())
    return cache.get(key)
  }
  for(const m of materials){
    const override=Object.hasOwn(config.materials,m.name)?config.materials[m.name]:undefined
    let data=byName.get(m.name)
    if(typeof override==='string'){
      data=find(json,override)?.data
      if(!data)warn('无法读取材质 '+override)
    }else if(override)data={...data,...override}
    const implicit=m.name&&!m.map&&find(png,m.name+'.png')
    if(data?.unresolved&&!data.map&&!implicit&&!m.map)warn(m.name+' 主贴图只有资源 ID，未绑定 PNG')
    if(!data&&!implicit)continue
    try{
      const c=data?.color
      if(typeof c==='string'||typeof c==='number')m.color.set(c)
      else if(c)m.color.setRGB(...(Array.isArray(c)?c.slice(0,3):[c.r,c.g,c.b]))
      const opacity=data?.opacity??c?.a??c?.[3]
      if(Number.isFinite(opacity)){m.opacity=opacity;m.transparent=opacity<1}
      if(Number.isFinite(data?.alphaTest))m.alphaTest=data.alphaTest
      if(data?.doubleSide!==undefined)m.side=data.doubleSide?T.DoubleSide:T.FrontSide
      for(const slot of ['map','normalMap']){
        const name=data?.[slot]??(slot==='map'?implicit?.name:null)
        if(name)m[slot]=await loadTexture(name,slot)
      }
      if(m.map&&m.emissive&&Number.isFinite(data?.fill)){
        const fill=T.MathUtils.clamp(data.fill,0,1)
        m.emissiveMap=m.map
        m.emissive.copy(m.color).multiplyScalar(fill)
        m.color.multiplyScalar(1-fill)
      }
      m.needsUpdate=true
      if(data?.toon&&m.map){
        const {kind,mask,ramp}=data.toon
        const maps=kind==='face'?[]:await Promise.all([
          loadTexture(mask,'mask'),loadTexture(ramp+'_Warm_Ramp.png','ramp'),loadTexture(ramp+'_Cool_Ramp.png','ramp')
        ])
        m.userData.toon={kind,maps,colors:data.colors||{},floats:data.floats||{}}
      }
    }catch(e){warn(m.name+' '+(e.message||'贴图解码失败'))}
  }
}

async function readModel(file,config,warn){
  const bytes=await (await get(file.url,file.name)).arrayBuffer()
  const manager=new T.LoadingManager()
  const png=config.entries.filter(f=>f.ext==='.png')
  manager.setURLModifier(url=>{
    if(/^(blob:|data:image\/)/.test(url))return url
    const local=find(png,url)
    if(local)return local.url
    warn('无法解析模型贴图 '+filename(url))
    return 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=='
  })
  manager.onError=url=>warn('贴图读取失败 '+url.slice(0,70))
  if(file.ext==='.glb')return new GLTFLoader(manager).parseAsync(bytes,'')
  const scene=new FBXLoader(manager).parse(bytes,'')
  return {scene,animations:scene.animations}
}

function clipLibrary(scene,animations,config,warn){
  const supplement=config.supplement&&poseCompletion(scene)
  const library=animations.map(clip=>({name:clip.name,load:async()=>clip}))
  for(const file of config.entries.filter(f=>f.ext==='.anim')){
    let cached
    library.push({name:file.name,load:()=>cached??=(async()=>{
      const raw=await (await get(file.url,file.name)).json()
      const {clip,missing}=unityClip(raw,scene,config,file.name)
      if(supplement)supplement(raw,clip)
      if(missing.length)warn(file.name+' 跳过 '+missing.length+' 个未匹配节点 '+missing.slice(0,2).join(', '))
      return clip
    })().catch(error=>{
      // Keep successful previews, but allow a retry after a failed read.
      cached=undefined
      throw error
    })})
  }
  async function choose(kind){
    const name=config.clips[kind]
    if(!name&&kind!=='walk'&&kind!=='idle')return null
    const match=kind==='idle'?/(^|[_ .-])(idle|stand|wait)([_ .-]|$)/i:/(^|[_ .-])walk([_ .-]|$)/i
    const entry=name?library.find(e=>e.name===name):library.find(e=>match.test(stem(e.name)))
    if(!entry){if(name)warn('动作不存在 '+name);return null}
    try{return await entry.load()}catch(e){warn(entry.name+' '+e.message);return null}
  }
  return {library,choose}
}

export async function loadCharacter(select,warn,charId){
  const charQ=charId??new URLSearchParams(location.search).get('char')
  const config=await (await get('/api/character'+(charQ?'?char='+encodeURIComponent(charQ):''))).json()
  if(config?.format==='srd/1'){
    select.hidden=true
    return loadSrdCharacter(config,warn)
  }
  if(!config){
    const c=await (await get('character.json')).json()
    if(c.schemaVersion!==1||!c.id||!c.revision||!/^\.\/[\w-]+\.glb$/.test(c.model?.uri))throw Error('character.json 清单无效')
    const data=await readModel({url:c.model.uri,ext:'.glb'},{entries:[]},warn)
    return {model:data.scene,title:c.displayName+' / '+c.id+' v'+c.revision,
      ...clipLibrary(data.scene,data.animations,{entries:[],clips:c.clips},warn)}
  }
  const models=config.entries.filter(f=>['.fbx','.glb'].includes(f.ext))
  select.hidden=false
  for(const f of models)select.add(new Option(f.name,f.name))
  const requested=new URLSearchParams(location.search).get('model')||config.model
  const file=find(models,requested)||models[0]
  select.value=file.name
  select.onchange=()=>location.search=new URLSearchParams({model:select.value})
  if(requested&&!find(models,requested))warn('找不到 '+requested+'，已选用 '+file.name)
  const {scene,animations}=await readModel(file,config,warn)
  await applyMaterials(scene,config,file.ext==='.fbx',warn)
  const motions=clipLibrary(scene,animations,config,warn)
  const model=new T.Group(),pivot=new T.Group()
  model.add(pivot);pivot.add(scene)
  pivot.rotation.y=T.MathUtils.degToRad(config.yaw)
  const box=new T.Box3().setFromObject(pivot,true),height=box.max.y-box.min.y
  if(!(height>0&&Number.isFinite(height)))throw Error('模型没有可见几何体 '+file.name)
  const scale=config.height/height
  pivot.scale.setScalar(scale)
  pivot.position.copy(box.getCenter(new T.Vector3())).multiplyScalar(-scale)
  pivot.position.y=-box.min.y*scale
  const title=config.displayName&&config.model===file.name?config.displayName:'本地 · '+filename(file.name)
  return {model,title,...motions}
}
