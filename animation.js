import * as T from 'three'

// Unity exports may identify a Transform by the unsigned CRC32 of its relative path.
const utf8=new TextEncoder()
function pathId(path){
  let crc=-1
  for(const byte of utf8.encode(path)){
    crc^=byte
    for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0)
  }
  return 'path_'+((~crc)>>>0)
}
const lookups=new WeakMap()
function pathLookup(root){
  if(lookups.has(root))return lookups.get(root)
  const result=new Map()
  root.traverse(node=>{
    let suffix=''
    for(let p=node;p;p=p===root?null:p.parent){
      const name=p.userData.originalName||p.name
      if(!name)continue
      suffix=suffix?name+'/'+suffix:name
      const id=pathId(suffix)
      result.set(id,result.has(id)&&result.get(id)!==node?null:node)
    }
  })
  lookups.set(root,result)
  return result
}

// Bind by hierarchy first. A leaf name is sufficient only if unique in the model.
function resolver(root,aliases){
  const nodes=[]
  const clean=s=>T.PropertyBinding.sanitizeNodeName(s.split(':').at(-1))
  root.traverse(node=>{
    const path=[]
    for(let p=node;p;p=p===root?null:p.parent)path.unshift(clean(p.userData.originalName||p.name))
    nodes.push({node,path:path.join('/'),leaf:path.at(-1)})
  })
  return path=>{
    const target=Object.hasOwn(aliases,path)?aliases[path]:path
    if(!target)return root
    if(/^path_\d+$/.test(target))return pathLookup(root).get(target)
    const key=target.split('/').map(clean).join('/')
    const exact=nodes.filter(n=>n.path===key||n.path.endsWith('/'+key))
    const matches=exact.length?exact:nodes.filter(n=>n.leaf===key.split('/').at(-1))
    return matches.length===1?matches[0].node:null
  }
}

const kinds={
  m_PositionCurves:'position',m_ScaleCurves:'scale',
  m_RotationCurves:'quaternion',m_EulerCurves:'euler'
}
const scalarKinds={m_LocalPosition:'position',m_LocalScale:'scale',m_LocalRotation:'quaternion',
  localEulerAnglesRaw:'euler',localEulerAnglesBaked:'euler',localEulerAngles:'euler'}
const keys=c=>c.curve?.m_Curve??c.m_Curve??c.curve?.curve??[]

function scalarSampler(points){
  const track=new T.NumberKeyframeTrack('scalar',points.map(p=>p.time),points.map(p=>p.value))
  return track.createInterpolant()
}

export function unityClip(raw,root,config,name){
  const resolve=resolver(root,config.bones||{})
  const missing=new Set(),tracks=new Map()
  const sign=config.mirrorX===false?1:-1
  const unit=config.positionScale??1
  function bind(path,kind,points,axes){
    const count=points.times?.length??points.length
    if(!count)return
    const node=resolve(path)
    if(!node){missing.add(path);return}
    const rotation=kind==='quaternion'||kind==='euler'
    const prop=rotation?'quaternion':kind
    const id=node.uuid+'.'+prop
    if(tracks.has(id))return
    const values=[],times=[]
    const base=node[prop].clone()
    if(kind==='position'){base.divideScalar(unit);base.x*=sign}
    if(rotation){base.y*=sign;base.z*=sign}
    const def=kind==='euler'?new T.Euler().setFromQuaternion(base,'ZXY').toArray().slice(0,3).map(T.MathUtils.radToDeg):base.toArray()
    for(let index=0;index<count;index++){
      const point=points[index]
      const t=points.times?points.times[index]:point.time
      const v=def.map((fallback,i)=>{
        if(points.times)return points.values[index*def.length+i]
        const axis='xyzw'[i]
        return axes?axes[axis]?.evaluate(t)[0]??fallback:point.value?.[axis]??point.value?.[i]??fallback
      })
      if(!Number.isFinite(t)||t<0||t<=times.at(-1)||!v.every(Number.isFinite)) throw Error('关键帧无效 '+path)
      times.push(t)
      if(rotation){
        const q=kind==='euler'?new T.Quaternion().setFromEuler(new T.Euler(...v.map(T.MathUtils.degToRad),'ZXY')):new T.Quaternion(...v).normalize()
        values.push(q.x,q.y*sign,q.z*sign,q.w)
      }else if(kind==='position')values.push(v[0]*unit*sign,v[1]*unit,v[2]*unit)
      else values.push(...v)
    }
    const Track=rotation?T.QuaternionKeyframeTrack:T.VectorKeyframeTrack
    tracks.set(id,new Track(id,times,values))
  }
  for(const [field,kind] of Object.entries(kinds)){
    for(const curve of raw[field]||[])bind(curve.path||'',kind,keys(curve))
  }
  const groups=new Map()
  for(const curve of [...(raw.m_FloatCurves||[]),...(raw.m_EditorCurves||[])]){
    const [attr,axis]=String(curve.attribute).split('.')
    const kind=scalarKinds[attr], path=curve.path||'',points=keys(curve)
    if(!Object.hasOwn(scalarKinds,attr)|| !/^[xyzw]$/.test(axis)||!points.length)continue
    const key=JSON.stringify([path,kind])
    if(!groups.has(key))groups.set(key,{path,kind,times:new Set(),axes:{}})
    const group=groups.get(key)
    group.axes[axis]??=scalarSampler(points)
    for(const p of points)group.times.add(p.time)
  }
  for(const {path,kind,times,axes} of groups.values()){
    bind(path,kind,[...times].sort((a,b)=>a-b).map(time=>({time})),axes)
  }
  if(!tracks.size)throw Error(missing.size?'未匹配到骨骼 '+[...missing].slice(0,3).join(', '):'没有可用 Transform 曲线（不支持压缩、Muscle 或仅含事件的动作）')
  const clip=new T.AnimationClip(raw.m_Name||name,-1,[...tracks.values()])
  clip.duration=Math.max(clip.duration,Number(raw.m_AnimationClipSettings?.m_StopTime)||0,1/60)
  return {clip,missing:[...missing]}
}
