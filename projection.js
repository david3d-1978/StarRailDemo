import * as T from 'three'

// Unity unweighted scalar AnimationCurve. Tangents are per unit time.
export function curveValue(keys,t){
  if(t<=keys[0].time)return keys[0].value
  for(let i=1;i<keys.length;i++){
    const a=keys[i-1],b=keys[i]
    if(t>b.time)continue
    if(a.value===b.value&&!a.outSlope&&!b.inSlope)return a.value
    const dt=b.time-a.time,x=(t-a.time)/dt,y=1-x
    return a.value*y*y*(1+2*x)+b.value*x*x*(1+2*y)
      +dt*x*y*(a.outSlope*y-b.inSlope*x)
  }
  return keys.at(-1).value
}

// The controller advances one page per unit of curve value. Zero is the
// previous page at the wrap. Only pages within the selected set loop.
export function projectionFrame(track,seconds,set){
  const size=Math.min(track.images.length,track.curve.at(-1).value)
  const start=set*size,count=Math.min(size,track.images.length-start)
  const phase=T.MathUtils.euclideanModulo((seconds+track.timer)/track.switchSpeed+track.progress,1)
  const v=curveValue(track.curve,phase),page=Math.floor(v)
  return {from:start+T.MathUtils.euclideanModulo(page-1,count),to:start+page%count,weight:v-page}
}

function controls(track,state){
  const size=track.curve.at(-1).value
  const sets=Math.ceil(track.images.length/size)
  if(sets===1&&!track.maleReplacements.length)return
  const row=document.createElement('label'),picker=document.createElement('select')
  row.textContent='投影片组'
  picker.style.width='68%'
  picker.dataset.projection=track.node
  picker.title=track.node
  for(let i=0;i<sets;i++){
    picker.add(new Option('第 '+(i+1)+' 组',String(i)))
    if(track.maleReplacements.some(r=>Math.floor(r.index/size)===i))
      picker.add(new Option('第 '+(i+1)+' 组 · 男主版本',i+'-male'))
  }
  picker.value=String(state.set)
  picker.onchange=()=>{
    state.set=parseInt(picker.value,10)
    state.male=picker.value.endsWith('-male')
  }
  row.append(picker)
  document.getElementById('areaLight').after(row)
}

export async function projectionMaterial(scene,track,name,def,tex,warn){
  const size=track.curve.at(-1).value
  if(!Number.isInteger(size)||size<1||track.imageSetNum*size>=track.images.length){
    warn('投影片组超出范围 '+track.node)
    return null
  }
  const [film,images,replacements]=await Promise.all([
    tex(def.map,false),Promise.all(track.images.map(ref=>tex(ref,true))),
    Promise.all(track.maleReplacements.map(r=>tex(r.image,true)))
  ])
  if(!film||images.some(t=>!t))return null
  const alternate=images.slice()
  track.maleReplacements.forEach((r,i)=>{if(replacements[i])alternate[r.index]=replacements[i]})
  const state={set:track.imageSetNum,male:false}
  const {floats:f,colors:c}=def
  if(!c?._DotST||!c._FrameColor||!(c._BaseColor?.[0]>0)||!(f?._LineSpeed>0)||
      !(f._DotSpeed>0)||!Number.isFinite(f._Saturation)){
    warn('缺少投影材质参数 '+name)
    return null
  }
  controls(track,state)
  const m=new T.MeshBasicMaterial({name,map:film,side:T.DoubleSide})
  m.userData.def=def
  m.userData.projection=state
  const u={
    pageA:{value:images[0]},pageB:{value:images[0]},pageMix:{value:0},elapsed:{value:0},
    dotST:{value:new T.Vector4().fromArray(c._DotST)},
    speeds:{value:new T.Vector2(f._LineSpeed,f._DotSpeed)},
    frameTint:{value:new T.Color().fromArray(c._FrameColor)},
    filmBase:{value:new T.Color().fromArray(c._BaseColor)},
    saturation:{value:f._Saturation}
  }
  m.onBeforeRender=()=>{
    const time=scene.userData.stageSeconds??0
    const {from,to,weight}=projectionFrame(track,time,state.set)
    const pages=state.male?alternate:images
    u.pageA.value=pages[from]
    u.pageB.value=pages[to]
    u.pageMix.value=weight
    u.elapsed.value=time
    state.page=weight<.5?from:to
  }
  // Eff_Film packs scratches, dust and the aperture into RGB. The colour
  // frames use sRGB decoding in hardware, so don't gamma-decode them again.
  m.customProgramCacheKey=()=>'stage-projection'
  m.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,u)
    shader.fragmentShader=`
      uniform sampler2D pageA,pageB;
      uniform vec4 dotST;
      uniform vec3 frameTint,filmBase;
      uniform vec2 speeds;
      uniform float pageMix,elapsed,saturation;
    `+shader.fragmentShader.replace('#include <map_fragment>',`
      vec2 uv=vMapUv;
      vec2 line=vec2(0.,floor(elapsed*speeds.x)/speeds.x);
      vec2 dust=dotST.zw*floor(elapsed*speeds.y);
      float grain=texture2D(map,uv+line).r*texture2D(map,uv*dotST.xy+dust).g;
      float aperture=texture2D(map,uv).b;
      vec3 image=mix(texture2D(pageA,uv).rgb,texture2D(pageB,uv).rgb,pageMix);
      float luma=dot(image,vec3(.2126,.7152,.0722));
      image=mix(luma*filmBase/filmBase.r,image,saturation);
      diffuseColor.rgb=frameTint*image*grain*aperture;
    `)
  }
  return m
}

// Use the prefab's existing transform. The empty beam mesh is a procedural
// volume, evaluated against the scene depth buffer by the shared HDR pass.
export function bindProjectionVolumes(scene,root,tracks){
  for(const {beam} of Object.values(tracks)){
    if(!beam)continue
    let node=root
    for(const part of beam.node.split('/'))node=node?.children.find(o=>o.name===part)
    if(!node)continue
    const volumes=scene.userData.projectionVolumes??=[]
    volumes.push({node,beam})
  }
}
