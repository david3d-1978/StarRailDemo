import * as T from 'three'

const vertexShader=`
varying vec2 coord;
void main(){coord=uv;gl_Position=vec4(position.xy,0.,1.);}`

// Positive eye depth. Interpolate its reciprocal along a projected line so
// the hit test stays accurate at the far end of a shallow floor reflection.
const trace=`
varying vec2 coord;
uniform sampler2D source, depths, mirror;
uniform mat4 proj;
uniform vec3 up;
uniform float eyeY,bias,probe;
uniform bool useSSR,usePlane;
uniform vec2 pixel;
float depthAt(vec2 uv){
  return proj[3][2]/(texture2D(depths,uv).r*2.-1.+proj[2][2]);
}
vec2 project(vec3 p){
  return .5-.5*p.xy*vec2(proj[0][0],proj[1][1])/p.z;
}
vec4 march(vec3 start,vec3 ray){
  float d=-start.z;
  vec3 end=start+ray*min(38.,ray.z>.001?(d-.06)/ray.z:38.);
  vec2 delta=project(end)-coord;
  // Clip the projected line to the viewport.
  vec2 edge=mix(coord,1.-coord,step(vec2(0.),delta))/max(abs(delta),vec2(.00001));
  float limit=min(1.,min(edge.x,edge.y));
  float span=length(delta*limit/pixel);
  if(span<1.5)return vec4(0.);
  float n=clamp(ceil(span/6.),6.,42.);
  float lo=0.,hi=0.;
  for(int i=1;i<=42;i++){
    if(float(i)>n)break;
    hi=limit*float(i)/n;
    float z=1./mix(1./d,-1./end.z,hi);
    vec2 p=coord+delta*hi;
    if(z>depthAt(p)+.012){
      for(int j=0;j<5;j++){
        float t=(lo+hi)*.5;
        float diff=1./mix(1./d,-1./end.z,t)-depthAt(coord+delta*t);
        if(diff>.012)hi=t;
        else lo=t;
      }
      p=coord+delta*hi;
      z=1./mix(1./d,-1./end.z,hi);
      float error=z-depthAt(p);
      float trust=1.-smoothstep(.075+z*.006,.21+z*.024,error);
      vec2 border=min(p,1.-p);
      trust*=smoothstep(.003,.065,min(border.x,border.y));
      vec3 hit=vec3((2.*p-1.)*z/vec2(proj[0][0],proj[1][1]),-z);
      trust*=1.-smoothstep(23.,38.,distance(start,hit));
      // Stabilise subpixel light strips without smearing a foreground edge.
      vec2 dy=vec2(0.,pixel.y*1.15);
      vec3 rgb=.5*texture2D(source,p).rgb+.25*(texture2D(source,p+dy).rgb+texture2D(source,p-dy).rgb);
      return vec4(rgb,trust);
    }
    lo=hi;
  }
  return vec4(0.);
}
void main(){
  gl_FragColor=vec4(0.);
  float mask=texture2D(source,coord).a;
  if(mask>.69||mask<.09)return;
  float z=depthAt(coord);
  vec3 pos=z*vec3((coord*2.-1.)/vec2(proj[0][0],proj[1][1]),-1.);
  float y=eyeY+dot(up,pos);
  vec3 dir=normalize(pos);
  float facing=-dot(dir,up);
  if(facing<=0.)return;
  float rough=clamp((mask-.1)/.55+bias,0.,1.);
  vec4 hit=vec4(0.);
  if(useSSR)hit=march(pos+up*.012,reflect(dir,up));
  // The mirror camera reverses horizontal screen coordinates. Its projection
  // is only valid on the main slab, never on the lower entrance or carpets.
  float fill=0.;
  vec3 fallback=vec3(0.);
  if(usePlane&&abs(y-.67)<.025){
    fallback=texture2D(mirror,vec2(1.-coord.x,coord.y)).rgb;
    fill=useSSR?clamp(probe,0.,1.):1.;
  }
  float weight=hit.a+(1.-hit.a)*fill;
  vec3 rgb=hit.rgb*hit.a+fallback*(1.-hit.a)*fill;
  float fresnel=.47+.71*pow(1.-facing,2.);
  float gain=fresnel*(1.-.85*rough*rough);
  gl_FragColor=vec4(min(rgb,vec3(2.8)*weight),weight)*gain;
}`

// Downsample in linear HDR. The first stage uses a soft knee to keep
// fine highlights stable while the camera moves.
const reduce=`
varying vec2 coord;
uniform sampler2D inputMap;
uniform vec2 stepUV;
uniform bool extract;
uniform float ev;
vec3 tap(vec2 d){
  vec3 c=texture2D(inputMap,coord+d*stepUV).rgb;
  if(!extract)return c;
  c=min(c*ev,vec3(7.));
  float peak=max(max(c.r,c.g),c.b);
  float knee=clamp(peak-.50,0.,.88);
  return c*max(peak-.94,knee*knee/1.76)/max(.001,peak);
}
void main(){
  vec3 color=tap(vec2(-1.,-1.))+tap(vec2(1.,-1.))+tap(vec2(-1.,1.))+tap(vec2(1.,1.));
  gl_FragColor=vec4(color*.25,1.);
}`

const composite=`
varying vec2 coord;
uniform sampler2D source, reflections, bloom0,bloom1,bloom2,bloom3,bloom4;
uniform vec2 pixel;
uniform vec3 levels,shadowTint,highTint;
uniform float ev,cool,grade,strength,reflection,bias,sat,contrast,warm;
uniform sampler2D surfaceDepth;
uniform mat4 projection;
uniform float occlusion;
uniform bool gradientSky;
uniform float scattering;
uniform mat4 skyWorld;
uniform vec3 skySun,zenith,horizon;
uniform sampler2D wisp;
uniform vec2 wispParams;
vec3 viewPosition(vec2 uv){
  float z=projection[3][2]/(texture2D(surfaceDepth,uv).x*2.-1.+projection[2][2]);
  return z*vec3((2.*uv-1.)/vec2(projection[0][0],projection[1][1]),-1.);
}
#ifdef BEAM_COUNT
struct Beam {
  vec3 origin,axis,color;
  vec4 cone;
  float depthBlend,fresnel,exponent;
};
uniform Beam beams[BEAM_COUNT];
uniform bool beamVisible;
// Integrate only the visible segment of the cone. A wall or character
// stops the ray at the same depth used for contact shading and reflection.
vec3 scatter(Beam b,vec3 surface){
  float depth=length(surface);
  vec3 ray=surface/depth;
  float range=b.cone.y;
  vec3 center=b.origin+b.axis*(range*.5);
  float reach=length(vec2(range*.5,b.cone.z+range*b.cone.w));
  float along=dot(ray,center);
  float span2=reach*reach-dot(center,center)+along*along;
  if(span2<=0.)return vec3(0.);
  float span=sqrt(span2),lo=max(0.,along-span),hi=min(depth,along+span);
  if(hi<=lo)return vec3(0.);
  float stepSize=(hi-lo)/16.,sum=0.;
  for(int i=0;i<16;i++){
    float d=lo+(float(i)+.5)*stepSize;
    vec3 p=ray*d-b.origin;
    float z=dot(p,b.axis);
    if(z<=0.||z>=range)continue;
    float radius=b.cone.z+z*b.cone.w;
    float radial=length(p-z*b.axis)/max(radius,.0001);
    float fade=1.-clamp((z-b.cone.x)/(range-b.cone.x),0.,1.);
    sum+=pow(fade,b.exponent)*pow(max(0.,1.-radial*radial),b.fresnel)
        *smoothstep(0.,max(.001,b.depthBlend),depth-d);
  }
  return b.color*sum*stepSize/range;
}
#endif
// Reconstruct the visible hemisphere from scene depth. A short spiral
// captures contact along the walls and under furniture without an AO atlas.
float contact(){
  vec3 p=viewPosition(coord);
  vec3 n=cross(dFdx(p),dFdy(p));
  if(-p.z>100.)return 1.;
  n/=max(1e-7,length(n));
  float r=min(.054,.16*projection[1][1]/max(.1,-p.z));
  float shade=0.;
  vec2 v=vec2(.8,.6);
  for(int i=0;i<14;i++){
    v=mat2(-.73737,.67549,-.67549,-.73737)*v;
    float t=(float(i)+1.)/14.;
    vec2 uv=coord+v*vec2(pixel.x/pixel.y,1.)*r*t;
    vec3 d=viewPosition(uv)-p;
    float dist=max(length(d),.001);
    shade+=max(0.,dot(d,n)/dist-.075)*(1.-smoothstep(.04,.44,dist));
  }
  return clamp(1.-occlusion*shade/14.,.48,1.);
}
vec4 softMirror(vec2 uv,vec2 d){
  vec4 sum=texture2D(reflections,uv)*.28;
  sum+=.12*(texture2D(reflections,uv+d)+texture2D(reflections,uv-d)
    +texture2D(reflections,uv+vec2(d.x,-d.y))+texture2D(reflections,uv+vec2(-d.x,d.y)));
  sum+=.06*(texture2D(reflections,uv+vec2(d.x*1.7,0.))+texture2D(reflections,uv-vec2(d.x*1.7,0.))
    +texture2D(reflections,uv+vec2(0.,d.y*1.7))+texture2D(reflections,uv-vec2(0.,d.y*1.7)));
  return sum;
}
vec3 halo(sampler2D tex,vec2 d){
  return .25*(texture2D(tex,coord+d).rgb+texture2D(tex,coord-d).rgb+
    texture2D(tex,coord+vec2(d.x,-d.y)).rgb+texture2D(tex,coord+vec2(-d.x,d.y)).rgb);
}
void main(){
  vec4 base=texture2D(source,coord);
  vec3 c=base.rgb;
  if(occlusion>0.)c*=contact();
  if(reflection>0.&&base.a<.69&&base.a>.09){
    float rough=clamp((base.a-.1)/.55+bias,0.,1.);
    vec4 mirror=softMirror(coord,pixel*vec2(1.,1.55)*(.8+rough*3.));
    c=c*(1.-reflection*mirror.a)+mirror.rgb*reflection;
  }
  #ifdef BEAM_COUNT
    if(beamVisible){
      vec3 p=viewPosition(coord);
      for(int i=0;i<BEAM_COUNT;i++)c+=scatter(beams[i],p)*max(vec3(0.),1.-c);
    }
  #endif
  c*=ev;
  if(strength>0.){
    vec3 glow=.36*halo(bloom0,pixel*1.1)+.26*halo(bloom1,pixel*2.3)+.20*halo(bloom2,pixel*4.8)
      +.13*halo(bloom3,pixel*9.6)+.10*halo(bloom4,pixel*18.);
    c+=glow*strength*1.95;
  }
  // Remap the export's mid grey without clipping HDR before the shoulder.
  vec3 l=max((c-levels.x)/max(.01,levels.z-levels.x),vec3(0.));
  float lum=dot(l,vec3(.2126,.7152,.0722));
  float shadow=1.-smoothstep(.018,.36,lum);
  float light=smoothstep(.24,1.1,lum);
  l*=1.+4.*(levels.y-.5)*(1.-min(1.,lum))*smoothstep(.018,.22,lum);
  l=mix(vec3(dot(l,vec3(.2126,.7152,.0722))),l,(1.06-.04*light)*sat);
  l*=mix(vec3(1.),shadowTint,shadow)*mix(vec3(1.),highTint,light);
  l*=mix(vec3(1.),vec3(.73,.90,1.09),shadow*cool);
  l*=mix(vec3(1.),vec3(1.045,1.,.94),light);
  // grading: S-curve contrast around mid grey + warm highlight push
  l=max(vec3(0.),(l-.18)*contrast+.18);
  l*=mix(vec3(1.),vec3(1.+ .12*warm,1.+.03*warm,1.-.10*warm),light);
  l*=mix(vec3(1.),vec3(1.-.05*warm,1.,1.+.08*warm),shadow);
  l*=mix(.78,1.,smoothstep(.004,.13,lum));
  l+=vec3(.001,.002,.009)*cool*shadow;
  vec2 v=coord-.5;
  l*=1.-.23*smoothstep(.08,.54,dot(v,v));
  c=max(vec3(0.),mix(c,l,grade));
  vec3 shoulder=max(c-.73,0.);
  c=min(c,vec3(.73))+.27*(1.-exp(-shoulder/.27));
  if(gradientSky&&texture2D(surfaceDepth,coord).x==1.){
    vec3 ray=mat3(skyWorld)*normalize(viewPosition(coord));
    float elevation=smoothstep(.08,.68,ray.y);
    float glow=pow(max(0.,dot(ray,skySun)),3.)*scattering;
    c=mix(horizon,zenith,elevation)+vec3(.43,.35,.26)*glow;
    if(wispParams.y>0.){
      vec2 uv=vec2(atan(ray.z,ray.x)/6.2831853+.5,asin(clamp(ray.y,0.,1.))/1.5707963);
      float density=texture2D(wisp,uv).r;
      float opacity=smoothstep(wispParams.x,1.,density)*wispParams.y;
      c=mix(c,horizon+vec3(.28,.22,.15),opacity);
    }
  }
  gl_FragColor=vec4(c,1.);
  #include <colorspace_fragment>
}`

export function museumPost(renderer,reflector){
  const type=renderer.extensions.has('EXT_color_buffer_float')?T.HalfFloatType:T.UnsignedByteType
  const source=new T.WebGLRenderTarget(1,1,{type,depthTexture:new T.DepthTexture(1,1),
    samples:Math.min(2,renderer.capabilities.maxSamples)})
  const target=()=>new T.WebGLRenderTarget(1,1,{type,depthBuffer:false})
  const reflection=target(),pyramid=Array.from({length:5},target)
  const size=new T.Vector2(),pixel=new T.Vector2(),up=new T.Vector3()
  const camera=new T.OrthographicCamera(-1,1,1,-1,0,1)
  const material=(fragmentShader,values)=>new T.ShaderMaterial({
    fragmentShader,vertexShader,depthTest:false,depthWrite:false,
    uniforms:Object.fromEntries(Object.entries(values).map(([name,value])=>[name,{value}]))
  })
  const ssr=material(trace,{pixel,up,proj:null,eyeY:0,bias:0,probe:1,useSSR:true,usePlane:!!reflector,
    source:source.texture,depths:source.depthTexture,mirror:reflector?reflector.getRenderTarget().texture:null})
  const down=material(reduce,{inputMap:null,stepUV:new T.Vector2(),extract:false,ev:1})
  const finish=material(composite,{pixel,surfaceDepth:source.depthTexture,projection:null,occlusion:0,source:source.texture,reflections:reflection.texture,
    gradientSky:false,scattering:0,skyWorld:new T.Matrix4(),skySun:new T.Vector3(),zenith:new T.Color(),horizon:new T.Color(),
    wisp:null,wispParams:new T.Vector2(),
    ...Object.fromEntries(pyramid.map((rt,i)=>['bloom'+i,rt.texture])),
    levels:new T.Vector3(),shadowTint:new T.Vector3(),highTint:new T.Vector3(),
    ev:1,cool:0,grade:1,strength:0,reflection:0,bias:0,sat:1,contrast:1,warm:0})
  const quad=new T.Mesh(new T.PlaneGeometry(2,2),finish)
  const frustum=new T.Frustum(),vp=new T.Matrix4(),bounds=new T.Sphere()
  function updateBeams(volumes,view){
    const u=finish.uniforms
    if(!u.beams){
      finish.defines.BEAM_COUNT=volumes.length
      u.beamVisible={value:false}
      u.beams={value:volumes.map(({beam:b})=>({
        origin:new T.Vector3(),axis:new T.Vector3(),
        color:new T.Color().fromArray(b.color).multiplyScalar(b.alphaOutside),
        cone:new T.Vector4(b.start,b.end,b.radius,Math.tan(T.MathUtils.degToRad(b.angle/2))),
        depthBlend:b.depthBlend,fresnel:b.fresnel,exponent:b.attenuation===1?2:1
      }))}
      finish.needsUpdate=true
    }
    frustum.setFromProjectionMatrix(vp.multiplyMatrices(view.projectionMatrix,view.matrixWorldInverse))
    u.beamVisible.value=false
    volumes.forEach(({node},i)=>{
      const {origin,axis,cone}=u.beams.value[i]
      node.getWorldPosition(origin)
      node.getWorldDirection(axis)
      bounds.center.copy(origin).addScaledVector(axis,cone.y*.5)
      bounds.radius=Math.hypot(cone.y*.5,cone.z+cone.y*cone.w)
      if(frustum.intersectsSphere(bounds))u.beamVisible.value=true
      origin.applyMatrix4(view.matrixWorldInverse)
      axis.transformDirection(view.matrixWorldInverse)
    })
  }
  quad.frustumCulled=false
  function draw(material,rt){
    quad.material=material
    renderer.setRenderTarget(rt)
    renderer.render(quad,camera)
  }
  return (scene,view,preset,profile,mode,strength,amount,grade)=>{
    renderer.getDrawingBufferSize(size)
    source.setSize(size.x,size.y)
    pixel.set(1/size.x,1/size.y)
    renderer.setRenderTarget(source)
    renderer.render(scene,view)
    if(scene.userData.projectionVolumes?.length)updateBeams(scene.userData.projectionVolumes,view)
    const {f={},v={},b={}}=profile||{}
    const ev=2**(preset.exposure??0),bias=f.SSRRoughnessBias??0
    if(amount>0){
      const u=ssr.uniforms
      reflection.setSize(Math.max(1,size.x>>1),Math.max(1,size.y>>1))
      up.setFromMatrixColumn(view.matrixWorldInverse,1)
      u.proj.value=view.projectionMatrix
      u.eyeY.value=view.position.y
      u.bias.value=bias
      u.probe.value=f.SSRProbeAdd??1
      u.useSSR.value=mode!=='planar'
      u.usePlane.value=!!reflector&&mode!=='ssr'
      draw(ssr,reflection)
    }
    if(strength>0){
      let input=source
      for(const rt of pyramid){
        rt.setSize(Math.max(1,input.width>>1),Math.max(1,input.height>>1))
        down.uniforms.inputMap.value=input.texture
        down.uniforms.stepUV.value.set(.58/input.width,.58/input.height)
        down.uniforms.extract.value=input===source
        down.uniforms.ev.value=ev
        draw(down,rt)
        input=rt
      }
    }
    const u=finish.uniforms,enabled=b.LEVEL_ADJUST_ON
    u.projection.value=view.projectionMatrix
    u.gradientSky.value=!!preset.skyRamp
    if(preset.skyRamp){
      u.scattering.value=preset.skyRamp.scattering
      u.skyWorld.value=view.matrixWorld
      u.skySun.value.copy(preset.skyRamp.sun)
      u.wisp.value=profile.wisp||null
      u.wispParams.value.set(f.WispCoverage??0,profile.wisp?f.WispOpacity:0)
      u.zenith.value.copy(preset.skyRamp.zenith)
      u.horizon.value.copy(preset.skyRamp.horizon)
    }
    u.occlusion.value=preset.occlusion??0
    u.levels.value.set(enabled?f.LevelShadow??0:0,enabled?f.LevelMid??.5:.5,enabled?f.LevelHighLight??1:1)
    u.shadowTint.value.fromArray(enabled&&v.LevelShadowColor||[1,1,1])
    u.highTint.value.fromArray(enabled&&v.LevelHighLightColor||[1,1,1])
    u.ev.value=ev
    u.bias.value=bias
    u.reflection.value=amount
    u.cool.value=preset.cool
    u.grade.value=grade
    u.sat.value=preset.sat??1
    u.contrast.value=preset.contrast??1
    u.warm.value=preset.warm??0
    u.strength.value=strength
    draw(finish,null)
  }
}
