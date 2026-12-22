import * as T from 'three'

// Legacy manifests may label a single profile with the area ID. Match its
// environment phase from the exported filename, independently of emission.
export function stagePhase(profile){
  return profile.phase||profile.file?.match(/_(day|night)\.enviroprofile\./i)?.[1].toLowerCase()||profile.id
}
export const isOutdoor=profile=>profile.b.InDoor===false

// Each Unity UVMove pass can omit its base or mask. The mesh alpha fades
// the edges of the moving sheets, while the rings have no vertex colors.
export async function flowMaterial(scene,name,def,tex,colors){
  const {map,masktex,noisetex,colors:c,floats:f}=def
  const [base,mask,noise]=await Promise.all([map,masktex,noisetex].map(ref=>tex(ref,false)))
  const st=ref=>ref?new T.Vector4(...ref.scale,...ref.offset):new T.Vector4(1,1,0,0)
  const uniforms={
    elapsed:0,base,mask,noise,baseST:st(map),maskST:st(masktex),noiseST:st(noisetex),
    tint:c._MainColor,baseSpeed:c._MainSpeed,maskSpeed:c._MaskSpeed,noiseSpeed:c._NoiseSpeed,
    channel:c._MainChannel||[1,0,0,0],maskChannel:c._MaskChannel||[1,0,0,0]
  }
  const mat=new T.ShaderMaterial({
    name,transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true,
    vertexColors:colors,blending:f._DstBlend===1?T.AdditiveBlending:T.NormalBlending,
    defines:{HAS_BASE:!!base,HAS_MASK:!!mask,ADDITIVE_PASS:f._DstBlend===1},
    uniforms:Object.fromEntries(Object.entries(uniforms).map(([k,value])=>[k,{value}])),
    vertexShader:`
      varying vec2 vUv;
      varying float fade;
      void main(){
        vUv=uv;
        fade=1.;
        #ifdef USE_COLOR_ALPHA
          fade=color.a;
        #endif
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader:`
      varying vec2 vUv;
      varying float fade;
      uniform float elapsed;
      uniform sampler2D base,mask,noise;
      uniform vec4 baseST,maskST,noiseST,baseSpeed,maskSpeed,noiseSpeed,tint,channel,maskChannel;
      vec2 scroll(vec4 st,vec4 speed){
        return vUv*st.xy+st.zw+speed.xy*elapsed;
      }
      void main(){
        vec2 warp=(texture2D(noise,scroll(noiseST,noiseSpeed)).rg-.5)*noiseSpeed.z;
        float a=1.;
        #ifdef HAS_BASE
          a=dot(texture2D(base,scroll(baseST,baseSpeed)+warp),channel);
        #endif
        #ifdef HAS_MASK
          vec4 sampleMask=texture2D(mask,scroll(maskST,maskSpeed)+warp*maskSpeed.w);
          a*=clamp(dot(sampleMask.rgb,maskChannel.rgb),0.,1.);
        #endif
        #ifdef ADDITIVE_PASS
          float opacity=pow(clamp(a,0.,1.),3.)*tint.a*fade;
          #ifndef USE_COLOR_ALPHA
            opacity*=smoothstep(0.,.18,vUv.y)*(1.-smoothstep(.18,.6,vUv.y));
          #endif
        #else
          float opacity=clamp(a*fade,0.,1.);
        #endif
        gl_FragColor=vec4(pow(tint.rgb,vec3(2.2))*baseSpeed.z,opacity);
        #include <colorspace_fragment>
      }`
  })
  mat.onBeforeRender=()=>{mat.uniforms.elapsed.value=scene.userData.stageSeconds??0}
  return mat
}

// Static world-space bins for the environment lights. Membership depends on
// the range of each light, never the camera position. Each header stores the
// offset and count of its list of light addresses in the same RGBA texture.
export function lightGrid(lights){
  const min=new T.Vector2(Infinity,Infinity),max=new T.Vector2(-Infinity,-Infinity)
  for(const {pos:[x,,z],range:r} of lights){
    min.min(new T.Vector2(-x-r,z-r))
    max.max(new T.Vector2(-x+r,z+r))
  }
  const step=Math.max(12,(max.x-min.x)/128,(max.y-min.y)/128)
  const w=Math.ceil((max.x-min.x)/step),h=Math.ceil((max.y-min.y)/step)
  const cells=Array.from({length:w*h},()=>[])
  const values=new Array(w*h*4).fill(0)
  const cosine=a=>Math.cos(T.MathUtils.degToRad(a*.5))
  for(const l of lights){
    const offset=values.length/4
    const x=-l.pos[0],z=l.pos[2],r=l.range,d=l.direction
    const rgb=new T.Color().fromArray(l.color).convertSRGBToLinear().multiplyScalar(l.intensity)
    values.push(x,l.pos[1],z,r, rgb.r,rgb.g,rgb.b,d?cosine(l.angle):-2)
    if(d)values.push(-d[0],d[1],d[2],cosine(l.innerAngle))
    const i0=Math.max(0,Math.floor((x-r-min.x)/step)),i1=Math.min(w-1,Math.floor((x+r-min.x)/step))
    const j0=Math.max(0,Math.floor((z-r-min.y)/step)),j1=Math.min(h-1,Math.floor((z+r-min.y)/step))
    for(let j=j0;j<=j1;j++)for(let i=i0;i<=i1;i++)cells[j*w+i].push(offset)
  }
  cells.forEach((cell,i)=>{
    values[4*i]=values.length/4
    values[4*i+1]=cell.length
    values.push(...cell)
    while(values.length%4)values.push(0)
  })
  const width=256,height=Math.ceil(values.length/(width*4))
  const data=new Float32Array(width*height*4)
  data.set(values)
  const texture=new T.DataTexture(data,width,height,T.RGBAFormat,T.FloatType)
  texture.needsUpdate=true
  return {texture,bounds:new T.Vector4(min.x,min.y,w,h),step}
}

export function applyStageLights(shader){
  shader.fragmentShader=`
    uniform highp sampler2D lightCells;
    uniform vec4 cellBounds;
    uniform float cellSize;
    vec4 lightData(int address){
      return texelFetch(lightCells,ivec2(address%256,address/256),0);
    }
    vec3 environmentLight(vec3 p,vec3 n,vec3 v,vec3 albedo,float metal,float rough){
      ivec2 cell=ivec2(floor((p.xz-cellBounds.xy)/cellSize));
      if(any(lessThan(cell,ivec2(0)))||any(greaterThanEqual(cell,ivec2(cellBounds.zw))))return vec3(0.);
      vec2 list=lightData(cell.y*int(cellBounds.z)+cell.x).xy;
      vec3 sum=vec3(0.);
      vec4 indices;
      for(int i=0;i<int(list.y);i++){
        if(i%4==0)indices=lightData(int(list.x)+i/4);
        int id=int(indices[i%4]);
        vec4 sphere=lightData(id);
        vec3 delta=sphere.xyz-p;
        float d2=dot(delta,delta);
        float q=d2/(sphere.w*sphere.w);
        if(q>=1.)continue;
        vec3 L=delta*inversesqrt(max(.0001,d2));
        vec4 energy=lightData(id+1);
        float falloff=pow(1.-q*q,2.)/(1.+d2);
        if(energy.w>=-1.){
          vec4 cone=lightData(id+2);
          falloff*=smoothstep(energy.w,max(energy.w+.0001,cone.w),dot(-L,cone.xyz));
        }
        float diffuse=max(0.,dot(n,L));
        float spec=pow(max(0.,dot(n,normalize(L+v))),mix(64.,8.,rough));
        vec3 F0=mix(vec3(.04),albedo,metal);
        // Broader lights contribute across the facade, while local fixtures
        // need a softer response near their housings.
        float local=1.-smoothstep(5.,9.,sphere.w);
        float gain=mix(.48,3.2,smoothstep(9.,30.,sphere.w))+local*1.55;
        // Soft fill around small sources inside recessed displays.
        vec3 fill=local*sqrt(max(vec3(0.),albedo))*(.06+.09*diffuse);
        sum+=energy.rgb*falloff*(gain*(albedo*diffuse*.1+spec*F0*.58)+fill);
      }
      return sum;
    }
  `+shader.fragmentShader.replace('#include <opaque_fragment>',`
    if(cellBounds.z>0.){
      vec3 toEye=(vec4(vViewPosition,0.)*viewMatrix).xyz;
      vec3 N=transformDirectionByInverseViewMatrix(normal,viewMatrix);
      outgoingLight+=environmentLight(cameraPosition-toEye,N,normalize(toEye),diffuseColor.rgb,metalnessFactor,roughnessFactor);
    }
    #include <opaque_fragment>
  `)
}
