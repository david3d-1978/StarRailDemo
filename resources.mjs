import {readFile, readdir, realpath, stat, open} from 'node:fs/promises'
import {createReadStream} from 'node:fs'
import {resolve, relative, extname, sep, isAbsolute} from 'node:path'
import {createHash} from 'node:crypto'
import {parse} from 'yaml'

export async function configuration(){
  if(process.env.CHARACTER_DIR) return {root:process.env.CHARACTER_DIR}
  try {
    return JSON.parse((await readFile(process.env.CHARACTER_CONFIG || 'character.local.json','utf8')).replace(/^\uFEFF/,''))
  } catch(e){
    if(e.code==='ENOENT' && !process.env.CHARACTER_CONFIG) return null
    throw Error('无法读取角色配置，请检查路径和 JSON 格式')
  }
}

export async function indexDirectory(config){
  const {root,model,materials={},clips={},height=1.75,yaw=0,mirrorX=true,positionScale=1,bones={},meshes={}}=config
  if(typeof root!=='string'||!root.trim()) throw Error('请配置角色目录 root')
  if(!(height>0 && Number.isFinite(height)) || !Number.isFinite(yaw) || !(positionScale>0 && Number.isFinite(positionScale))) throw Error('检查 height、yaw 和 positionScale')
  if(typeof mirrorX!=='boolean'|| (model!==undefined && typeof model!=='string'))throw Error('检查 mirrorX 和 model')
  for(const [key,value] of Object.entries({clips,bones,materials})){
    if(!value || typeof value!=='object' || Array.isArray(value))throw Error(key+' 应为映射表')
    if(Object.values(value).some(v=>typeof v!=='string' && !(key==='materials' && v && typeof v==='object')))throw Error('检查 '+key+' 映射值')
  }
  const base=await realpath(resolve(root))
  const files=new Map()
  const explicit=new Set(Object.values(materials).filter(x=>typeof x==='string').map(x=>x.replaceAll('\\','/')))
  async function scan(dir){
    for(const entry of await readdir(dir,{withFileTypes:true})){
      if(entry.name.startsWith('.')||entry.isSymbolicLink()||entry.name==='node_modules') continue
      const path=resolve(dir,entry.name)
      if(entry.isDirectory()){await scan(path);continue}
      if(!entry.isFile())continue
      const name=relative(base,path).split(sep).join('/')
      const ext=extname(name).toLowerCase()
      if(!['.fbx','.glb','.png','.anim'].includes(ext) &&
         !(ext==='.json' && (/(^|\/)materials?\/|\.material\.json$/i.test(name)||explicit.has(name)))) continue
      const id=createHash('sha256').update(path).digest('hex')
      files.set(id,{path,name,ext,url:'/assets/'+id})
    }
  }
  await scan(base)
  const entries=Array.from(files.values(),({name,ext,url})=>({name,ext,url})).sort((a,b)=>a.name.localeCompare(b.name))
  if(!entries.some(x=>['.fbx','.glb'].includes(x.ext))) throw Error('角色目录中没有 FBX 或 GLB 文件')
  return {base,files,manifest:{entries,model,materials,clips,height,yaw,mirrorX,positionScale,bones,meshes,
    supplement:config.supplement===true,displayName:config.displayName}}
}

export async function checkedPath(base,file){
  const path=await realpath(file.path)
  const rel=relative(base,path)
  if(isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep)||path!==file.path) throw Error('文件路径已变化，请刷新')
  return path
}

// Baked Unity YAML contains many copies of tangents and weights per sample.
// For this export layout keep only the numeric channels consumed by the mixer.
async function bakedAnimation(path){
  const clip={m_AnimationClipSettings:{},scalar:{}}
  let tail='',section='',points=null,tracks=0
  const rows=/^  (m_\w+):([^\r\n]*)|^  - curve:|^    (path|attribute|m_StopTime):([^\r\n]*)|^        time: ([^\s]+)\r?\n        value: (?:\{x: ([^,\r\n]+), y: ([^,\r\n]+), z: ([^,}\r\n]+)(?:, w: ([^}\r\n]+))?\}|([^\s]+))/gm
  function consume(text){
    rows.lastIndex=0
    let m
    while((m=rows.exec(text))){
      if(m[1]){
        section=m[1]
        if(section==='m_Name')clip.m_Name=m[2].trim()
        if(points)throw Error('缺少曲线路径')
      }else if(m[3]==='m_StopTime'){
        clip.m_AnimationClipSettings.m_StopTime=Number(m[4])
      }else if(m[3]==='attribute'){
        const name=m[4].trim()
        if(points && /^(Root[QT]|Motion[QT]|blendShape)\./.test(name))clip.scalar[name]=points
        points=null
      }else if(m[3]==='path'){
        if(!points)continue
        if(!points.times.length)throw Error('无法识别烘焙关键帧')
        const curves=clip[section]??=[]
        curves.push({path:m[4].trim(),m_Curve:points})
        points=null
        tracks++
      }else if(m[5]){
        if(!points)continue
        if(section==='m_FloatCurves'){
          points.times.push(+m[5])
          points.values.push(+m[10])
          continue
        }
        if((section==='m_RotationCurves')!==(m[9]!==undefined))throw Error('曲线维度不匹配')
        points.times.push(+m[5])
        points.values.push(+m[6],+m[7],+m[8])
        if(m[9]!==undefined)points.values.push(+m[9])
      }else if(/^m_(Position|Scale|Rotation|Euler|Float)Curves$/.test(section)){
        if(points)throw Error('缺少曲线路径')
        points={times:[],values:[]}
      }
    }
  }
  for await(const chunk of createReadStream(path,{encoding:'utf8',highWaterMark:1024*1024})){
    const text=tail+chunk
    // Split only between complete keys so time and value stay together.
    const end=text.lastIndexOf('\n      - serializedVersion:')
    if(end<0 && text.length>8*1024*1024)throw Error('无法识别烘焙动画结构')
    if(end<0){tail=text;continue}
    consume(text.slice(0,end))
    tail=text.slice(end)
  }
  consume(tail)
  if(points||!tracks)throw Error('没有完整的烘焙动作轨道')
  return clip
}

export async function animationData(path){
  const size=(await stat(path)).size
  if(size>256*1024*1024)throw Error('动画超过 256 MiB 上限')
  if(size>512*1024){
    const file=await open(path,'r')
    try{
      const head=Buffer.alloc(1024*1024)
      await file.read(head)
      const prefix=head.toString('utf8')
      if(prefix.includes('  m_RotationCurves:') && prefix.includes('    path:') &&
         prefix.includes('      - serializedVersion:') && prefix.includes('        value: {x: ')){
        return bakedAnimation(path)
      }
    }finally{await file.close()}
  }
  if(size>64*1024*1024) throw Error('普通动画超过 64 MiB 文本上限')
  const bytes=await readFile(path)
  if(bytes.includes(0)) throw Error('不支持二进制 .anim，请提供 Unity 文本动画')
  const source=bytes.toString('utf8').replace(/^\uFEFF/,'').replace(/^%(?:YAML|TAG).*$/gm,'').replace(/^--- !u!74 &-?\d+.*$/m,'---')
  try{
    const data=source.trimStart().startsWith('{')?JSON.parse(source):parse(source,{maxAliasCount:0,logLevel:'error'})
    const clip=data?.AnimationClip??data
    if(!clip || typeof clip!=='object')throw Error()
    return clip
  }catch{throw Error('无法解析 .anim，请使用 Unity AnimationClip YAML 或 JSON')}
}
