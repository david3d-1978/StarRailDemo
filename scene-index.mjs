import {readFile,realpath,stat} from 'node:fs/promises'
import {resolve,extname,relative,sep,isAbsolute} from 'node:path'
import {createHash} from 'node:crypto'
import {checkedPath} from './resources.mjs'
import {museumProfile} from './museum.mjs'
import {environmentProfiles} from './env-profile.mjs'

function vector(value,size,label){
  if(!Array.isArray(value)||value.length!==size||!value.every(Number.isFinite))
    throw Error('场景坐标无效 '+label)
  return value
}

// Only publish assets declared by the local manifest. No client-supplied paths.
export async function sceneIndex(){
  if(process.env.SCENE_CONFIG==='none')return null
  const path=process.env.SCENE_CONFIG||'scene.local.json'
  let source
  try{source=await readFile(path,'utf8')}
  catch(e){if(!process.env.SCENE_CONFIG&&e.code==='ENOENT')return null;throw e}
  let config
  try{config=JSON.parse(source.replace(/^\uFEFF/,''))}catch{throw Error('场景配置 JSON 格式无效')}
  const museum=config.profile==='museum'?museumProfile():null
  const {root,spawn=[0,0,0],yaw=180,name='本地场景',chunks=museum?.chunks,range=32}=config
  if(typeof root!=='string'||!root.trim()||!Array.isArray(chunks)||!chunks.length)throw Error('场景配置缺少 root 或 chunks')
  if(!Number.isFinite(range)||range<=0||!Number.isFinite(yaw))throw Error('检查场景 range 和 yaw')
  const base=await realpath(resolve(root))
  const files=new Map()
  async function asset(file,texture=false,scope=base){
    const valid=texture?/\.(png|webp|jpe?g)$/i:/\.(fbx|glb|obj)$/i
    if(typeof file!=='string'||!valid.test(file)||file.includes(':')||isAbsolute(file))throw Error('场景资源类型或路径无效')
    const location=resolve(scope,file)
    const name=relative(scope,location)
    if(name.startsWith('..'+sep)||isAbsolute(name))throw Error('场景资源超出配置目录')
    const id=createHash('sha256').update(location).digest('hex')
    const item={base:scope,path:location,name:name.split(sep).join('/'),ext:extname(name).toLowerCase()}
    if(!files.has(id)){
      const verified=await checkedPath(scope,item)
      if(!(await stat(verified)).isFile())throw Error('场景资源不是文件 '+item.name)
      files.set(id,item)
    }
    return {url:'/map/'+id,ext:item.ext,name:item.name}
  }
  const manifest={name:String(name),range,spawn:vector(spawn,3,'spawn'),yaw,chunks:[]}
  if(museum){
    manifest.lighting=await environmentProfiles(config.environmentRoot)
    manifest.surfaces={}
    for(const [name,{map,normal,params}] of Object.entries(museum.surfaces)){
      let floats={},colors={}
      if(params){
        const path=await checkedPath(base,{path:resolve(base,params)})
        const saved=JSON.parse(await readFile(path,'utf8')).m_SavedProperties
        floats=saved?.m_Floats||{}
        colors=saved?.m_Colors||{}
      }
      manifest.surfaces[name]={map:await asset(map,true),normal:normal?await asset(normal,true):null,
        albedo:floats._AlbedoScale??1,smoothness:floats._SmoothnessScale??1,ssr:floats._EnableSSR===1,
        metal:floats._MetallicScale??floats._MetalScale??1,
        tint:colors._BaseColor??colors._TintColor??colors._Color??null}
    }
    if(config.artRoot){
      // Index just the selected museum sprites, not every chapter in the export.
      const scope=await realpath(resolve(config.artRoot))
      manifest.icon=await asset('mappics/billboard/IconBillboardMuseum.png',true,scope)
      const ids=[150063,150064,150065,150066,150074,150075,150076,150077]
      for(const [i,id] of ids.entries()){
        const map=await asset('mission/eventpic/PicItem'+id+'.png',true,scope)
        manifest.surfaces['tablet'+i]={map,tablet:true}
      }
      for(const [i,id] of ['01','02','05'].entries()){
        const map=await asset('mission/eventpic/PicMuseumSubMission'+id+'.png',true,scope)
        manifest.surfaces['history'+i]={map,history:true}
      }
    }
  }
  for(const [i,c] of chunks.entries()){
    const {position=[0,0,0],scale=1,rotation=[0,0,0],radius=0}=c
    if(!(Number.isFinite(scale)&&scale>0&&Number.isFinite(radius)&&radius>=0))throw Error('分块比例或半径无效 '+i)
    const textures=await Promise.all((c.textures||[]).map(file=>asset(file,true)))
    if(museum&&c.parts){
      const list=names=>Promise.all(names.map(name=>asset(name)))
      manifest.chunks.push({id:i,key:c.key,center:c.center,radius:c.radius,
        parts:await Promise.all(c.parts.map(async part=>({...part,model:await asset(part.model)}))),
        floors:await list(c.floors),walls:await list(c.walls),camera:await list(c.camera)})
      continue
    }
    manifest.chunks.push({
      id:i,model:await asset(c.model),textures,
      collider:typeof c.collider==='string'?await asset(c.collider):c.collider!==false,
      position:vector(position,3,'position'),rotation:vector(rotation,3,'rotation'),
      center:vector(c.center??[position[0],position[2]],2,'center'),scale,radius
    })
  }
  return {base,files,manifest}
}
