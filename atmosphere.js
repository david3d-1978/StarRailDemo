import * as T from 'three'
import {museumPost} from './post.js'
import {isOutdoor,stagePhase} from './stage-effects.js'

// Keep the old, hand-tuned looks available for comparison.
const presets={
  blue:{sky:0xa1c1ff,ground:0x515b94,ambient:1.18,key:0xb7d8ff,power:1.48,
    fog:0x324874,density:.016,environment:.34,lamp:17,bloom:.33,reflection:.26,cool:.85},
  day:{sky:0xfff6ed,ground:0x9da1c4,ambient:1.52,key:0xffdfae,power:2.08,
    fog:0xb1a7ad,density:.013,environment:.38,lamp:12,bloom:.26,reflection:.21,cool:.14},
  neutral:{sky:0xfffaff,ground:0xb6bcff,ambient:1.65,key:0xffead0,power:2.4,
    fog:0x7086a1,density:.012,environment:.42,lamp:0,bloom:0,reflection:.17,cool:0}
}
const vertexShader=`
varying vec2 coord;
void main(){coord=uv;gl_Position=vec4(position.xy,0.,1.);}`
const blurShader=`
uniform sampler2D inputMap;
uniform vec2 stepUV;
uniform bool extract;
varying vec2 coord;
vec3 fetchGlow(vec2 p){
  vec3 rgb=texture2D(inputMap,p).rgb;
  float luminance=dot(rgb,vec3(.213,.715,.072));
  return extract?min(rgb,vec3(6.))*smoothstep(.74,1.55,luminance):rgb;
}
void main(){
  vec3 sum=fetchGlow(coord)*.227027;
  sum+=.316216*(fetchGlow(coord+stepUV*1.384615)+fetchGlow(coord-stepUV*1.384615));
  sum+=.070270*(fetchGlow(coord+stepUV*3.230769)+fetchGlow(coord-stepUV*3.230769));
  gl_FragColor=vec4(sum,1.);
}`
const finishShader=`
uniform sampler2D source, glow;
uniform float strength,cool,exposure;
varying vec2 coord;
void main(){
  vec3 c=texture2D(source,coord).rgb*exp2(exposure);
  if(strength>0.)c+=texture2D(glow,coord).rgb*strength;
  float lum=dot(c,vec3(.213,.715,.072));
  float shadows=1.-smoothstep(.015,.50,lum);
  c=mix(vec3(lum),c,1.045);
  c=c*mix(vec3(1.04,.995,.96),vec3(.76,.91,1.12),cool*shadows);
  c+=vec3(.002,.004,.012)*cool*shadows;
  vec2 v=coord-.5;
  c*=1.0-.19*smoothstep(.09,.53,dot(v,v));
  // Compress highlights only. Preserve the cel-shaded midtones.
  vec3 over=max(c-.79,0.);
  c=min(c,vec3(.79))+.21*(1.-exp(-over/.21));
  gl_FragColor=vec4(max(c,vec3(0.)),1.);
  #include <colorspace_fragment>
}`

function postprocess(renderer){
  const hdr=renderer.extensions.has('EXT_color_buffer_float')
  const type=hdr?T.HalfFloatType:T.UnsignedByteType
  const source=new T.WebGLRenderTarget(1,1,{type,samples:Math.min(2,renderer.capabilities.maxSamples)})
  const ping=new T.WebGLRenderTarget(1,1,{type,depthBuffer:false})
  const pong=ping.clone()
  const size=new T.Vector2(),camera=new T.OrthographicCamera(-1,1,1,-1,0,1)
  const material=(fragmentShader,values)=>new T.ShaderMaterial({
    fragmentShader,vertexShader,depthTest:false,depthWrite:false,
    uniforms:Object.fromEntries(Object.entries(values).map(([name,value])=>[name,{value}]))
  })
  const blur=material(blurShader,{inputMap:null,stepUV:new T.Vector2(),extract:false})
  const finish=material(finishShader,{source:source.texture,glow:pong.texture,strength:0,cool:0,exposure:0})
  const quad=new T.Mesh(new T.PlaneGeometry(2,2),finish)
  quad.frustumCulled=false
  function pass(target,input,horizontal,scale,extract){
    blur.uniforms.stepUV.value.set(horizontal?scale/target.width:0,horizontal?0:scale/target.height)
    blur.uniforms.inputMap.value=input.texture
    blur.uniforms.extract.value=extract
    renderer.setRenderTarget(target)
    renderer.render(quad,camera)
  }
  return (scene,view,strength,cool,exposure=0)=>{
    renderer.getDrawingBufferSize(size)
    source.setSize(size.x,size.y)
    const w=Math.max(1,size.x>>2),h=Math.max(1,size.y>>2)
    ping.setSize(w,h)
    pong.setSize(w,h)
    renderer.setRenderTarget(source)
    renderer.render(scene,view)
    if(strength>0){
      quad.material=blur
      pass(ping,source,true,1,true)
      pass(pong,ping,false,1,false)
      pass(ping,pong,true,2,false)
      pass(pong,ping,false,2,false)
    }
    quad.material=finish
    finish.uniforms.strength.value=strength
    finish.uniforms.cool.value=cool
    finish.uniforms.exposure.value=exposure
    renderer.setRenderTarget(null)
    renderer.render(quad,camera)
  }
}

function sample(keys,t){
  const index=keys.findIndex(k=>k[0]>=t)
  const end=keys[index<0?keys.length-1:index]
  const start=index>0?keys[index-1]:end
  const u=start[0]===end[0]?0:(t-start[0])/(end[0]-start[0])
  return new T.Color().fromArray(start,1).lerp(new T.Color().fromArray(end,1),u)
}

// Unity's forward ray is +Z, while the shader expects a vector toward
// the source. Mirror X in the same basis as the exported skeleton.
function direction([pitch,yaw]){
  const x=T.MathUtils.degToRad(pitch),y=T.MathUtils.degToRad(yaw)
  return new T.Vector3(Math.sin(y)*Math.cos(x),Math.sin(x),-Math.cos(y)*Math.cos(x)).normalize()
}

// Fade both at the distance limit and at the first excluded fixture. An
// equal-distance swap then replaces a dark light instead of a bright one.
// Inputs are squared metres, or normalized by range for indoor emitters.
function lampWeight(d,limit){
  const distanceFade=T.MathUtils.smoothstep(d,225,900)
  const budgetFade=limit>0&&Number.isFinite(limit)?T.MathUtils.smoothstep(d,limit*.65,limit):0
  return (1-distanceFade)*(1-budgetFade)
}
const lightBudget=10

// The profile selects the environment. Instance count only affects batching.
export function stageLighting(renderer,scene,sun,profiles=[]){
  if(!profiles.length)return null
  const u=scene.userData.roomUniforms
  const hemi=scene.children.find(o=>o.isHemisphereLight)
  const character=scene.userData.characterLight=new T.Color()
  const look={}
  const layout=scene.getObjectByName('srd_layout')??scene
  const needsFill=({b,v,f})=>b.InDoor&&v.SceneLightColor.every(c=>c===0)&&f.AmbientIntensity<1
  const hasIndirect=profiles.some(needsFill)
  const casters=[]
  if(hasIndirect)layout.traverse(o=>{if(o.isMesh&&o.castShadow)casters.push(o)})
  const $=id=>document.getElementById(id)
  const selector=$('timeOfDay')
  const comparison=profiles.length===1&&isOutdoor(profiles[0])&&stagePhase(profiles[0])==='night'
  const lightInput=$('light'),manualLight=lightInput.oninput,originalAngle=lightInput.value
  let profile,grid,exposure
  function apply(next){
    profile=next
    const {f,v,b,g}=next
    const outdoors=isOutdoor(next)
    const phase=stagePhase(next)
    const night=phase==='night'
    const weight=T.MathUtils.clamp(f.EmissionWeight??(night?1:0),0,1)
    const daylight=night?0:1
    const indirect=needsFill(next)
    grid=scene.userData.lightGrids?.get(phase)
    if(u.lightCells){
      u.lightCells.value=grid?.texture||null
      u.cellSize.value=grid?.step||1
      if(grid)u.cellBounds.value.copy(grid.bounds)
      else u.cellBounds.value.setScalar(0)
    }
    u.outdoor.value=Number(outdoors)
    u.skyLightDir.value.copy(direction(v.SceneLightDir))
    u.indoorFill.value=Number(indirect)
    u.nightWeight.value=outdoors?weight:Math.max(.5,.48+.52*(f.EmissionWeight??1))
    u.snowTint.value.set(0xffffff)
    if(v.SnowSSSColor)u.snowTint.value.fromArray(v.SnowSSSColor)

    const span=outdoors&&f.VSM_CSMShadowDistance>0?Math.min(f.VSM_CSMShadowDistance,100):36
    const radius=span/2
    scene.userData.shadowRange=radius
    sun.shadow.bias=outdoors?-.00018:0
    Object.assign(sun.shadow.camera,{left:-radius,right:radius,top:radius,bottom:-radius,far:outdoors?Math.max(90,span*2):500})
    sun.shadow.camera.updateProjectionMatrix()
    const fill=sample(g.AmbientColor,.5)
    hemi.color.copy(sample(g.AmbientColor,0)).lerp(fill,.32)
    hemi.groundColor.copy(sample(g.AmbientColor,1)).lerp(fill,.22)
    hemi.intensity=Math.PI*(outdoors?1:.63)*f.AmbientIntensity
    scene.environmentIntensity=.19*(f.GlobalReflectionCubeIntensity??1)
    scene.fog.density=0
    sun.position.copy(direction(v.SceneLightDir)).multiplyScalar(outdoors?Math.max(45,span):25).add(sun.target.position)
    sun.color.fromArray(v.SceneLightColor)
    sun.intensity=Math.PI*f.SceneLightIntensity
    sun.castShadow=b.EnableMainLightShadow!==false&&sun.color.getHex()!==0
    sun.shadow.intensity=f.ShadowStrength??1
    u.surfaceScale.value.set(f.DiffuseScale??1,f.SpecScale??1)
    const fog=b.ENABLE_FOG!==false
    u.distanceMist.value.set(f.FogNear,f.FogFar-f.FogNear,fog?f.FogDensity:0,1)
    const near=f.HeightFogFogNear??0
    u.verticalMist.value.set(near,Math.max(1,(f.HeightFogFogFar??100)-near),outdoors&&fog?f.HeightFogDensity??0:0,0)
    u.mistHeight.value.set(f.HeightFogBaseHeight??0,f.HeightFogRange||1)
    if(g.FogColor)u.upperMist.value.copy(sample(g.FogColor,.5))
    else u.upperMist.value.fromArray(v.FogColor)
    if(g.HeightFogColor)u.lowerMist.value.copy(sample(g.HeightFogColor,.5))
    else u.lowerMist.value.fromArray(v.HeightFogColor||v.FogColor||[0,0,0])
    scene.background.copy(outdoors?u.upperMist.value:fill)
    character.fromArray(v.MainLightColor).multiplyScalar(f.MainLightIntensity)
    scene.userData.characterKey=direction(v.MainLightDir)
    look.exposure=f.Exposure??0
    look.skyRamp=null
    look.sat=weight>.5?1.15:1.65
    look.contrast=weight>.5?1.18:1.30
    look.warm=weight>.5?.3:1
    look.cool=indirect ? .09 : .55
    look.occlusion=indirect?2.2:1.65
    look.reflection=indirect ? .12*(f.SSRIntensity??0) : 0
    if(outdoors){
      if(g.GradientColor){
        look.skyRamp={
          sun:direction(v.SceneLightDir),
          zenith:sample(g.GradientColor,0).multiplyScalar(f.AsExposure??1),
          horizon:sample(g.GradientColor,.6).lerp(u.upperMist.value,.65),
          scattering:f.AsMieAnisotropyFactor??0
        }
        if(daylight){
          look.skyRamp.horizon.multiply(new T.Color(.82,.96,1.4))
          look.skyRamp.zenith.multiply(new T.Color(1,1.15,1.6))
        }
      }
      if(v.SnowSSSColor)u.snowTint.value.multiply(new T.Color(.92,.99,1.12))
      u.distanceMist.value.z*=1+.25*daylight
      u.verticalMist.value.z*=1-.35*daylight
      hemi.intensity*=1-.19*daylight
      if(v.ShadowColor){
        const tint=new T.Color().fromArray(v.ShadowColor)
        hemi.color.lerp(tint,.23)
        hemi.groundColor.lerp(tint,.38)
      }
      // The room probe is a fallback, even when no sky gradient is available.
      scene.environmentIntensity*=f.RefProbeBlendWeight??.17
      sun.intensity*=1+.46*daylight
      if(daylight)sun.color.multiply(new T.Color(1.06,1,.99))
      character.multiplyScalar(.68)
      look.sat=1.12
      look.contrast=1.02
      look.cool=.3
      look.warm=.32*daylight
      look.exposure+=.08*daylight
      look.occlusion=1.05
    }else{
      sun.color.multiply(new T.Color(1.10,.97,.82))
    }
    exposure=look.exposure
    for(const mesh of casters)mesh.castShadow=!indirect
    if(indirect){
      const white=new T.Color().fromArray(v.MainLightColor)
      hemi.color.lerp(white,.65).multiply(new T.Color(1.07,1,.93))
      hemi.groundColor.lerp(white,.66)
      hemi.intensity=Math.PI*f.AmbientIntensity*.54
      scene.environmentIntensity*=f.RefProbeBlendWeight??1
      scene.userData.characterLight.multiply(fill.clone().lerp(white,.66))
      u.upperMist.value.convertSRGBToLinear()
      look.sat=1.02
      look.contrast=1.035
      look.warm=.28
      // Reuse the unlit directional light for the actor's shadow map.
      sun.position.copy(scene.userData.characterKey)
      sun.position.x*=.35
      sun.position.normalize().multiplyScalar(25).add(sun.target.position)
      sun.castShadow=true
    }
    document.getElementById('areaLight').title=profile.file
  }
  if(profiles.length>1){
    document.getElementById('timePicker').hidden=false
    for(const item of profiles)selector.add(new Option(item.label,item.id))
    const requested=new URLSearchParams(location.search).get('time')
    if(profiles.some(p=>p.id===requested))selector.value=requested
    selector.onchange=()=>apply(profiles.find(p=>p.id===selector.value))
  }
  apply(profiles.find(p=>p.id===selector.value)||profiles[0])
  // Preserve the direct-render comparison controls for single night profiles.
  // Switching back re-applies the same profile as the ordinary time selector.
  if(comparison){
    $('arenaEnvironment').hidden=false
    $('arenaEnvironment').title=profile.file
    lightInput.oninput=()=>{
      const key=scene.userData.characterKey
      if(!key)return manualLight()
      const a=Number(lightInput.value),radius=Math.hypot(key.x,key.z)
      key.set(radius*Math.cos(a),key.y,radius*Math.sin(a))
    }
    const toggle=()=>{
      const on=$('arenaNight').checked
      $('arenaEV').disabled=$('arenaBloom').disabled=!on
      if(on){
        apply(profile)
        const key=scene.userData.characterKey
        lightInput.value=Math.atan2(key.z,key.x)
      }else{
        scene.userData.characterKey=null
        lightInput.value=originalAngle
        manualLight()
        sun.color.set(0xffead0)
        sun.intensity=2.4
        hemi.color.set(0xfffaff)
        hemi.groundColor.set(0xb6bcff)
        hemi.intensity=1.65
        character.set(0xffffff)
        scene.fog.color.set(0x7086a1)
        scene.fog.density=.012
        scene.environmentIntensity=.42
        u.outdoor.value=u.nightWeight.value=u.distanceMist.value.w=0
        u.surfaceScale.value.set(1,1)
        u.cellBounds?.value.setScalar(0)
      }
    }
    $('arenaNight').onchange=toggle
    toggle()
  }
  const fixtures=[]
  for(const prop of layout.children){
    const id=prop.userData.layoutAsset
    const spot=/spotlight/i.test(id)
    if(!/lamp|droplight|chandelier/i.test(id)&&!(hasIndirect&&spot))continue
    if(hasIndirect&&/chain/i.test(id))continue
    const box=new T.Box3().setFromObject(prop)
    if(box.isEmpty())continue
    const p=box.getCenter(new T.Vector3())
    const high=/droplight|chandelier/i.test(id)
    p.y=high||spot?box.min.y-.12:box.max.y-.04
    if(!hasIndirect){
      fixtures.push({p,high,d:0,order:fixtures.length})
      continue
    }
    // Use the emitter's footprint rather than a fixed room position. Power
    // scales with area to compensate for inverse-square attenuation.
    const span=Math.max(box.max.x-box.min.x,box.max.z-box.min.z)
    const range=high?Math.max(16,span*4.8):spot?14:9
    const def=prop.getObjectsByProperty('isMesh',true)
      .flatMap(o=>o.material).find(m=>m.userData.def?.colors)?.userData.def
    const emission=spot?def?.colors._EmissionColorNight:def?.colors._EmissionColor
    const color=new T.Color(0xffcf8e)
    if(emission)color.fromArray(emission).convertSRGBToLinear()
    if(!spot)color.multiply(new T.Color(1,.78,.48))
    const gain=T.MathUtils.clamp(def?.floats?._EmissionIntensity??2,1,3)
    const power=high?span*span*gain*2.35:spot?40:gain*4
    fixtures.push({p,high,spot,range,power,color,d:0,order:fixtures.length})
  }
  const pool=fixtures.slice(0,hasIndirect?18:lightBudget).map(()=>{
    const light=new T.PointLight(0xffcf8e,0,9,2)
    scene.add(light)
    return light
  })
  const shadow=contactShadow(scene)
  const finish=museumPost(renderer,null)
  return {render(view){
    const directMode=comparison&&!$('arenaNight').checked
    shadow.visible=!directMode
    if(directMode){
      for(const light of pool)light.visible=false
      return renderer.render(scene,view)
    }
    look.exposure=exposure+(comparison?Number($('arenaEV').value):0)
    shadow.position.copy(sun.target.position).y+=.026
    const indoor=u.indoorFill.value>0
    let direct=0
    for(const x of fixtures){
      x.d=x.p.distanceToSquared(sun.target.position)
      if(indoor){
        if(x.high)direct=Math.max(direct,x.power/Math.max(1,x.d))
        x.d*=100/(x.range*x.range)
      }
      else if(x.spot)x.d=Infinity
    }
    if(indoor)sun.shadow.intensity=(profile.f.ShadowStrength??1)*T.MathUtils.smoothstep(direct,.12,2.4)
    fixtures.sort((a,b)=>a.d-b.d||a.order-b.order)
    const active=grid?0:indoor?pool.length:Math.min(pool.length,lightBudget)
    const limit=fixtures[active]?.d
    pool.forEach((light,i)=>{
      const x=fixtures[i]
      light.position.copy(x.p)
      light.distance=indoor?x.range:x.high?18:7
      if(indoor)light.color.copy(x.color)
      else light.color.setHex(0xffcf8e)
      const power=indoor?x.power:x.high?17:u.outdoor.value?12:4.5
      light.intensity=power*lampWeight(x.d,limit)*(u.outdoor.value?u.nightWeight.value:1)
      light.visible=i<active
    })
    const bloom=comparison?Number($('arenaBloom').value):indoor?.34:.23
    finish(scene,view,look,profile,'ssr',bloom,look.reflection,1)
  }}
}

function contactShadow(scene){
  const shadow=new T.Mesh(new T.PlaneGeometry(1.24,.82),new T.ShaderMaterial({
    transparent:true,depthWrite:false,
    vertexShader:'varying vec2 tex;void main(){tex=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:'varying vec2 tex;void main(){vec2 d=tex-.5;gl_FragColor=vec4(.004,.007,.018,.61*exp(-dot(d,d)*19.));}'
  }))
  shadow.rotation.x=-Math.PI/2
  shadow.renderOrder=3
  scene.add(shadow)
  return shadow
}

export function museumLighting(renderer,scene,sun,icon,profiles=[]){
  const $=id=>document.getElementById(id)
  $('environment').hidden=false
  if(icon){
    $('museumIcon').src=icon.url
    $('museumIcon').hidden=false
  }
  const hemi=scene.children.find(o=>o.isHemisphereLight)
  const reflector=scene.getObjectByName('MarbleReflection')
  const character=scene.userData.characterLight=new T.Color()
  const uniforms=scene.userData.roomUniforms
  const shadow=contactShadow(scene)
  const select=$('lighting')
  for(const profile of [...profiles].reverse()){
    const option=new Option(profile.label,profile.id)
    option.title=profile.file
    select.prepend(option)
  }
  select.value=profiles.some(p=>p.id==='museum')?'museum':'blue'
  const lamps=[]
  for(const z of [2,19.8])for(const x of [-3.8,3.8]){
    const light=new T.PointLight(0xffca83,0,8.8,2)
    light.position.set(x,4.75,z)
    lamps.push(light)
    scene.add(light)
  }
  const enhanced=museumPost(renderer,reflector)
  let classic
  let preset,profile,profileAngle
  const manualDirection=$('light').oninput
  let previousAngle=$('light').value
  $('light').oninput=()=>{
    if(!profile)return manualDirection()
    const key=scene.userData.characterKey.copy(direction(profile.v.MainLightDir))
    // A range input rounds to 0.01 rad. Restore the exact vector at its initial tick.
    if($('light').value===profileAngle)return
    const angle=Number($('light').value),radius=Math.hypot(key.x,key.z)
    key.set(radius*Math.cos(angle),key.y,radius*Math.sin(angle))
  }
  function reflection(){
    const value=Number($('reflection').value)
    const mode=$('pipeline').value
    const original=mode==='classic'||preset===presets.neutral
    $('pipeline').disabled=preset===presets.neutral
    if(reflector){
      reflector.visible=value>0&&(original||mode!=='ssr')
      reflector.material.colorWrite=original
      reflector.material.uniforms.reflectivity.value=value
    }
    $('grading').disabled=original
  }
  function apply(){
    if(!profile)previousAngle=$('light').value
    profile=profiles.find(p=>p.id===select.value)
    $('profileSource').textContent=profile?'· 导出 V2':'· 手调预设'
    $('profileSource').title=profile?.file||''
    if(profile){
      const {f,v,b,g}=profile
      // A hemisphere approximation to the exported ambient colour ramp.
      const sky=sample(g.AmbientColor,.5),ground=sample(g.AmbientColor,.1)
      // Prefer a fixed colour when specified. Some profiles only supply a ramp.
      const fogColor=(name,fallback)=>(v[name]?new T.Color().fromArray(v[name]):
        g[name]?sample(g[name],.5):new T.Color().fromArray(fallback)).convertSRGBToLinear()
      const fog=fogColor('FogColor',[0,0,0])
      const ref=(f.GlobalReflectionCubeIntensity??1)
      preset={sky,ground,ambient:Math.PI*f.AmbientIntensity,
        key:new T.Color().fromArray(v.SceneLightColor),power:Math.PI*f.SceneLightIntensity,
        fog,density:0,environment:.66*ref*(f.RefProbeBlendWeight??.5),
        lamp:b.InDoor?18:7,bloom:.30,reflection:.25*(f.SSRIntensity??0),cool:b.InDoor ? .46 : .25,
        exposure:f.Exposure??0}
      const fogOn=b.ENABLE_FOG!==false
      uniforms.distanceMist.value.set(f.FogNear,f.FogFar-f.FogNear,fogOn?f.FogDensity:0,1)
      const near=f.HeightFogFogNear??0
      uniforms.verticalMist.value.set(near,Math.max(.001,(f.HeightFogFogFar??100)-near),
        fogOn?f.HeightFogDensity??0:0,0)
      uniforms.mistHeight.value.set(f.HeightFogBaseHeight??0,f.HeightFogRange||1)
      uniforms.upperMist.value.copy(fog)
      uniforms.lowerMist.value.copy(fogColor('HeightFogColor',[0,0,0]))
      uniforms.surfaceScale.value.set(f.DiffuseScale??1,f.SpecScale??1)
      scene.userData.characterKey=direction(v.MainLightDir)
      const {x,z}=scene.userData.characterKey
      $('light').value=Math.atan2(z,x)
      profileAngle=$('light').value
      sun.position.copy(direction(v.SceneLightDir)).multiplyScalar(16).add(sun.target.position)
      sun.castShadow=b.EnableMainLightShadow!==false
      sun.shadow.intensity=f.ShadowStrength??1
      character.fromArray(v.MainLightColor).multiplyScalar(f.MainLightIntensity)
      character.multiply(sky.clone().lerp(new T.Color(0xffffff),.64))
    }else{
      preset=presets[select.value]
      uniforms.distanceMist.value.w=0
      uniforms.surfaceScale.value.set(1,1)
      scene.userData.characterKey=null
      $('light').value=previousAngle
      manualDirection()
      sun.castShadow=true
      sun.shadow.intensity=1
    }
    shadow.visible=!sun.castShadow
    scene.userData.lampMaterial.color.setRGB(3.8,2.5,1.12).multiplyScalar(profile?.f.EmissionWeight??1)
    hemi.color.set(preset.sky)
    hemi.groundColor.set(preset.ground)
    hemi.intensity=preset.ambient
    sun.color.set(preset.key)
    sun.intensity=preset.power
    scene.environmentIntensity=preset.environment
    scene.fog.color.set(preset.fog)
    scene.fog.density=preset.density
    if(preset===presets.blue)character.setRGB(.74,.81,.98)
    else if(preset===presets.day)character.setRGB(1,.95,.90)
    else if(!profile)character.setRGB(1,1,1)
    for(const l of lamps)l.intensity=preset.lamp
    $('bloom').value=preset.bloom
    $('reflection').value=preset.reflection
    reflection()
  }
  $('lighting').onchange=apply
  $('pipeline').onchange=reflection
  $('reflection').oninput=reflection
  apply()
  return {render(view){
    shadow.position.copy(sun.target.position).y+=.022
    const strength=Number($('bloom').value)
    if(preset===presets.neutral&&!strength)renderer.render(scene,view)
    else if($('pipeline').value==='classic'||preset===presets.neutral){
      classic??=postprocess(renderer)
      classic(scene,view,strength,preset.cool,preset.exposure)
    }else enhanced(scene,view,preset,profile,$('pipeline').value,strength,Number($('reflection').value),Number($('grading').value))
  }}
}
