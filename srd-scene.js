import * as T from 'three'
import {buildModel,buildTexture} from './srd.js'
import {environmentMaterial} from './gallery.js'
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js'
import {bakeCollision} from './collision.js'
import {arenaLift} from './arena-lift.js'
import {projectionMaterial,bindProjectionVolumes} from './projection.js'
import {flowMaterial,lightGrid,applyStageLights,isOutdoor,stagePhase} from './stage-effects.js'

// Scene loading for data-service manifests (type 'scene').
// Streamed parts and layout instances use the same service PBR materials.

async function get(url){
  const res=await fetch(url,{signal:AbortSignal.timeout(120000)})
  if(!res.ok)throw Error(url+' '+res.status)
  return res
}

// real material name -> gallery slot id (shader treatment key)
const slotOf=name=>{
  const n=name.toLowerCase()
  if(n.includes('marble'))return 'stone'
  if(n.includes('floor_01')||n.includes('wood'))return 'wood'
  if(n.includes('floor_02'))return 'wood'
  if(n.includes('lobby_02b')||n.includes('trim'))return 'trim'
  if(n.includes('roof_01'))return 'ceiling'
  if(n.includes('roof'))return 'roof'
  if(n.includes('wall_01'))return 'cool'
  if(n.includes('wall_02'))return 'warm'
  if(n.includes('wall_03'))return 'panels'
  if(n.includes('glass'))return 'glass'
  if(n.includes('advertise')||n.includes('sign'))return 'sign'
  if(n.includes('floor'))return 'stone'
  return 'trim'
}

// Painted coverage is packed in the second UV atlas. Sloped surfaces
// without that atlas use the material's own tiled snow noise and slope.
function snowLayer(shader,layer){
  const {mask,albedo,normal,st,coverage}=layer
  Object.assign(shader.uniforms,{
    snowMask:{value:mask},snowAlbedo:{value:albedo},snowNormal:{value:normal},
    snowST:{value:st},snowSlope:{value:coverage},heightBias:{value:layer.bias}
  })
  if(layer.painted){
    shader.defines.USE_UV1=1
    shader.defines.PAINTED_SNOW=1
    shader.uniforms.tileST={value:layer.tiling}
    shader.vertexShader='varying vec2 snowAtlas;uniform vec4 tileST;\n'+shader.vertexShader.replace('#include <uv_vertex>',`
      #include <uv_vertex>
      snowAtlas=uv1;
      vMapUv=vMapUv*tileST.xy+tileST.zw;
      #ifdef USE_NORMALMAP
        vNormalMapUv=vNormalMapUv*tileST.xy+tileST.zw;
      #endif
    `)
  }
  shader.fragmentShader=`
    uniform sampler2D snowMask,snowAlbedo,snowNormal;
    uniform vec4 snowST;
    uniform vec2 snowSlope;
    uniform vec3 snowTint;
    uniform float heightBias;
    #ifdef PAINTED_SNOW
      varying vec2 snowAtlas;
    #endif
  `+shader.fragmentShader.replace('#include <normal_fragment_maps>',`
    #include <normal_fragment_maps>
    vec2 snowUV=vMapUv*snowST.xy+snowST.zw;
    vec4 powder=texture2D(snowNormal,snowUV);
    float slope=transformDirectionByInverseViewMatrix(nonPerturbedNormal,viewMatrix).y;
    #ifdef PAINTED_SNOW
      float amount=texture2D(snowMask,snowAtlas).r;
      #ifdef ARENA_MASK
        // The packed green channel describes recesses between stones.
        float recess=mask.g;
        amount+=amount*(recess*.72-.42-heightBias*.68);
        diffuseColor.rgb*=.82+.32*recess;
      #endif
      float cover=smoothstep(.43,.85,amount)*smoothstep(.15,.65,slope);
    #else
      float grain=texture2D(snowMask,snowUV).r;
      float amount=grain*pow(max(0.,slope),clamp(snowSlope.x*.25,.45,1.));
      // A low coverage threshold is also used with much darker noise maps.
      float threshold=mix(.105,.34,smoothstep(.02,.17,snowSlope.y))+snowSlope.y*.42;
      float cover=smoothstep(threshold,threshold+.14,amount);
    #endif
    vec4 snow=texture2D(snowAlbedo,snowUV);
    diffuseColor.rgb=mix(diffuseColor.rgb,snow.rgb*snowTint,cover);
    roughnessFactor=mix(roughnessFactor,1.-powder.a,cover);
    metalnessFactor=mix(metalnessFactor,snow.a,cover);
    #ifdef USE_NORMALMAP_TANGENTSPACE
      normal=normalize(mix(normal,tbn*(powder.xyz*2.-1.),cover));
    #endif
  `)
}

// SRD keeps metalness in albedo A and polish in normal A. The Special
// texture is linear: R drives emission, A provides the cutout for wire mesh.
function sceneMaterial(name,data,def,map,normal,special,room){
  const fl=def.floats||{},co=def.colors||{}
  const m=mat(0xffffff,0,.6)
  m.map=map
  m.normalMap=normal
  m.normalScale.setScalar(.78)
  if(data.tint)m.color.setRGB(data.tint.r,data.tint.g,data.tint.b)
  m.color.multiplyScalar(Math.min(data.albedo,1.45))
  const glow=fl._EmissionIntensityNight??fl._EmissionIntensity??0
  const light=/lamp|spotlight|droplight/i.test(name)
  // emission-only materials (black base, _Emission colour + emissionmask): the crystal props
  const emissive=Boolean(co._Emission)&&(!co._Color||co._Color[0]+co._Color[1]+co._Color[2]<.05)
  const gain=light?Math.min(4.5,glow*.65):emissive?Math.min(1.6,glow*.6):Math.min(1.45,glow*.12)
  if(/poster|largesign|billboard_01a/i.test(name)){
    m.emissiveMap=map
    m.emissive.setRGB(.57,.48,.42)
  }
  // thin decal planes (posters, signs, window panes) sit flush on walls and
  // z-fight at distance; bias their depth toward the camera
  if(/poster|largesign|billboard|sign|window|glass/i.test(name)){
    m.polygonOffset=true
    m.polygonOffsetFactor=-1
    m.polygonOffsetUnits=-1
  }
  const emission=new T.Color().fromArray(co._EmissionColorNight||co._EmissionColor||co._Emission||[1,.78,.48])
  const daylight=new T.Color(0)
  if(co._EmissionColor&&fl._EmissionIntensity>0&&fl._EmissionMode)
    daylight.fromArray(co._EmissionColor).convertSRGBToLinear().multiplyScalar(fl._EmissionIntensity*.45)
  // Foliage cards declare a clip threshold without the usual alpha-test flag.
  const cut=fl._AlphaTest_On||/ironnet|wirerack|poster/i.test(name)||
    (fl._AlphaClipThr>0&&/_pl_|_flower$/i.test(name))
  if(/glass/i.test(name)){
    m.transparent=true;m.opacity=.23;m.depthWrite=false
  }
  const reflective=fl._RefractionMode===1&&!!co._ReflectionFallBackColor
  const transmission=fl._RefractionMode===2&&fl._RenderingMode===2
  m.customProgramCacheKey=()=>['stage-pbr',!!special,reflective,transmission,emissive,data.ssr,data.snow?.painted,
    !!room.lightCells,!!data.cube].join('-')
  m.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,{
      arenaMask:{value:special},arenaGain:{value:new T.Vector2(data.metal,data.smoothness)},
      arenaThreshold:{value:cut?fl._AlphaClipThr??.4:0},nightWeight:room.nightWeight,
      radiance:{value:emission.clone().multiplyScalar(gain)},
      daylight:{value:daylight},outdoor:room.outdoor,
      lampCore:{value:light ? .46 : 0},
      indoorFill:room.indoorFill,
      artGain:{value:/painting/i.test(name)?Math.min(.6,(fl._EmissionIntensity??0)*.135):0},
      emissionMode:{value:fl._EmissionMode??0},
    })
    if(special)shader.defines.ARENA_MASK=1
    if(emissive)shader.defines.EMISSIVE_ALBEDO=1
    if(transmission)shader.defines.TRANSMISSIVE_PANE=1
    if(data.cube){
      shader.defines.REFLECTION_CUBE=1
      shader.uniforms.probeCube={value:data.cube}
      shader.uniforms.probeGain={value:fl._ReflectionCubeIntensity??1}
    }
    if(reflective){
      shader.defines.REFLECTIVE_PANE=1
      shader.uniforms.reflectionTint={value:new T.Color().fromArray(co._ReflectionFallBackColor)}
      shader.uniforms.glassParams={value:new T.Vector2(fl._AlphaScale??1,fl._ReflectionCubeIntensity??1)}
    }
    shader.fragmentShader=`
      uniform vec2 arenaGain;
      uniform vec3 radiance,daylight;
      uniform float outdoor;
      #ifdef REFLECTION_CUBE
        uniform samplerCube probeCube;
        uniform float probeGain;
      #endif
      #ifdef REFLECTIVE_PANE
        uniform vec3 reflectionTint;
        uniform vec3 skyLightDir;
        uniform vec2 glassParams;
      #endif
      uniform sampler2D arenaMask;
      uniform float arenaThreshold,nightWeight,lampCore,indoorFill;
      uniform float artGain,emissionMode;
    `+shader.fragmentShader
      .replace('#include <shadowmap_pars_fragment>',`
        #include <shadowmap_pars_fragment>
        #include <shadowmask_pars_fragment>
      `)
      .replace('#include <opaque_fragment>',`
        if(outdoor>0.){
          // Avoid white reflections of the fallback room probe on outdoor metal.
          vec3 spec=totalSpecular/(1.+totalSpecular*4.);
          vec3 lit=totalDiffuse*(1.-metalnessFactor*.34)+spec*(1.-metalnessFactor*.58);
          // Reflect the exported sky ramp on polished surfaces. This
          // preserves the window shapes in the packed smoothness atlas.
          vec3 R=transformDirectionByInverseViewMatrix(reflect(-normalize(vViewPosition),normal),viewMatrix);
          float sky=.07+.93*smoothstep(.16,.58,R.y);
          float polish=smoothstep(.38,.68,1.-roughnessFactor);
          lit+=metalnessFactor*(vec3(.014,.022,.055)+upperMist*sky*polish*diffuseColor.rgb*.64);
          lit+=diffuseColor.rgb*(1.-metalnessFactor)*vec3(.048,.034,.021);
          #ifdef REFLECTION_CUBE
            // Layout geometry mirrors Unity X. Restore it for cube lookup.
            vec3 reflected=textureCube(probeCube,vec3(-R.x,R.y,R.z)).rgb*probeGain;
            float grazing=1.-clamp(abs(dot(normal,normalize(vViewPosition))),0.,1.);
            lit+=reflected*(.12+.88*pow(grazing,3.))*(.5+.5*polish);
          #elif defined(REFLECTIVE_PANE) && defined(ARENA_MASK)
            // Red isolates panes from the opaque frame. The reflected sky
            // changes with view angle, using the material's probe fallback.
            float facing=abs(dot(normal,normalize(vViewPosition)));
            float fresnel=.04+.96*pow(1.-min(facing,1.),5.);
            vec3 reflection=mix(lowerMist,upperMist,smoothstep(-.45,.75,R.y));
            float glass=clamp(glassParams.y*fresnel*.18,0.,1.);
            float viewLight=smoothstep(-.6,.85,dot(R,skyLightDir));
            vec3 pane=reflectionTint*(.32+.21*sky)+reflection*glass*(.25+.75*viewLight)*polish;
            lit=mix(lit,pane,mask.r);
          #endif
          outgoingLight=lit+totalEmissiveRadiance;
        }
        // With no scene sun, only the movable actor casts a shadow. Modulate
        // the indirect term too, leaving the fixtures themselves luminous.
        if(indoorFill>0.){
          vec3 lit=totalDiffuse+min(totalSpecular,vec3(.036));
          float up=transformDirectionByInverseViewMatrix(nonPerturbedNormal,viewMatrix).y;
          // Approximate bounce onto downward-facing surfaces under a balcony.
          lit+=sqrt(max(diffuseColor.rgb,vec3(0.)))*smoothstep(.65,1.,-up)*vec3(.045,.043,.04);
          // A point proxy lies close to its own housing. Compress the
          // reflected hotspot before adding the authored emission mask.
          if(lampCore>0.)lit/=1.+lit*2.5;
          lit*=mix(.12,1.,getShadowMask());
          outgoingLight=mix(outgoingLight,lit+totalEmissiveRadiance,indoorFill);
        }
        #include <opaque_fragment>
      `)
      .replace('#include <roughnessmap_fragment>',`
        float roughnessFactor=roughness;
        #ifdef USE_NORMALMAP
          float polish=texture2D(normalMap,vNormalMapUv).a*arenaGain.y;
          roughnessFactor=clamp(1.-polish*.81,.31,.96);
        #endif
      `)
      .replace('#include <emissivemap_fragment>',`
        #include <emissivemap_fragment>
        #ifdef EMISSIVE_ALBEDO
          float fres=pow(1.-clamp(dot(normalize(normal),normalize(vViewPosition)),0.,1.),2.5);
          totalEmissiveRadiance+=vec3(.20,.52,1.)*fres*1.1;
        #endif
      `)
      .replace('#include <metalnessmap_fragment>',`
        float metalnessFactor=clamp(diffuseColor.a*arenaGain.x,0.,.85);
        diffuseColor.a=opacity;
        totalEmissiveRadiance+=diffuseColor.rgb*artGain*indoorFill;
        #ifdef ARENA_MASK
          vec4 mask=texture2D(arenaMask,vMapUv);
          #ifdef REFLECTIVE_PANE
            mask.a*=glassParams.x;
          #endif
          #ifdef TRANSMISSIVE_PANE
            // Display glass uses partial opacity even below the opaque cutoff.
            if(mask.a<=0.)discard;
            diffuseColor.a*=min(1.,mask.a);
          #else
            if(mask.a<arenaThreshold)discard;
          #endif
          vec3 balance=mix(vec3(1.),vec3(1.18,.78,.43),indoorFill*step(.01,lampCore));
          totalEmissiveRadiance+=radiance*balance*mask.r*nightWeight*(diffuseColor.rgb+lampCore);
          totalEmissiveRadiance+=daylight*mask.r*outdoor*(1.-nightWeight)*(diffuseColor.rgb+.3);
          if(emissionMode==2.)totalEmissiveRadiance+=diffuseColor.rgb*indoorFill*nightWeight;
        #endif
        #ifdef EMISSIVE_ALBEDO
          // emission-only props (black _Color, _Emission + albedo atlas): the
          // albedo atlas carries the crystal's blue gradient, the emission mask
          // modulates where it glows. Always on — the day profile drives
          // EmissionWeight to 0, but these crystals stay lit in daylight.
          vec3 alb=texture2D(map,vMapUv).rgb;
          #ifdef ARENA_MASK
            float glowMask=texture2D(arenaMask,vMapUv).r;
          #else
            float glowMask=1.;
          #endif
          totalEmissiveRadiance+=alb*radiance*(.30+.70*glowMask);
        #endif
      `)
    if(data.snow)snowLayer(shader,data.snow)
    if(room.lightCells)applyStageLights(shader)
    // The HDR pass reserves alpha for roughness on reflective, upward faces.
    if(data.ssr&&!m.transparent)shader.fragmentShader=shader.fragmentShader.replace('#include <dithering_fragment>',`
      #include <dithering_fragment>
      if(indoorFill>0.&&transformDirectionByInverseViewMatrix(nonPerturbedNormal,viewMatrix).y>.98)
        gl_FragColor.a=.1+.55*roughnessFactor;
    `)
  }
  return m
}


function museumScene(config){
  const id=config.sceneId??config.layout?.scene
  return id?id==='museum':config.parts?.some(p=>/int_museum/i.test(p.name))??false
}

export function createSrdSceneLoader(config,warn,scene){
  const texCache=new Map()
  async function tex(ref,srgb){
    if(!ref?.url)return null
    const key=[ref.url,srgb,ref.scale,ref.offset].join(':')
    if(!texCache.has(key))texCache.set(key,(async()=>{
      const buf=await (await get(ref.url)).arrayBuffer()
      const texture=buildTexture(buf,{srgb})
      if(texture.isCubeTexture)return texture
      texture.wrapS=texture.wrapT=T.RepeatWrapping
      if(ref.scale)texture.repeat.fromArray(ref.scale)
      if(ref.offset)texture.offset.fromArray(ref.offset)
      return texture
    })().catch(e=>{warn('贴图失败 '+e.message);return null}))
    return texCache.get(key)
  }

  // find real material key in the service manifest by substring
  function materialKeyFor(slot){
    const needle=slotMaterial[slot]
    if(!needle)return null
    const exact=Object.keys(config.materials||{}).find(k=>k.toLowerCase()==='m_chap01_int_museum_01_'+needle)
    if(exact)return exact
    for(const key of Object.keys(config.materials||{})){
      if(key.toLowerCase().includes(needle))return key
    }
    return null
  }

  const matCache=new Map()
  const uniforms=scene.userData.roomUniforms
  const finish=m=>uniforms?environmentMaterial(m,uniforms):m
  const unique=(id,create)=>{
    if(!matCache.has(id))matCache.set(id,Promise.resolve().then(create))
    return matCache.get(id)
  }
  async function terrainLayer(def,paint){
    const {floats:fl,colors:co}=def
    if(!fl?._UseTerrain||!fl._TerrainBlend||!/_Grd_Snow_/i.test(def.terrainMap?.name)||!def.terrainNormal)return
    const ref=paint||(fl._SnowCoverage>0&&fl._SnowCoverage1>0&&def.snownoise)
    if(!ref)return
    const [mask,albedo,normal]=await Promise.all([tex(ref,false),tex(def.terrainMap,true),tex(def.terrainNormal,false)])
    if(!mask||!albedo||!normal)return
    const st=new T.Vector4(1,1,0,0)
    if(paint&&co?._SnowCover_ST)st.fromArray(co._SnowCover_ST)
    else if(ref.scale)st.set(...ref.scale,...ref.offset)
    return {mask,albedo,normal,st,painted:!!paint,
      tiling:new T.Vector4().fromArray(co?._TillingOffset||[1,1,0,0]),
      bias:fl._ParallaxOcclusionTerrainHeightBias??0,
      coverage:new T.Vector2(fl._SnowCoverage,fl._SnowCoverage1)}
  }
  async function materialFor(name,atlas){
    const paint=atlas&&config.materials?.[name]?.floats?._UseTerrain===1?atlas:null
    return unique(paint?name+'@'+paint.url:name,async()=>{
      const def=config.materials?.[name]
      // Some weathered props specify only a terrain overlay. Keep the
      // renderer identity and record any borrowed base atlas explicitly.
      const family=name.replace(/_old$/i,'')
      if(!def?.map&&def?.floats?._UseTerrain===1&&family!==name&&config.materials[family]?.map){
        const base=await materialFor(family)
        const replacement=base.clone()
        replacement.name=name
        replacement.userData.baseAtlas=family
        replacement.customProgramCacheKey=base.customProgramCacheKey
        replacement.onBeforeCompile=base.onBeforeCompile
        return replacement
      }
      const fl=def?.floats||{},co=def?.colors||{}
      const color=co._BaseColor||co._TintColor||co._Color
      const data={albedo:fl._AlbedoScale??1,smoothness:fl._SmoothnessScale??1,
        metal:fl._MetallicScale??fl._MetalScale??1,ssr:fl._EnableSSR===1,
        tint:Array.isArray(color)?{r:color[0],g:color[1],b:color[2]}:color}
      const [map,normal]=await Promise.all([tex(def?.map,true),tex(def?.normal,false)])
      let slot=slotOf(name),m
      if(!map&&(/window|glass/i.test(name)||fl._RefractionMode)){
        // Refractive surfaces may carry only a reflection cube, no albedo map.
        m=mat(0x94c5df,.32,.16)
        m.transparent=true
        m.opacity=.31
        if(co._ReflectionFallBackColor&&fl._RefractionMode){
          m.color.fromArray(co._ReflectionFallBackColor)
          if(fl._AlphaScale>0)m.opacity=Math.min(1,fl._AlphaScale)
        }
        m.depthWrite=false
        m.side=T.DoubleSide
        // Some glass renderers have no albedo, but still reference a cutout
        // in Special.A. Test the authored mask before applying glass opacity.
        if(fl._AlphaTest_On&&def?.specialmap){
          m.alphaMap=await tex(def.specialmap,false)
          if(m.alphaMap){
            m.customProgramCacheKey=()=>'stage-glass-cutout'
            m.onBeforeCompile=shader=>{
              shader.uniforms.cutoff={value:fl._AlphaClipThr??.4}
              shader.fragmentShader='uniform float cutoff;\n'+shader.fragmentShader.replace(
                '#include <alphamap_fragment>','if(texture2D(alphaMap,vAlphaMapUv).a<cutoff)discard;')
            }
          }
        }
      }else if(map&&def.map.property==='_MainTex'&&fl._AlphaClip>0){
        // Cutout panoramas store opacity in the primary texture.
        m=new T.MeshBasicMaterial({map,alphaTest:fl._AlphaClip,side:T.DoubleSide})
        m.onBeforeCompile=shader=>{
          shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',
            'outgoingLight=upperMist*(.4+.5*outgoingLight.r);\n#include <opaque_fragment>')
        }
      }else if(map&&/fakeskybox/i.test(name)){
        m=new T.MeshBasicMaterial({map,side:T.DoubleSide,depthWrite:false})
      }else if(map){
        const [special,snow,cube]=await Promise.all([tex(def.specialmap||def.emissionmask,false),
          terrainLayer(def,paint),fl._RefractionMode&&config.lighting?.profiles?.some(isOutdoor)
            ?tex(def.reflectioncube,false):null])
        data.snow=snow
        data.cube=cube?.isCubeTexture?cube:null
        if(snow?.painted)for(const t of [map,special,normal])if(t)t.anisotropy=4
        m=sceneMaterial(name,data,def,map,normal,special,uniforms)
        if(data.cube)m.userData.reflectionProbe=def.reflectioncube.name
        if(fl._RefractionMode&&fl._RenderingMode===2){
          m.transparent=true
          m.opacity=T.MathUtils.clamp(fl._AlphaScale??.43,0,1)
          m.depthWrite=fl._ZWrite===1
        }
      }else{
        const rough={stone:.36,cool:.85,warm:.86,wood:.55,ceiling:.63,panels:.48,trim:.31,roof:.52,sign:.54,glass:.1}
        m=mat(({stone:0x99afbd,cool:0xabc1db,warm:0xccaa94})[slot]??0xffffff,0,rough[slot]??.62)
        if(data.tint)m.color.setRGB(data.tint.r,data.tint.g,data.tint.b)
        m.color.multiplyScalar(data.albedo)
        if(slot==='glass'){m.transparent=true;m.opacity=.18;m.depthWrite=false}
        m.map=map
        m.normalMap=normal
        m.normalScale.setScalar(slot==='trim' ? .94 : .8)
        m.customProgramCacheKey=()=>'srd-pbr'
        m.onBeforeCompile=shader=>{
          shader.uniforms.smoothGain={value:data.smoothness*.5}
          shader.fragmentShader='uniform float smoothGain;\n'+shader.fragmentShader
            .replace('#include <roughnessmap_fragment>',`
              float roughnessFactor=roughness;
              #ifdef USE_NORMALMAP
                float polish=texture2D(normalMap,vNormalMapUv).a;
                roughnessFactor=mix(roughness,clamp(1.-polish*smoothGain,.18,.98),.72);
              #endif
            `).replace('#include <metalnessmap_fragment>','float metalnessFactor=0.;diffuseColor.a=1.;')
        }
      }
      m.name=name
      m.userData.slot=slot
      m.userData.def=def
      return finish(m)
    })
  }

  // The first TriVision texture is the powered-off panel. The other two
  // are authored artwork. Approximate a slatted changeover between them.
  function triVisionScreen(name,def){
    return unique('@trivision:'+name,async()=>{
      const [map,next]=await Promise.all([tex(def.secondtex,true),tex(def.thirdtex,true)])
      if(!map)return materialFor(name)
      const m=new T.MeshBasicMaterial({map,side:T.DoubleSide,toneMapped:false})
      m.name=name
      const f=def.floats||{}
      m.color.setScalar(f._EmissionScale??1)
      if(!next||f._UseThirdTex===0)return m
      const phase={value:0}
      m.onBeforeRender=()=>{phase.value=(scene.userData.stageSeconds??0)/6+(f._Progress??0)}
      m.customProgramCacheKey=()=>'stage-trivision'
      m.onBeforeCompile=shader=>{
        Object.assign(shader.uniforms,{
          nextPanel:{value:next},panelTime:phase,panelCount:{value:f._Num??20},
          panelWidth:{value:f._ProgressWidth??.3},panelHorizontal:{value:f._IsHorizontal??0}
        })
        shader.fragmentShader=`
          uniform sampler2D nextPanel;
          uniform float panelTime,panelCount,panelWidth,panelHorizontal;
        `+shader.fragmentShader.replace('#include <map_fragment>',`
          #include <map_fragment>
          float axis=mix(vMapUv.x,vMapUv.y,panelHorizontal);
          float strip=floor(axis*panelCount)/max(1.,panelCount);
          float turn=smoothstep(.72,1.,fract(panelTime))*(1.+panelWidth);
          float weight=smoothstep(strip,strip+max(.01,panelWidth),turn);
          if(mod(panelTime,2.)>=1.)weight=1.-weight;
          diffuseColor.rgb=mix(diffuseColor.rgb,texture2D(nextPanel,vMapUv).rgb*diffuse,weight);
        `)
      }
      return m
    })
  }

  async function loadPart(part){
    const buf=await (await get(part.mesh)).arrayBuffer()
    const {root,meshes}=buildModel(buf)
    for(const mesh of meshes){
      if(part.collider){mesh.visible=false;continue}
      if(part.shadowOnly){
        mesh.material=await unique('@shadow-only',()=>new T.MeshBasicMaterial({
          colorWrite:false,depthWrite:false,side:T.DoubleSide
        }))
        mesh.castShadow=true
        continue
      }
      mesh.receiveShadow=!/fakeskybox/i.test(part.name)
      mesh.castShadow=mesh.receiveShadow
      const slots=part.source?null:slotsForMesh(mesh.name)
      const base=mesh.name.replace(/_?lod\d*$/i,'').toLowerCase()
      const keys=Object.keys(config.materials||{})
      const stemKey=keys.find(k=>k.toLowerCase()==='m_'+base)||
        keys.find(k=>k.toLowerCase().includes(base.replace(/^chap01_/,'')))
      const mats=await Promise.all([mesh.material].flat().map(async (fallback,i)=>{
        const bound=part.childSlots?.[mesh.name]?.[i]||part.mats?.[i]||mesh.userData.materialNames[i]
        const fx=config.materials?.[bound]
        if(fx?.colors?._MainSpeed&&fx.colors._MaskSpeed&&fx.colors._MainColor&&fx.noisetex){
          mesh.castShadow=mesh.receiveShadow=false
          const colors=!!mesh.geometry.attributes.color
          return unique('flow/'+bound+'/'+colors,()=>flowMaterial(scene,bound,fx,tex,colors))
        }
        const track=config.layout?.projections?.[part.name]?.[mesh.userData.path]
        if(track&&i===0&&config.materials[bound]?.map){
          const surface=await projectionMaterial(scene,track,bound,config.materials[bound],tex,warn)
          if(surface)return finish(surface)
        }
        if(fx?.secondtex&&/TrivisionBillboard/i.test(bound))return triVisionScreen(bound,fx)
        if(bound&&config.materials?.[bound])return materialFor(bound,mesh.geometry.attributes.uv1&&part.terrainMask)
        // Only prefix-enumerated FBX files lack the prefab's renderer slots.
        const atlas=slots?.[i]&&materialKeyFor(slots[i])
        if(atlas)return materialFor(atlas)
        const key=part.mat||stemKey
        if(key)return materialFor(key)
        // An unbound prop is safer left hidden than painted with a random atlas.
        fallback.visible=false
        return fallback
      }))
      mesh.material=mats.length>1?mats:mats[0]
      if(mats.every(m=>m.transparent))mesh.castShadow=false
    }
    return {root,meshes}
  }

  return {loadPart,materialFor,slotOf,tex}
}

// room layout carried over from museum.mjs (design data, may move server-side later)
export const museumRooms={
  Lobby_02:{center:[0,17],radius:41},
  Lobby_01:{center:[2,-32],radius:43},
  BackRoom:{center:[0,56],radius:42},
  ShowRoom:{center:[-28,19],radius:25},
  StorageRoom:{center:[-16,-21],radius:12},
  RepairRoom:{center:[23,7],radius:10},
  Corridor:{center:[-36,48],radius:20},
  Misc:{center:[0,17],radius:41},
}

// Ported from museum.mjs: mesh-name suffix -> ordered material slots per submesh.
// Game data carries no mesh-material bindings at model level (prefab-level only),
// so this table encodes the hand-verified assignment order.
const slotTable=(()=>{
  const t={}
  const put=(room,suffix,slots)=>{t[(room+suffix).toLowerCase()]=slots.split(' ')}
  put('Lobby_02','_floor','bronze roof ceiling stone wood')
  put('Lobby_02','_floor_02','wood')
  put('Lobby_02','_glass_01','glass')
  put('Lobby_02','a','panels cool warm roof trim cool')
  put('Lobby_02','b','trim trim warm cool roof gold')
  put('Lobby_02','c','roof glass gold panels panels')
  put('Lobby_02','d','trim roof cool roof ceiling')
  put('Lobby_02','_railing','gold bronze trim trim')
  put('Lobby_01','_floor','bronze wood ceiling roof stone stone')
  put('Lobby_01','_roof','ceiling')
  put('Lobby_01','a','trim trim trim cool warm panels')
  put('Lobby_01','b','panels cool ceiling roof trim ceiling')
  put('Lobby_01','c','roof glass gold panels panels')
  put('Lobby_01','_railing','gold bronze')
  put('BackRoom','_01a','panels cool warm ceiling roof cool')
  put('BackRoom','_01b','trim trim roof gold glass')
  put('BackRoom','_floor','stone ceiling roof bronze')
  put('BackRoom','_glass','glass')
  put('BackRoom','_railing','gold bronze')
  put('ShowRoom','','trim warm cool wood')
  put('ShowRoom','_roof','roof ceiling')
  put('StorageRoom','','trim warm cool roof wood')
  put('StorageRoom','_glass','glass')
  put('RepairRoom','','warm trim cool roof stone wood')
  put('Corridor','','wood panels trim bronze')
  return t
})()

// slot id -> service material short name (matched case-insensitively by substring)
const slotMaterial={
  wood:'floor_01', floor:'floor_01', stone:'marble_01', marble:'marble_01',
  trim:'lobby_02b', bronze:'lobby_02b', gold:'lobby_02b',
  ceiling:'roof_01', roof:'roof_02',
  cool:'wall_01', warm:'wall_02', panels:'wall_03',
  glass:'glass_01', sign:'advertise',
}

// resolve mesh material slot list: match mesh name against room+suffix table entries
function slotsForMesh(meshName){
  if(!/^chap01_int_museum_01_/i.test(meshName))return null
  const n=meshName.toLowerCase().replace(/^chap01_int_museum_01_/,'').replace(/_lod0.*$/,'')
  let best=null
  for(const key of Object.keys(slotTable)){
    if(n===key||n.endsWith(key)){
      if(!best||key.length>best.length)best=key
    }
  }
  return best?slotTable[best]:null
}

const mat=(color,metalness=0,roughness=.6)=>new T.MeshStandardMaterial({color,metalness,roughness,side:T.DoubleSide})

// Keep the authoritative transforms for collision and lighting. Upload only
// the visible subset of each repeated mesh; no regrouping as the player moves.
export function batchScenery(scene,group,templates){
  const batches=new T.Group()
  batches.name='srd_batches'
  const buckets=new Map(),fixed=[]
  const reflection=new T.Matrix4().makeScale(-1,1,1)
  for(const prop of group.children){
    const key=prop.userData.layoutAsset
    if(/collider/.test(key))continue
    const template=templates.get(key)
    prop.traverseVisible(mesh=>{
      if(!mesh.isMesh)return
      if(mesh.isSkinnedMesh||[mesh.material].flat().some(m=>m.transparent)){
        // Transparent meshes need individual depth sorting.
        fixed.push(mesh)
        return
      }
      // WebGL instancing cannot mix winding signs in one draw call.
      const flip=mesh.matrixWorld.determinant()<0
      const id=key+'/'+mesh.geometry.id+'/'+Number(flip)
      if(!buckets.has(id))buckets.set(id,{key,mesh,flip,items:[],low:template.low})
      const bucket=buckets.get(id)
      if(!mesh.geometry.boundingSphere)mesh.geometry.computeBoundingSphere()
      const sphere=mesh.geometry.boundingSphere.clone().applyMatrix4(mesh.matrixWorld)
      const matrix=mesh.matrixWorld.clone()
      if(flip)matrix.premultiply(reflection)
      if(!mesh.geometry.boundingBox)mesh.geometry.computeBoundingBox()
      const bounds=mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld)
      const backdrop=[mesh.material].flat().some(m=>m.userData.def?.floats?._ScenesDistanceType===2)
      const maxDistance=backdrop?Infinity:Math.max(42,Math.min(310,sphere.radius*135),sphere.radius*4)
      bucket.items.push({sphere,bounds,matrix,maxDistance,distant:false,origin:prop.matrixWorld})
    })
  }
  scene.add(batches)
  for(const b of buckets.values()){
    const create=(src,shadow)=>{
      const obj=new T.InstancedMesh(src.geometry,src.material,b.items.length)
      obj.name=src.name
      obj.castShadow=shadow
      obj.receiveShadow=src.receiveShadow
      obj.userData.layoutAsset=b.key
      obj.frustumCulled=false
      obj.instanceMatrix.setUsage(T.DynamicDrawUsage)
      if(b.flip)obj.scale.x=-1
      batches.add(obj)
      return obj
    }
    b.near=create(b.mesh,b.mesh.castShadow)
    if(b.low){
      b.far=create(b.low,false)
      for(const item of b.items){
        item.farMatrix=new T.Matrix4().multiplyMatrices(item.origin,b.low.matrixWorld)
        if(b.flip)item.farMatrix.premultiply(reflection)
      }
    }
  }
  // The clones retain their material/transform metadata but don't submit
  // duplicate draws. Transparent/skinned parts remain in the original tree.
  const keep=new Set(fixed)
  group.traverse(o=>{
    if(o.isMesh&&!keep.has(o))o.visible=false
    if(!o.isSkinnedMesh&&!o.isBone)o.matrixAutoUpdate=false
  })
  const frustum=new T.Frustum(),vp=new T.Matrix4()
  function finish(obj,n){
    obj.visible=n>0
    obj.count=n
    if(n)obj.instanceMatrix.needsUpdate=true
  }
  const stats=batches.userData.stats={submitted:0,distant:0,culled:0}
  return camera=>{
    camera.updateMatrixWorld()
    vp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
    frustum.setFromProjectionMatrix(vp)
    stats.submitted=stats.distant=stats.culled=0
    for(const b of buckets.values()){
      let near=0,far=0,casts=false
      for(const item of b.items){
        const {sphere,bounds}=item
        const distance=bounds.distanceToPoint(camera.position)
        // Leave a margin for nearby off-screen shadow casters.
        const largeCaster=sphere.radius>4&&distance<scene.userData.shadowRange
        if((!largeCaster&&distance>18&&(!frustum.intersectsSphere(sphere)||!frustum.intersectsBox(bounds)))||
          distance>item.maxDistance){
          stats.culled++
          continue
        }
        if(b.far)item.distant=distance>(item.distant?23:28)
        if(distance<28||largeCaster)casts=true
        if(item.distant)b.far.setMatrixAt(far++,item.farMatrix)
        else b.near.setMatrixAt(near++,item.matrix)
      }
      b.near.castShadow=casts&&b.mesh.castShadow
      finish(b.near,near)
      if(b.far)finish(b.far,far)
      stats.submitted+=near+far
      stats.distant+=far
    }
  }
}

// Layout-driven instance rendering: authoritative placements from design data.
// Each unique asset is converted once (mesh blob -> template), instances clone the
// template sharing geometry/materials, then apply world transform from the layout.
export async function loadSrdLayoutInstances(layout,config,scene,warn,collision){
  const {loadPart,tex}=createSrdSceneLoader(config,warn,scene)
  for(const profile of config.lighting?.profiles||[]){
    const url=profile.textures?.WispTex
    if(isOutdoor(profile)&&profile.g.GradientColor&&url&&profile.f.WispOpacity>0){
      profile.wisp=await tex({url},false)
      if(profile.wisp)profile.wisp.wrapT=T.ClampToEdgeWrapping
    }
  }
  const museum=museumScene(config)
  const mirrored=layout.mirrored??(museum||layout.scene==='m305')
  const group=new T.Group()
  group.name='srd_layout'
  const templates=new Map()
  await Promise.all(Object.entries(layout.assets).map(async([stem,a])=>{
    if(a.sharedCollider)return
    try{
      const t=await loadPart({...a,name:stem,terrainMask:layout.terrainMasks?.[stem],collider:/collider/i.test(stem)})
      // Collider FBXs may carry the same authored rotation as the stage.
      // StageData already supplies the complete root pose for these meshes.
      if(config.requiresLayout&&layout.layoutSource==='blocks'&&/collider/i.test(stem)){
        const node=t.root.children[0]
        node.position.setScalar(0)
        node.quaternion.identity()
        node.scale.setScalar(1)
      }
      if(config.large&&a.lod&&t.meshes.length===1){
        // A matched material chain alone is insufficient if pivots differ.
        try{
          const low=await loadPart({...a,mesh:a.lod.mesh,name:stem})
          const b=new T.Box3().setFromObject(t.root),l=new T.Box3().setFromObject(low.root)
          const gap=b.min.distanceTo(l.min)+b.max.distanceTo(l.max)
          if(low.meshes.length===1&&gap<.15*b.getSize(new T.Vector3()).length())t.low=low.meshes[0]
        }catch(e){warn('远景模型不可用，保留原网格 '+stem)}
      }
      templates.set(stem,t)
    }catch(e){warn('布局资产失败 '+stem+' '+e.message)}
  }))
  let count=0
  const colliderClones=[]
  for(const inst of layout.instances){
    const t=templates.get(layout.assets[inst.a].sharedCollider||inst.a)
    if(!t)continue
    const clone=t.root.clone(true)
    clone.position.fromArray(inst.pos)
    // Chapter 01 design poses are in Unity space. The converted architecture
    // and airwall vertices already have their X axis mirrored.
    if(mirrored)clone.position.x*=-1
    clone.rotation.order='YXZ'
    if(inst.rotY)clone.rotation.y=T.MathUtils.degToRad(inst.rotY)*(mirrored?-1:1)
    if(inst.rotX)clone.rotation.x=T.MathUtils.degToRad(inst.rotX)
    if(inst.rotZ)clone.rotation.z=T.MathUtils.degToRad(inst.rotZ)*(mirrored?-1:1)
    if(inst.scale)clone.scale.fromArray(inst.scale)
    clone.userData.layoutAsset=inst.a
    const tracks=layout.projections?.[inst.a]
    if(tracks)bindProjectionVolumes(scene,clone,tracks)
    clone.updateMatrixWorld(true)
    group.add(clone)
    if(/collider/i.test(inst.a))colliderClones.push(clone)
    count++
  }
  scene.add(group)
  group.updateMatrixWorld(true)
  if(config.lighting?.profiles?.some(isOutdoor)){
    // Include distant layers even when this layout is too small for batching.
    const bounds=new T.Box3().setFromObject(group)
    if(!bounds.isEmpty()){
      const extent=bounds.min.clone().negate().max(bounds.max)
      scene.userData.landscapeFar=extent.length()
    }
  }
  if(collision){
    // authoritative colliders from the layout itself (airwalls/ground concrete)
    for(const clone of colliderClones){
      // PB has two placements of the same mesh with a 0.000003° rotation
      // difference. Keep both records but bake only coincident copies once.
      const shared=layout.assets[clone.userData.layoutAsset].sharedCollider
      if(shared&&colliderClones.some(other=>other.userData.layoutAsset===shared&&
        clone.matrixWorld.elements.every((v,i)=>Math.abs(v-other.matrixWorld.elements[i])<1e-6))){
        clone.userData.sharedCollision=shared
        continue
      }
      clone.traverse(o=>{
        if(!o.isMesh)return
        const was=o.visible
        o.visible=true
        try{
          const tree=bakeCollision(o)
          // Museum airwalls follow the display cases. Arena fences remain disabled.
          if(/airwall/i.test(clone.userData.layoutAsset)){if(museum||config.large)collision.walls.add(tree)}
          else if(config.large&&/ground_wall/i.test(clone.userData.layoutAsset)){
            collision.walls.add(tree)
            collision.camera.add(tree)
          }
          else if(/camera/i.test(clone.userData.layoutAsset))collision.camera.add(tree)
          else collision.trees.add(tree)
        }catch(e){}
        o.visible=was
      })
    }
    if(config.requiresLayout){
      // Keep large furnishings solid. Small tabletop details and high lamps
      // should not obstruct movement or create artificial steps.
      for(const prop of group.children){
        const id=prop.userData.layoutAsset
        if(/collider|fakeskybox|window/i.test(id))continue
        const barrier=config.large&&/_(tent|minebox|roadblock|oiltank|snackcar|trashcan|minecart|medicalcart|bonfire|crate|ironnet|streetlamp)_/i.test(id)
        if(!barrier&&!/_(int|sofa|bed|chair|table|desk|cabinet|wardrobe|counter|shelf|bookshelf|workbench|chest|bench|woodenbox|carton|locker|piano|winebarrel|pillar|luggagecart|foldingscreen|hallstand|bellmachine|drawingboard|suitcase|lift)_/i.test(id))continue
        const box=new T.Box3().setFromObject(prop)
        if(box.max.y-box.min.y>.32&&!box.isEmpty()){
          const tree=bakeCollision(prop)
          collision.walls.add(tree)
          collision.camera.add(tree)
        }
      }
    }
    // Outdoor ground is fully covered by the authored navigation colliders.
    // Avoid baking every GRD prop (including hundreds of overhead pipes).
    if(!config.large||!collision.trees.size)group.traverse(o=>{
      if(!o.isMesh||!o.visible)return
      if(layout.scene==='m305'&&/bdp_boxingring_01/i.test(o.name)&&o.matrixWorld.elements[13]<0){
        // The collision proxy floats a few centimetres above the curved ring.
        // Keep that proxy for movement and sample the actual canvas for feet.
        collision.ringSurface=bakeCollision(o)
      }
      // An elevated floor may be part of a composite platform rather than a
      // separate ground object. Keep its walkable triangles above the proxy.
      const floorSlot=config.requiresLayout&&o.userData.materialNames?.some(n=>/_floor$/i.test(n))
      if(!floorSlot&&!/grd|floor|ground|bleacher/i.test(o.name))return
      if(o.userData._layoutBaked)return
      o.userData._layoutBaked=true
      try{collision.trees.add(bakeCollision(o))}catch(e){}
    })
  }
  let lift
  if(layout.lift&&collision){
    const car=await loadPart(layout.lift)
    lift=arenaLift(scene,collision,group,layout.lift.landing,car)
  }
  const prepareView=config.large?batchScenery(scene,group,templates):null
  return {group,count,lift,prepareView}
}

// Streaming world loader mirroring world.js semantics, consuming service scene manifests.
export async function loadSrdWorld(config,scene,warn,report,collision,renderer){
  for(const [name,error] of Object.entries(config.layout?.stats?.projectionErrors||{}))
    warn('投影读取失败 '+name+' '+error)
  // shared atmosphere uniforms + base environment (same as gallery export path)
  scene.userData.roomUniforms={
    nightWeight:{value:1},indoorFill:{value:0},
    snowTint:{value:new T.Color(0xffffff)},
    outdoor:{value:0},
    skyLightDir:{value:new T.Vector3()},
    distanceMist:{value:new T.Vector4(0,1,0,0)},verticalMist:{value:new T.Vector4(0,1,0,0)},
    mistHeight:{value:new T.Vector2(0,1)},surfaceScale:{value:new T.Vector2(1,1)},
    upperMist:{value:new T.Color()},lowerMist:{value:new T.Color()}
  }
  if(config.layout?.environmentLights?.length){
    const grids=new Map()
    for(const profile of config.lighting?.profiles||[]){
      if(!isOutdoor(profile))continue
      const phase=stagePhase(profile)
      const lights=config.layout.environmentLights.filter(l=>l.phase===phase)
      if(lights.length)grids.set(phase,lightGrid(lights))
    }
    if(grids.size){
      scene.userData.lightGrids=grids
      Object.assign(scene.userData.roomUniforms,{lightCells:{value:null},cellBounds:{value:new T.Vector4()},cellSize:{value:1}})
    }
  }
  if(renderer&&!scene.environment){
    const pmrem=new T.PMREMGenerator(renderer)
    const room=new RoomEnvironment()
    scene.environment=pmrem.fromScene(room,.04).texture
    scene.environmentIntensity=.42
    pmrem.dispose()
    room.dispose()
  }
  scene.fog=new T.FogExp2(0x7086a1,.012)
  const {loadPart}=createSrdSceneLoader(config,warn,scene)
  const spawn=new T.Vector3().fromArray(config.spawn)
  // group parts by room into chunks
  const chunkMap=new Map()
  for(const part of config.parts){
    if(part.error){warn('部件失败 '+part.name+' '+part.error);continue}
    const key=part.room||'Misc'
    // museum rooms use measured centers; unknown (non-museum) zones default to always-nearby
    // so single-zone scenes stream in before the spawn placement runs.
    const layout=museumRooms[key]||{center:[0,0],radius:1e5}
    if(!chunkMap.has(key))chunkMap.set(key,{key,parts:[],...layout})
    chunkMap.get(key).parts.push(part)
  }
  const chunks=config.layout?[]:[...chunkMap.values()]
  const loaded=new Map(),pending=new Map(),retry=new Map()
  const distance=(c,p)=>Math.hypot(c.center[0]-p.x,c.center[1]-p.z)-c.radius
  function refresh(){report(config.name,loaded.size,chunks.length,pending.size)}
  async function mount(c){
    const group=new T.Group()
    group.name='srd_'+c.key
    scene.add(group)
    const colliderMeshes=[]
    for(const part of c.parts){
      const data=await loadPart(part)
      group.add(data.root)
      if(part.collider){
        for(const mesh of data.meshes){
          colliderMeshes.push({mesh,part})
        }
      }
    }
    // bake collision: collider meshes are invisible in the render path; bakeCollision
    // only traverses visible meshes, so flip visibility for the bake then restore.
    if(collision){
      for(const {mesh,part} of colliderMeshes){
        mesh.visible=true
        try{
          const tree=bakeCollision(mesh)
          if(/airwall/i.test(part.name))collision.walls.add(tree)
          else if(/camera/i.test(part.name))collision.camera.add(tree)
          else collision.trees.add(tree)
          mesh.userData.collisionTree=tree
        }catch(e){/* empty collider pieces are fine */}
        mesh.visible=false
      }
      // ground truth: simplified collider volumes sit below the visual floor, so walking
      // surfaces are baked from the visible ground meshes themselves
      group.traverse(o=>{
        if(!o.isMesh||!o.visible||o.userData.collisionTree)return
        if(!/grd|floor|ground|bleacher/i.test(o.name))return
        try{
          const tree=bakeCollision(o)
          collision.trees.add(tree)
          o.userData.collisionTree=tree
        }catch(e){/* degenerate pieces are fine */}
      })
    }
    loaded.set(c,{group})
  }
  function unload(c){
    const entry=loaded.get(c)
    scene.remove(entry.group)
    entry.group.traverse(o=>{
      if(o.userData?.collisionTree){
        collision?.trees.delete(o.userData.collisionTree)
        collision?.walls.delete(o.userData.collisionTree)
        collision?.camera.delete(o.userData.collisionTree)
        o.userData.collisionTree.geometry?.dispose()
      }
      o.geometry?.dispose()
    })
    loaded.delete(c)
    refresh()
  }
  function ensure(c){
    if(loaded.has(c)||pending.has(c))return pending.get(c)
    const task=mount(c).finally(()=>{pending.delete(c);refresh()})
    pending.set(c,task)
    refresh()
    return task
  }
  const nearby=p=>chunks.filter(c=>distance(c,p)<=34)
    .sort((a,b)=>distance(a,p)-distance(b,p))
  const initial=nearby(spawn)
  for(const c of initial)await ensure(c)
  const retain=34+6
  let next=0
  function update(position,time){
    if(time<next)return
    next=time+125
    for(const c of loaded.keys()){
      if(distance(c,position)>retain)unload(c)
    }
    for(const c of nearby(position)){
      if(pending.size>=2)break
      if(loaded.has(c)||pending.has(c)||retry.get(c)>time)continue
      ensure(c).catch(e=>{
        retry.set(c,performance.now()+5000)
        warn('分块 '+c.key+' '+e.message)
      })
    }
  }
  // authoritative layout instances replace prefix-enumerated parts when present
  let layoutInfo=null
  if(config.layout?.instances){
    layoutInfo=await loadSrdLayoutInstances(config.layout,config,scene,warn,collision)
    if(config.requiresLayout)report(config.name,layoutInfo.count,config.layout.stats.placements,0)
    else report(config.name+' · 布局实例 '+layoutInfo.count,1,1,0)
  }
  return {chunks,loaded,update,spawn,layoutInfo}
}
