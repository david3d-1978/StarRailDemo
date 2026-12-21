import * as T from 'three'

// The colour and inverted-hull passes share the FBX skeleton and morph weights.
const vertexShader=`
#include <common>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
varying vec2 tex;
varying vec3 worldN, worldP;
#ifdef INK
  attribute vec3 hullNormal;
  uniform vec2 screen;
  uniform float stroke;
#endif

void main(){
  tex=uv;
  #include <skinbase_vertex>
  #include <beginnormal_vertex>
  #ifdef INK
    objectNormal=hullNormal;
  #endif
  #include <morphnormal_vertex>
  #include <skinnormal_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  vec3 viewN=normalize(normalMatrix*objectNormal);
  worldN=inverseTransformDirection(viewN,viewMatrix);
  worldP=(modelMatrix*vec4(transformed,1.)).xyz;
  vec4 viewP=viewMatrix*vec4(worldP,1.);
  gl_Position=projectionMatrix*viewP;
  #ifdef INK
    // Keep distant strokes legible. Push the shell back to suppress internal seams.
    float width=stroke*clamp(1.75/sqrt(max(0.1,-viewP.z)),.72,1.95);
    gl_Position.xy+=2.*width*viewN.xy*gl_Position.w/screen;
    gl_Position.z+=0.000022*gl_Position.w;
  #endif
}`

const fragmentShader=`
#include <common>
varying vec2 tex;
varying vec3 worldN,worldP;
uniform sampler2D baseMap, packedMap, warmRamp, coolRamp, fringe;
uniform vec3 keyLight, headOrigin, cheek, nose, characterLight;
uniform mat3 toHead;
uniform mat4 hairVP;
uniform vec3 ink[8], specColor[8];
uniform vec2 shine[8];
uniform float gloss, temperature, shadowStrength;

float edge(float t,float x,float softness){
  float w=max(softness,.64*fwidth(x));
  return smoothstep(t-w,t+w,x);
}
float hairOcclusion(){
  vec4 projected=hairVP*vec4(worldP,1.);
  vec3 p=.5*projected.xyz/projected.w+.5;
  float shade=0.;
  for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
    float depth=texture2D(fringe,p.xy+vec2(float(i),float(j))/512.).x;
    shade+=step(depth+.0018,p.z);
  }
  return shade/9.;
}
vec3 faceLighting(vec3 albedo){
  vec3 P=toHead*(worldP-headOrigin);
  vec3 L=toHead*keyLight;
  vec2 azimuth=normalize(L.xz+vec2(.0001));
  // Analytic cheek boundary in the moving head frame, independent of camera direction.
  float x=clamp(P.x/.076,-1.,1.);
  float y=(P.y-.044)/.081;
  float bridge=exp(-pow(abs(y+.19)*4.,2.));
  float ridge=bridge*exp(-abs(x)*10.);
  float cheekWidth=1.04-.19*smoothstep(.03,.37,-y)+.36*smoothstep(.44,.8,-y);
  float facing=azimuth.y+azimuth.x*x*(cheekWidth+ridge*5.)-.13*x*x-.16*y*y;
  float farSide=1.-edge(.045,facing,.044);
  float fringeShadow=hairOcclusion()*smoothstep(.031,.085,P.y);
  float jaw=(1.-smoothstep(-.023,-.003,P.y))*.56;
  float shadow=max(max(farSide,jaw),.96*fringeShadow);
  vec3 result=albedo*mix(vec3(1.015,.995,.99),cheek*vec3(.98,.96,1.),shadow*shadowStrength);
  // Keep eye and lip islands from the original atlas intact.
  float skin=smoothstep(.06,.22,albedo.g)*smoothstep(.09,.38,albedo.r);
  vec2 cheeks=vec2((abs(x)-.54)*4.,(y+.04)*8.);
  float blush=exp(-dot(cheeks,cheeks));
  result*=mix(vec3(1.),vec3(1.02,.82,.86),skin*blush);
  vec2 noseUV=vec2((tex.x-.5)*158.,(tex.y-.482)*125.);
  noseUV.x+=azimuth.x*(.41-.32*noseUV.y);
  result=mix(result,nose,(1.-smoothstep(.12,1.,length(noseUV)))*.31*shadowStrength);
  return result;
}
void main(){
  vec3 albedo=texture2D(baseMap,tex).rgb;
  vec4 mask=texture2D(packedMap,tex);
  int id=0;
  #ifdef BODY
    id=int(min(floor(mask.a*8.),7.));
  #endif
  #ifdef INK
    vec3 result=mix(ink[id],albedo*.26,.14);
  #else
    vec3 N=normalize(worldN)*(gl_FrontFacing?1.:-1.);
    vec3 V=normalize(cameraPosition-worldP);
    vec3 H=normalize(V+keyLight);
    float nl=dot(N,keyLight);
    float nv=max(dot(N,V),0.);
    #ifdef FACE
      vec3 result=faceLighting(albedo);
    #else
      // Green is the painted light bias, alpha selects one of eight two-row ramps.
      float bias=clamp((mask.g-.36)*1.85,-.68,.38);
      float field=nl+bias;
      float lit=edge(.08,field,.035);
      float halfTone=edge(-.48,field,.055);
      float u=mix(.09+.28*halfTone,1.,lit);
      vec2 rampUV=vec2(u,(float(id)+.5)/8.);
      vec3 tint=mix(texture2D(coolRamp,rampUV).rgb,texture2D(warmRamp,rampUV).rgb,temperature);
      float rim=pow(1.-nv,3.)*smoothstep(-.22,.56,nl);
      vec3 result=albedo*mix(vec3(1.),tint,shadowStrength);
      #ifdef HAIR
        vec3 P=toHead*(worldP-headOrigin);
        vec3 h=toHead*H;
        vec3 strandN=toHead*N;
        // Bend the glint around the crown and let the painted mask break up the band.
        float crown=P.y+.48*P.x*P.x+.20*P.z*P.z-.021*strandN.y;
        float band=abs(crown-(.093+.044*h.y+.016*dot(h.xz,strandN.xz)));
        float lobe=dot(strandN.xz,h.xz);
        float strand=clamp(.22+mask.b+.65*smoothstep(.48,.82,lobe),0.,1.);
        float glint=(1.-edge(.0045*strand,band,.0035))*strand*smoothstep(.16,.92,dot(N,H));
        float soft=pow(max(dot(H,N),0.),shine[0].x);
        float roots=smoothstep(-.035,.16,P.y);
        result*=mix(vec3(.97,.73,.96),vec3(1.02,.86,.98),roots);
        result*=mix(vec3(.90,.80,.97),vec3(1.),1.-(1.-lit)*shadowStrength);
        result+=gloss*specColor[0]*shine[0].y*(glint*.67+soft*.18+mask.b*.76)*(.36+.64*lit);
        result+=vec3(.44,.67,1.)*rim*.26;
      #else
        float spec=pow(max(dot(N,H),0.),shine[id].x);
        float specMask=mask.b*edge(.54,spec,.06)*lit;
        result+=specColor[id]*specMask*shine[id].y*.72;
        result+=mix(vec3(.46,.69,1.),vec3(1.,.84,.69),temperature)*rim*.21;
      #endif
    #endif
  #endif
  gl_FragColor=vec4(result*characterLight,1.);
  #include <colorspace_fragment>
}`

function smoothHull(geometry){
  if(geometry.hasAttribute('hullNormal'))return
  const {position,normal}=geometry.attributes
  const normals=new Map(),refs=[],v=new T.Vector3()
  for(let i=0;i<position.count;i++){
    const key=[position.getX(i),position.getY(i),position.getZ(i)].map(x=>Math.round(x*100000)).join(',')
    if(!normals.has(key))normals.set(key,new T.Vector3())
    const n=normals.get(key)
    n.add(v.fromBufferAttribute(normal,i))
    refs.push(n)
  }
  const values=new Float32Array(3*refs.length)
  refs.forEach((n,i)=>{
    if(n.lengthSq()<1e-9)n=v.fromBufferAttribute(normal,i)
    n.normalize().toArray(values,i*3)
  })
  geometry.setAttribute('hullNormal',new T.BufferAttribute(values,3))
}

function color(value,fallback){
  if(Array.isArray(value))return new T.Color().fromArray(value).convertSRGBToLinear()
  return value ? new T.Color(value.r,value.g,value.b).convertSRGBToLinear() : new T.Color(fallback)
}
const uniform=value=>({value})
const list=fn=>Array.from({length:8},(_,i)=>fn(i))

export function characterShader(model,meshes,renderer,scene,sun){
  if(!meshes.some(([o,m])=>[m].flat().some(x=>x.userData.toon)))return
  const head=model.getObjectByName('Head_M')||model
  const rest=head.getWorldQuaternion(new T.Quaternion())
  const inverse=new T.Quaternion()
  const camera=new T.OrthographicCamera(-.2,.2,.2,-.2,.04,1.04)
  camera.layers.set(4)
  const target=new T.WebGLRenderTarget(512,512,{depthTexture:new T.DepthTexture(512,512)})
  const depth=new T.MeshDepthMaterial({side:T.DoubleSide,colorWrite:false})
  const shared={
    characterLight:uniform(scene.userData.characterLight||new T.Color(0xffffff)),
    keyLight:uniform(new T.Vector3()),toHead:uniform(new T.Matrix3()),headOrigin:uniform(new T.Vector3()),
    hairVP:uniform(new T.Matrix4()),fringe:uniform(target.depthTexture),screen:uniform(new T.Vector2()),
    temperature:uniform(.62),gloss:uniform(1),shadowStrength:uniform(1)
  }
  const shells=[]
  function make(m,outline){
    const {kind,maps,colors,floats}=m.userData.toon
    const [packedMap,warmRamp,coolRamp]=maps
    const ink=list(i=>color(colors['_OutlineColor'+i]||colors._OutlineColor,0x412b50))
    const specColor=list(i=>color(colors['_SpecularColor'+i],0xffffff))
    const shine=list(i=>new T.Vector2(floats['_SpecularShininess'+i]||10,floats['_SpecularIntensity'+i]??1))
    const width=(kind==='face' ? .73 : kind==='hair' ? .95 : .91)*(floats._OutlineWidth||.04)/.04
    return new T.ShaderMaterial({
      name:m.name+(outline?'_outline':'_toon'),side:outline?T.BackSide:m.side,
      defines:{[kind.toUpperCase()]:1,...(outline?{INK:1}:{})},
      vertexShader,fragmentShader,
      uniforms:{...shared,baseMap:uniform(m.map),packedMap:uniform(packedMap||null),
        warmRamp:uniform(warmRamp||null),coolRamp:uniform(coolRamp||null),
        ink:uniform(ink),specColor:uniform(specColor),shine:uniform(shine),stroke:uniform(width),
        cheek:uniform(color(colors._ShadowColor,0xffdcdd)),
        nose:uniform(color(colors._NoseLineColor,0xd77671))}
    })
  }
  for(const row of meshes){
    const [mesh,base]=row
    const visible=[base].flat().filter(m=>m.visible)
    if(!visible.length||!visible.every(m=>m.userData.toon))continue
    const pass=ink=>Array.isArray(base)?base.map(m=>m.visible?make(m,ink):m):make(base,ink)
    row[2]=pass(false)
    if(visible.some(m=>m.userData.toon.kind==='hair'))mesh.layers.enable(4)
    smoothHull(mesh.geometry)
    const shell=mesh.isSkinnedMesh?new T.SkinnedMesh(mesh.geometry,pass(true)):new T.Mesh(mesh.geometry,pass(true))
    if(mesh.isSkinnedMesh)shell.bind(mesh.skeleton,mesh.bindMatrix)
    shell.morphTargetInfluences=mesh.morphTargetInfluences
    shell.renderOrder=2
    shell.frustumCulled=false
    shell.visible=false
    mesh.add(shell)
    shells.push(shell)
  }
  const frame=new T.Matrix4(),offset=new T.Vector3()
  return function render(settings){
    for(const shell of shells)shell.visible=settings.enabled&&settings.outline
    if(!settings.enabled)return
    shared.temperature.value=settings.temperature
    shared.gloss.value=settings.gloss
    shared.shadowStrength.value=settings.shadow
    renderer.getSize(shared.screen.value)
    const light=shared.keyLight.value
    if(scene.userData.characterKey)light.copy(scene.userData.characterKey)
    else light.copy(sun.position).sub(sun.target.position).normalize()
    const origin=head.getWorldPosition(shared.headOrigin.value)
    head.getWorldQuaternion(inverse).invert().premultiply(rest)
    shared.toHead.value.setFromMatrix4(frame.makeRotationFromQuaternion(inverse))
    // Render just the animated bangs from the key light, independent of the ground shadow.
    offset.set(0,.06,0).applyQuaternion(inverse.invert()).add(origin)
    camera.position.copy(offset).addScaledVector(light,.52)
    camera.lookAt(offset)
    camera.updateMatrixWorld()
    shared.hairVP.value.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
    const previous=renderer.getRenderTarget(),auto=renderer.shadowMap.autoUpdate,override=scene.overrideMaterial
    try{
      renderer.shadowMap.autoUpdate=false
      scene.overrideMaterial=depth
      renderer.setRenderTarget(target)
      renderer.render(scene,camera)
    }finally{
      scene.overrideMaterial=override
      renderer.setRenderTarget(previous)
      renderer.shadowMap.autoUpdate=auto
    }
  }
}
