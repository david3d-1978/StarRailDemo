import {readFile,readdir,realpath} from 'node:fs/promises'
import {resolve} from 'node:path'
import {checkedPath} from './resources.mjs'

const profiles=[
  ['museum','INT_Museum_01_Day','博物馆 · 白天'],
  ['squareDay','Area_Square_01_Day','广场 · 白天'],
  ['squareNight','Area_Square_01_Night','广场 · 夜晚']
]
const prefix='AutoPipelineEnvObject.'
const xyz=v=>[v?.x,v?.y,v?.z].every(Number.isFinite)?[v.x,v.y,v.z]:null
function gradient(v){
  if(!Number.isInteger(v?.m_NumColorKeys)||v.m_NumColorKeys<1||v.m_NumColorKeys>8)return null
  const keys=[]
  for(let i=0;i<v.m_NumColorKeys;i++){
    const c=v['key'+i],time=v['ctime'+i]
    if(![time,c?.r,c?.g,c?.b].every(Number.isFinite)||time<0||time>65535)return null
    keys.push([time/65535,c.r,c.g,c.b])
  }
  return keys.sort((a,b)=>a[0]-b[0])
}

// V2 uses the same internalName for some constant colours and gradients.
// Keep both namespaces and only forward known numeric values, never script data.
export function parseProfile(data){
  const values=(type,names,convert)=>{
    const rows=data[type]??[]
    const fields={}
    for(const name of names.split(' ')){
      const row=rows.find(item=>item.internalName===prefix+name)
      if(!row)continue
      const value=convert(row.v)
      if(value!=null)fields[name]=value
    }
    return fields
  }
  const f=values('floatPropertyDatas','SceneLightIntensity MainLightIntensity AmbientIntensity FogNear FogFar FogDensity HeightFogBaseHeight HeightFogRange HeightFogDensity HeightFogFogNear HeightFogFogFar Exposure DiffuseScale SpecScale GlobalReflectionCubeIntensity RefProbeBlendWeight SSRIntensity SSRProbeAdd SSRRoughnessBias ShadowStrength LevelShadow LevelMid LevelHighLight EmissionWeight VSM_CSMShadowDistance AsExposure AsMieAnisotropyFactor WispOpacity WispCoverage',v=>Number.isFinite(v)?v:null)
  const v=values('Vector4PropertyDatas','SceneLightColor SceneLightDir MainLightColor MainLightDir FogColor HeightFogColor LevelShadowColor LevelHighLightColor ShadowColor SnowSSSColor',xyz)
  const b=values('boolPropertyDatas','ENABLE_FOG EnableMainLightShadow LEVEL_ADJUST_ON InDoor TerrainUseGlintSnow',v=>typeof v==='boolean'?v:null)
  const g=values('gradientPropertyDatas','AmbientColor FogColor HeightFogColor GradientColor',gradient)
  if(!v.MainLightDir||!v.SceneLightDir||!v.MainLightColor||!v.SceneLightColor||!g.AmbientColor||
    f.AmbientIntensity==null||f.MainLightIntensity==null||f.SceneLightIntensity==null||
    f.FogDensity==null||!(f.FogFar>f.FogNear)||(!v.FogColor&&!g.FogColor)){
    throw Error('V2 缺少场景光、环境渐变或雾参数')
  }
  const textures=values('texturePropertyDatas','WispTex',path=>
    typeof path==='string'&&/^skybox\/[a-z0-9_-]+\.(?:tga|png)$/i.test(path)?'/srd/'+path.toLowerCase().replace('skybox/','sky/'):null)
  return {f,v,b,g,textures}
}

export async function environmentProfiles(root,sceneId='museum',moduleName,labelName){
  const result={profiles:[],warnings:[]}
  const arena=sceneId==='m305'
  if(!root&&!arena)return result
  root??='./data/scene/export_env_art/assets/asbres/stages/outputs/chapter01/enviroprofile'
  let base
  try{base=await realpath(resolve(root))}
  catch{result.warnings.push('环境目录无法读取，使用手调预设');return result}
  if(moduleName&&/^chap[0-9]+_[a-z0-9_]+$/i.test(moduleName)){
    // Match the stage name rather than requiring a per-scene list of lighting files.
    const stem=moduleName.replace(/_maz_(m\d+)_mainline_(\d+)$/i,'_ADV_Area_$1_$2')
      .replace('_','_CloseView_').toLowerCase()
    const names=await readdir(base)
    for(const [suffix,key,label] of [['',sceneId,labelName],['_day','day','白天'],['_night','night','夜晚']]){
      const stems=[stem,stem.replace('_closeview_int_', '_closeview_adv_int_'),
        stem.replace('_closeview_int_', '_int_'),stem.replace('_closeview_bat_', '_closeview_adv_')]
      const file=stems.map(s=>names.find(n=>n.toLowerCase()===s+suffix+'.enviroprofile.v2profile.json')).find(Boolean)
      if(!file)continue
      try{
        const path=await checkedPath(base,{path:resolve(base,file)})
        const data=JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,''))
        result.profiles.push({id:key,label,file,...parseProfile(data)})
      }catch{result.warnings.push('场景环境配置不完整，已跳过 '+label)}
    }
    return result
  }
  const sources=arena?[['m305','Area_M305_01_Night','搏击竞技场 · 夜晚']]:profiles
  for(const [id,area,label] of sources){
    const file='Chap01_CloseView_ADV_'+area+'.enviroProfile.V2Profile.json'
    try{
      const path=await checkedPath(base,{path:resolve(base,file)})
      const data=JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,''))
      result.profiles.push({id,label,file,...parseProfile(data)})
    }catch(e){
      if(arena||id==='museum'||e.code!=='ENOENT')result.warnings.push(label+' 环境配置不完整，已跳过')
    }
  }
  return result
}
