import * as T from 'three'
import {buildModel,buildTexture} from './srd.js'
import {environmentMaterial,packedMaterial,splitStairs,stairMaterial,installReflection} from './gallery.js'
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {bakeCollision} from './collision.js'
import {arenaLift} from './arena-lift.js'

// Scene loading for data-service manifests (type 'scene').
// Server provides world-space static meshes + real material data;
// client applies the hand-tuned gallery shader treatments by material name keywords.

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
  const cut=fl._AlphaTest_On||/ironnet|wirerack|poster/i.test(name)
  if(/glass/i.test(name)){
    m.transparent=true;m.opacity=.23;m.depthWrite=false
  }
  const rack=/bds_wirerack_11/i.test(name)
  m.customProgramCacheKey=()=>'arena-pbr-'+Boolean(special)+'-'+rack+'-'+emissive
  m.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,{
      arenaMask:{value:special},arenaGain:{value:new T.Vector2(data.metal,data.smoothness)},
      arenaThreshold:{value:cut?fl._AlphaClipThr??.4:0},nightWeight:room.nightWeight,
      radiance:{value:emission.clone().multiplyScalar(gain)},
      lampCore:{value:light ? .46 : 0},
      emissiveCore:{value:0},
    })
    if(special)shader.defines.ARENA_MASK=1
    if(emissive)shader.defines.EMISSIVE_ALBEDO=1
    if(rack)shader.defines.RACK_BANDS=1
    shader.fragmentShader=`
      uniform vec2 arenaGain;
      uniform vec3 radiance;
      uniform sampler2D arenaMask;
      uniform float arenaThreshold,nightWeight,lampCore,emissiveCore;
    `+shader.fragmentShader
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
        #ifdef RACK_BANDS
          // The rack atlas has saturated paint swatches. Tone the bands to
          // match the brass fixtures without recolouring nearby pipework.
          vec3 c=diffuseColor.rgb;
          float paint=smoothstep(.28,.52,max(c.g-max(c.r,c.b),min(c.r,c.b)-c.g));
          diffuseColor.rgb=mix(c,vec3(.48,.24,.085),paint);
        #endif
        #ifdef ARENA_MASK
          vec4 mask=texture2D(arenaMask,vMapUv);
          if(mask.a<arenaThreshold)discard;
          totalEmissiveRadiance+=radiance*mask.r*nightWeight*(diffuseColor.rgb+lampCore+emissiveCore);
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
  }
  return m
}

// Verified LOD atlases have UVs specific to the combined mesh. A prefab's
// individual high-detail renderer slots can refer to a different UV layout.
function arenaBinding(base,part,index,materials){
  const exact=part.mat?.toLowerCase().replace(/^m_/,'')===base+'_lod'
  const slot=part.mats?.[index]
  const valid=n=>materials[n]?.map?.url&&!/snow|aovmat|pattem/i.test(n)&&
    !/grd_snow|pattem/i.test(materials[n].map.name||'')
  if(base==='chap01_grd_m305_01'&&index===0&&valid(slot))return slot
  if(exact&&valid(part.mat))return part.mat
  if(/walllamp/.test(base)&&valid(part.mat))return part.mat
  if(valid(slot))return slot
  if(valid(part.mat))return part.mat
  return null
}

function museumScene(config){
  const id=config.sceneId??config.layout?.scene
  return id?id==='museum':config.parts?.some(p=>/int_museum/i.test(p.name))??false
}

export function createSrdSceneLoader(config,warn,scene){
  // museum hall treatments (vault/pool/wash/marble inlay) only apply to the museum;
  // other scenes render straight PBR with the game's own packed-channel values
  // The old museum-only material heuristics are retired: museum renders through
  // the same generic layout/material path as every other scene. slotsForMesh
  // stays as a generic fallback when a mesh has no authored material names.
  const isMuseumScene=false
  const arena=config.sceneId==='m305'||config.layout?.scene==='m305'
  const texCache=new Map()
  async function tex(ref,srgb){
    if(!ref?.url)return null
    const key=[ref.url,srgb,ref.scale,ref.offset].join(':')
    if(!texCache.has(key))texCache.set(key,(async()=>{
      const buf=await (await get(ref.url)).arrayBuffer()
      const texture=buildTexture(buf,{srgb})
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

  // materials: build lazily per real material name — gallery packedMaterial port.
  // Unity material floats/colors arrive in the service manifest, so the gains are
  // the game's own values, same as the export pipeline.
  const matCache=new Map()
  const uniforms=scene.userData.roomUniforms
  const finish=m=>uniforms?environmentMaterial(m,uniforms):m
  const unique=(id,create)=>{
    if(!matCache.has(id))matCache.set(id,Promise.resolve().then(create))
    return matCache.get(id)
  }
  const accent=id=>unique('@'+id,()=>{
    const m=({
      gold:()=>mat(0xc49856,.73,.32),bronze:()=>mat(0x604536,.53,.45),
      rope:()=>mat(0x992831,.02,.79),oak:()=>mat(0x593532,.08,.56),
      patina:()=>mat(0x51616c,.62,.41),
      window:()=>new T.MeshBasicMaterial({color:new T.Color(1.13,1.72,2.3),side:T.DoubleSide}),
      caseGlass:()=>new T.MeshStandardMaterial({color:0x9accef,roughness:.26,transparent:true,
        opacity:.095,depthWrite:false,side:T.FrontSide})
    })[id]()
    m.name=id
    m.userData.museumFallback=true
    return finish(m)
  })
  async function materialFor(name){
    return unique(name,async()=>{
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
      if(isMuseumScene){
        const prop=!/int_museum/i.test(name)
        if(prop){
          // A metal trim preset on every prop obliterates fabric and paint.
          slot='prop'
          data.metalness=.35
          data.roughness=.66
          data.smoothness*=.66
        }
        if(/carpet/i.test(name)){
          data.metalness=0
          data.roughness=.94
          data.smoothness=.15
        }
        m=packedMaterial(slot,data,map,normal)
        if(/carpet/i.test(name)){
          // Retain the original weave and border, tint only the muted field.
          const compile=m.onBeforeCompile
          m.customProgramCacheKey=()=>'museum-rug'
          m.onBeforeCompile=shader=>{
            compile(shader)
            shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
              #include <map_fragment>
              float yarn=dot(diffuseColor.rgb,vec3(.213,.715,.072));
              float edge=smoothstep(.12,.35,yarn);
              diffuseColor.rgb=mix(vec3(.22,.026,.043)*(.54+6.8*yarn),vec3(1.1,.70,.30)*yarn,edge);
            `)
          }
        }
        if(/cabinet_03b/i.test(name))m.color.setRGB(.52,.55,.79)
        if(/decopainting/i.test(name)&&map){
          m.emissiveMap=map
          m.emissive.setRGB(.38,.33,.30)
        }
      }else if(!map&&/window|glass/i.test(name)){
        // Refractive surfaces may carry only a reflection cube, no albedo map.
        m=mat(0x94c5df,.32,.16)
        m.transparent=true
        m.opacity=.31
        m.depthWrite=false
        m.side=T.DoubleSide
      }else if(map&&/fakeskybox/i.test(name)){
        m=new T.MeshBasicMaterial({map,side:T.DoubleSide,depthWrite:false})
      }else if(map){
        const special=await tex(def.specialmap||def.emissionmask,false)
        m=sceneMaterial(name,data,def,map,normal,special,uniforms)
        if(config.requiresLayout&&/window/i.test(name)&&fl._RefractionMode){
          m.transparent=true
          m.opacity=fl._AlphaScale??.43
          m.depthWrite=false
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
  function arenaScreen(name,def){
    return unique('@trivision:'+name,async()=>{
      const [map,next]=await Promise.all([tex(def.secondtex,true),tex(def.thirdtex,true)])
      if(!map)return materialFor(name)
      const m=new T.MeshBasicMaterial({map,side:T.DoubleSide,toneMapped:false})
      m.name=name
      const f=def.floats||{}
      m.color.setScalar(f._EmissionScale??1)
      if(!next||f._UseThirdTex===0)return m
      const phase={value:0}
      m.onBeforeRender=()=>{phase.value=(scene.userData.arenaSeconds??0)/6+(f._Progress??0)}
      m.customProgramCacheKey=()=>'arena-trivision'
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
      const slots=slotsForMesh(mesh.name)
      const base=mesh.name.replace(/_?lod\d*$/i,'').toLowerCase()
      const keys=Object.keys(config.materials||{})
      const stemKey=keys.find(k=>k.toLowerCase()==='m_'+base)||
        (!isMuseumScene&&keys.find(k=>k.toLowerCase().includes(base.replace(/^chap01_/,''))))
      const mats=await Promise.all([mesh.material].flat().map(async (fallback,i)=>{
        const bound=part.mats?.[i]||mesh.userData.materialNames[i]
        if(arena){
          const monitor=base.endsWith('trivisionbillboard')
          const embedded=part.source&&mesh.userData.materialNames[i]
          const panel=part.childSlots?.[mesh.name]?.[i]||embedded
          const def=config.materials[panel]
          if(def?.secondtex&&/TrivisionBillboard/i.test(panel))return arenaScreen(panel,def)
          if(def)return materialFor(panel)
          if(monitor||(base.endsWith('billboard_01b')&&i===1)){
            // SRD includes the static screen-off texture, but no video feed.
            // Use both halves of the arena's actual red/blue fight poster atlas.
            const poster=config.materials.M_Chap01_MiniProp_Poster_01a?.map
            if(poster)return unique('@arena:poster:'+monitor,async()=>{
              const map=await tex(poster,true)
              const screen=new T.MeshBasicMaterial({map,side:T.DoubleSide,toneMapped:false})
              screen.name=monitor?'ArenaDisplay':'ArenaPoster'
              screen.userData.arenaFallback=true
              screen.customProgramCacheKey=()=>screen.name
              if(monitor)screen.defines={WIDE_PANEL:1}
              screen.onBeforeCompile=shader=>{
                shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
                  #ifdef WIDE_PANEL
                    vec2 panel=vMapUv;
                    float side=step(.5,panel.x);
                    vec2 posterUV=vec2(fract(panel.x*2.),panel.y);
                    posterUV.x=(posterUV.x-.5)*1.38+.5;
                  #else
                    vec2 panel=(vMapUv-vec2(.53,.03))/vec2(.44,.94);
                    float side=0.;
                    vec2 posterUV=panel;
                  #endif
                  vec3 team=mix(vec3(.69,.059,.02),vec3(.025,.26,.74),side);
                  vec2 edge=abs(posterUV-.5);
                  vec2 uv=vec2(.5*(clamp(posterUV.x,.035,.965)+side),.285+.68*panel.y);
                  vec3 printColor=texture2D(map,uv).rgb;
                  vec3 leds=mix(printColor*1.58+team*.13,team*.43,smoothstep(.45,.51,edge.x));
                  leds+=team*1.8*smoothstep(.473,.48,edge.y);
                  diffuseColor.rgb=leds*(.96+.04*cos(480.*panel.y));
                `)
              }
              return screen
            })
          }
          // Long rail strips tile outside the equipment atlas on the second slot.
          const rail=base.endsWith('bds_wirerack_11')&&i===1&&!part.mats?.[i]
          const chosen=!rail&&arenaBinding(base,part,i,config.materials)
          if(chosen)return materialFor(chosen)
          if(config.materials?.[bound]?.map&&!/snow|pattem/i.test(bound))return materialFor(bound)
          // Reuse the stand atlas for identical wall UV ranges. For missing
          // base materials prefer neutral finishes over unrelated colour atlases.
          const stand='M_Chap01_BD_M305_bleachers_01_Lod'
          if(base.endsWith('arch_m305_wall_01')&&i!==1&&config.materials[stand]?.map)return materialFor(stand)
          const id=/coin/.test(base)?'brass':/minebox/.test(base)&&i===0?'wood':
            /bd_under_1/.test(base)?'facade':/lamp/.test(base)?'lamp':'steel'
          return unique('@arena:'+id,()=>{
            const m=mat(({brass:0xba8539,wood:0x815742,steel:0x575669,facade:0x846868,lamp:0x816d60})[id],
              id==='facade'||id==='wood' ? .05 : .42,.56)
            m.name='arena-'+id
            m.userData.arenaFallback=true
            return finish(m)
          })
        }
        if(bound&&config.materials?.[bound])return materialFor(bound)
        const slot=slots?.[i]
        if(isMuseumScene){
          if(slot==='glass')return accent('window')
          if(slot==='gold'||slot==='bronze')return accent(slot)
          if(/decopainting/i.test(base)&&mesh.geometry.groups.length>1&&i===0)return accent('gold')
          if(/museum_railing_01a/i.test(base))return accent(i===1?'rope':'gold')
          if(/museum_railing_01b/i.test(base))return accent('gold')
          if(/cabinet_03b/i.test(base)&&i===1)return accent('caseGlass')
        }
        if(isMuseumScene){
          // These two display pieces have no complete base material in the
          // current layout. Do not treat a terrain snow overlay as base paint.
          if(base.endsWith('_grab_02')&&/_snow$/i.test(part.mat))return accent('bronze')
          if(!part.mat&&!stemKey){
            if(base.endsWith('_artillery_01'))return accent('patina')
            if(/_(drawer_02|desk_02|bookshelf_0[45]|cabinet_07)$/.test(base))return accent(i===0?'oak':'bronze')
          }
        }
        const key=(slot&&materialKeyFor(slot))||part.mat||stemKey
        if(key)return materialFor(key)
        // An unbound prop is safer left hidden than painted with a random atlas.
        fallback.visible=false
        return fallback
      }))
      mesh.material=mats.length>1?mats:mats[0]
      const stairSlot=base.endsWith('lobby_01a')?1:base.endsWith('lobby_02_railing')?3:
        /lobby_(01b|02a)$/.test(base)?0:null
      if(isMuseumScene&&stairSlot!==null){
        const stone=await materialFor(materialKeyFor('stone'))
        const stairs=await Promise.all(['tread','riser','skirting'].map(id=>
          unique('@'+id,()=>finish(stairMaterial(stone,id)))))
        splitStairs(mesh,mats,...stairs,stairSlot)
      }
    }
    return {root,meshes}
  }

  return {loadPart,materialFor,slotOf}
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
  put('Lobby_01','a','trim trim cool gold warm panels')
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

// ---- exhibit furnishings (dressRoom port from gallery.js) ----
const mat=(color,metalness=0,roughness=.6)=>new T.MeshStandardMaterial({color,metalness,roughness,side:T.DoubleSide})

function furnitureMaterials(){
  const m=new Map([
    ['gold',mat(0xc49856,.73,.32)],['bronze',mat(0x604536,.53,.45)],
    ['oak',mat(0x4c2c27,.12,.55)],['ink',mat(0x142137,.22,.42)],
    ['light',new T.MeshBasicMaterial({color:new T.Color(3.8,2.5,1.12)})],
  ])
  return m
}

// projector photo paintings: served statically from the museum export via /art/
const artTextures=new Map()
async function artMaterial(id){
  if(artTextures.has(id))return artTextures.get(id)
  const names=['01_1','01_2','01_3','02_1','02_2','02_3','03_1','03_2','03_3','04_1']
  const file='export_stt_museum/assets/asbres/stages/originalrespos/chapter01/_dependencies/texture/effecttextures/Museum_projector_photo'+names[id]+'.png'
  const promise=(async()=>{
    const t=await new T.TextureLoader().loadAsync('/art/'+file)
    t.colorSpace=T.SRGBColorSpace
    return new T.MeshBasicMaterial({map:t})
  })().catch(()=>new T.MeshBasicMaterial({color:0x223344}))
  artTextures.set(id,promise)
  return promise
}

// Connected low box colliders mark small props omitted by the static export.
function propBounds(geometry){
  const p=geometry.attributes.position
  const nodes=new Map(),edges=[]
  for(let i=0;i<p.count;i++){
    const v=new T.Vector3().fromBufferAttribute(p,i)
    const key=v.toArray().map(n=>Math.round(n*1000)).join(',')
    if(!nodes.has(key))nodes.set(key,{v,links:new Set()})
    edges.push(nodes.get(key))
    if(i%3===2){
      for(const n of edges)for(const m of edges)n.links.add(m)
      edges.length=0
    }
  }
  const result=[]
  for(const node of nodes.values()){
    if(node.seen)continue
    const box=new T.Box3(),connected=new Set([node])
    for(const n of connected){
      box.expandByPoint(n.v)
      n.seen=true
      for(const link of n.links)connected.add(link)
    }
    const size=box.getSize(new T.Vector3())
    if(connected.size===8&&box.min.y<1.1&&box.max.y<3.55&&size.y>.6&&
       size.x>.25&&size.z>.25&&Math.max(size.x,size.z)<9)result.push(box)
  }
  return result
}

// Reconstructed furnishings fill identifiable empty exhibit volumes in the
// air-wall mesh. Ported verbatim from gallery.js.
async function dressRoom(group,matFor,furniture,extras=false){
  const sets=new Map()
  function add(id,x,y,z,w,h,d,angle=0){
    const g=new T.BoxGeometry(w,h,d)
    g.rotateY(angle);g.translate(x,y,z)
    if(!sets.has(id))sets.set(id,[])
    sets.get(id).push(g)
  }
  function display(id,x,y,z,width,angle){
    const frame=(id,w,h,depth,front,dy=0)=>add(id,x+front*Math.sin(angle),y+dy,z+front*Math.cos(angle),w,h,depth,angle)
    frame('oak',width+.32,width/2+.32,.115,0)
    frame('gold',width+.23,width/2+.23,.07,.068)
    frame('ink',width+.16,width/2+.16,.05,.11)
    frame('gold',width+.035,width/2+.035,.035,.14)
    frame(typeof id==='string'?id:'art'+id,width,width/2,.012,.17)
    frame('gold',width*.18,.088,.03,.065,-width/4-.31)
    frame('light',width*.68,.03,.08,.15,width/4+.29)
  }
  const pi=Math.PI
  for(const b of furniture){
    const {x,z}=b.getCenter(new T.Vector3())
    const {x:w,y:h,z:d}=b.getSize(new T.Vector3())
    if(group.name==='srd_Lobby_02'&&Math.abs(x)<10&&z>-4&&z<26)continue
    if(group.name==='srd_Lobby_01'&&x<1&&z>-31)continue
    const y=b.min.y
    const base=Math.min(.86,h*.71)
    add('oak',x,y+base/2,z,w*.92,base,d*.92)
    add('gold',x,y+base,z,w*.96,.038,d*.96)
    add('ink',x,y+base+.07,z,w*.86,.1,d*.86)
    if(h>1.25){
      const cap=Math.min(h-base-.11,1.3)
      add('oak',x,y+base+.11+cap/2,z,w*.7,cap,d*.7)
      add('gold',x,y+base+.11+cap,z,w*.74,.04,d*.74)
    }
  }
  if(group.name==='srd_Lobby_02'){
    for(const [i,z] of [2,19.8].entries()){
      const x=-.10
      add('ink',x,3.02,z,3.52,4.68,6.94)
      for(const [y,w,h,d,id] of [[.79,4,.23,7.4,'oak'],[.93,3.97,.04,7.37,'gold'],[1.09,3.94,.24,7.34,'oak'],[1.24,3.98,.045,7.38,'gold'],[5.1,3.98,.05,7.38,'gold'],[5.23,4,.17,7.4,'oak'],[5.36,4.02,.055,7.42,'gold']])
        add(id,x,y,z,w,h,d)
      for(const s of [-1,1]){
        for(const t of [-1,1]){
          add('gold',x+s*1.735,3.19,z+t*3.44,.082,3.87,.082)
          add('gold',x+s*1.68,3.19,z+t*3.48,.023,3.87,.023)
        }
        display(2*i+(s>0?1:0),x,2.97,z+s*3.47,2.94,s>0?0:pi)
        display(4+2*i+(s>0?1:0),x+s*1.76,3.04,z,5.67,s*pi/2)
        for(const t of [-1,1])add('gold',x+s*1.775,3.18,z+t*3.26,.027,3.82,.045)
        for(const t of [-1,1]){
          const px=s*5.7-.05,pz=z+2.52*t
          add('oak',px,1.04,pz,.72,.74,1.6)
          add('gold',px,1.43,pz,.75,.06,1.64)
          add('ink',px,2.26,pz,.59,1.61,1.47)
          add('gold',px,3.09,pz,.7,.07,1.6)
          add('light',px,3.15,pz,.59,.042,1.52)
        }
        display(i+8,s*9.61,3.18,z,6.3,-s*pi/2)
        add('oak',s*9.32,1.16,z,.8,.97,8.68)
        add('gold',s*9.32,1.66,z,.81,.04,8.69)
      }
    }
    for(const s of [-1,1])display(s>0?7:2,s*4.6,3.1,44.38,3.4,pi)
  }
  if(group.name==='srd_Lobby_01'){
    add('oak',0,1.3,-14.81,5.72,1.28,2.14)
    add('gold',0,1.98,-14.81,5.83,.09,2.23)
    add('ink',0,1.48,-15.905,5.26,.65,.04)
    display(0,0,3.14,-11.36,5,pi)
    for(const s of [-1,1]){
      display(s>0?2:3,s*10.48,3.21,-25,5.46,-s*pi/2)
      add('oak',s*10.25,1.29,-26.42,.62,1.21,4.8)
      add('gold',s*10.25,1.91,-26.42,.68,.05,4.85)
    }
  }
  if(group.name==='srd_ShowRoom'){
    for(let i=0;i<4;i++){
      display(i+2,-37.22,3.18,1+i*10,5.6,pi/2)
      display(i+6,-18.0,3.18,6+i*10,5.6,-pi/2)
    }
  }
  await Promise.all([...sets].map(async([id,geometries])=>{
    const material=/^art\d+$/.test(id)?await artMaterial(Number(id.slice(3))):matFor(id)
    const mesh=new T.Mesh(mergeGeometries(geometries),material)
    for(const g of geometries)g.dispose()
    mesh.receiveShadow=true
    mesh.castShadow=id==='oak'||id==='ink'
    group.add(mesh)
  }))
}

// Place the optional projector layer on the existing SRD cases. No second
// set of furniture, ground planes or colliders is created by this pass.
async function illuminateMuseum(group,scene,slides,warn){
  const uniforms=scene.userData.roomUniforms
  const fixtures=new T.Group(),screens=new T.Group()
  fixtures.name='MuseumLighting'
  screens.name='MuseumProjectors'
  scene.add(fixtures,screens)
  const trim=environmentMaterial(mat(0xcb9853,.54,.34),uniforms)
  const enamel=environmentMaterial(mat(0x17243c,.2,.48),uniforms)
  const lamp=environmentMaterial(scene.userData.lampMaterial,uniforms)
  const shadows=[]
  const batches=new Map()
  function box(parent,material,x,y,z,w,h,d,yaw=0){
    const g=new T.BoxGeometry(w,h,d)
    g.rotateY(yaw)
    g.translate(x,y,z)
    if(!batches.has(parent))batches.set(parent,new Map())
    const parts=batches.get(parent)
    if(!parts.has(material))parts.set(material,[])
    parts.get(material).push(g)
  }
  const cases=[]
  for(const prop of group.children){
    const id=prop.userData.layoutAsset
    if(/chair_04b/.test(id)){
      const bounds=new T.Box3().setFromObject(prop)
      const size=bounds.getSize(new T.Vector3()),center=bounds.getCenter(new T.Vector3())
      const g=new T.PlaneGeometry(size.x+.69,size.z+.64)
      g.rotateX(-Math.PI/2)
      g.translate(center.x,bounds.min.y+.016,center.z)
      shadows.push(g)
    }
    if(/cabinet_03b$/.test(id)&&Math.abs(prop.position.x)<4){
      cases.push(new T.Box3().setFromObject(prop))
    }
    if(/decopainting/.test(id)&&Math.abs(prop.position.x)<11&&prop.position.y<5){
      const {x,y,z}=prop.position,angle=prop.rotation.y
      const size=new T.Box3().setFromObject(prop).getSize(new T.Vector3())
      const w=Math.max(size.x,size.z)*.62
      const height=y+size.y*.5+.15
      box(fixtures,enamel,x+.105*Math.sin(angle),height,z+.105*Math.cos(angle),w+.09,.075,.19,angle)
      box(fixtures,lamp,x+.202*Math.sin(angle),height-.026,z+.202*Math.cos(angle),w,.031,.046,angle)
    }
  }
  if(shadows.length){
    const shadow=new T.Mesh(mergeGeometries(shadows),new T.ShaderMaterial({
      transparent:true,depthWrite:false,
      vertexShader:'varying vec2 p;void main(){p=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader:'varying vec2 p;void main(){vec2 d=max(abs(p)-vec2(.05,.53),0.);gl_FragColor=vec4(.005,.003,.016,.58*exp(-dot(d,d)*7.));}'
    }))
    fixtures.add(shadow)
    for(const g of shadows)g.dispose()
  }
  const clusters=[]
  for(const bounds of cases.sort((a,b)=>a.min.z-b.min.z)){
    const last=clusters.at(-1)
    if(last&&bounds.min.z<last.max.z+.08)last.union(bounds)
    else clusters.push(bounds)
  }
  const textures=new T.TextureLoader()
  async function panel(url,x,y,z,yaw,width,span){
    if(!url)return
    try{
      const map=await textures.loadAsync(url)
      map.colorSpace=T.SRGBColorSpace
      map.anisotropy=4
      const height=width*map.image.height/map.image.width
      const frame=(m,w,h,d,offset,dy=0)=>box(screens,m,
        x+Math.sin(yaw)*offset,y+dy,z+Math.cos(yaw)*offset,w,h,d,yaw)
      frame(enamel,span,3.22,.08,-.044,.16)
      for(const s of [-1,1]){
        const dx=s*(span*.5-.04)
        box(screens,trim,x+dx*Math.cos(yaw),y+.16,z-dx*Math.sin(yaw),.037,3.24,.04,yaw)
      }
      frame(enamel,width+.34,height+.34,.092,.035)
      frame(trim,width+.236,height+.236,.036,.089)
      frame(enamel,width+.164,height+.164,.027,.119)
      frame(trim,width+.04,height+.04,.018,.141)
      frame(trim,width*.19,.077,.02,.14,-height*.5-.264)
      const image=new T.Mesh(new T.PlaneGeometry(width,height),
        environmentMaterial(new T.MeshBasicMaterial({map}),uniforms))
      image.rotation.y=yaw
      image.position.set(x+.154*Math.sin(yaw),y,z+.154*Math.cos(yaw))
      screens.add(image)
    }catch(e){warn('展柜投影读取失败 '+url.split('/').at(-1))}
  }
  const pending=[]
  for(const [i,bounds] of clusters.entries()){
    const {x,z}=bounds.getCenter(new T.Vector3())
    const {x:w,z:d}=bounds.getSize(new T.Vector3())
    const low=bounds.min.y,high=bounds.max.y
    if(w<3||d<6)continue
    for(const sign of [-1,1]){
      const end=z+sign*d*.5,side=x+sign*w*.5
      box(fixtures,lamp,x,high-.57,end,2.47,.043,.07)
      box(fixtures,lamp,side,high-.57,z,.07,.043,4.62)
      for(const y of [low+.24,low+1.27,high-.12]){
        box(fixtures,trim,x,y,end,w+.018,.034,.028)
        box(fixtures,trim,side,y,z,.028,.034,d+.018)
      }
      const index=i*2+Number(sign>0)
      pending.push(panel(slides['art'+index],x,low+2.74,end,sign>0?0:Math.PI,3.1,w))
      pending.push(panel(slides['art'+(4+index)],side,low+2.74,z,sign*Math.PI/2,5.58,d))
    }
  }
  await Promise.all(pending)
  for(const [parent,parts] of batches)for(const [material,geometry] of parts){
    parent.add(new T.Mesh(mergeGeometries(geometry),material))
    for(const g of geometry)g.dispose()
  }
  if(screens.children.length){
    const toggle=document.getElementById('projector')
    document.getElementById('projectorRow').style.display='flex'
    toggle.onchange=()=>{screens.visible=toggle.checked}
    toggle.onchange()
  }
}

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
      bucket.items.push({sphere,bounds,matrix,distant:false,origin:prop.matrixWorld})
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
        if((distance>18&&(!frustum.intersectsSphere(sphere)||!frustum.intersectsBox(bounds)))||
          distance>Math.max(42,Math.min(310,sphere.radius*135))){
          stats.culled++
          continue
        }
        if(b.far)item.distant=distance>(item.distant?23:28)
        if(distance<28)casts=true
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
  const {loadPart}=createSrdSceneLoader(config,warn,scene)
  const museum=museumScene(config)
  const mirrored=layout.mirrored??(museum||layout.scene==='m305')
  const group=new T.Group()
  group.name='srd_layout'
  const templates=new Map()
  await Promise.all(Object.entries(layout.assets).map(async([stem,a])=>{
    if(a.sharedCollider)return
    try{
      const t=await loadPart({...a,name:stem,collider:/collider/i.test(stem)})
      // Collider FBXs may carry the same authored rotation as the stage.
      // StageData already supplies the complete root pose for these meshes.
      if(config.requiresLayout&&layout.layoutSource==='blocks'&&/collider/i.test(stem)){
        const node=t.root.children[0]
        node.position.setScalar(0)
        node.quaternion.identity()
        node.scale.setScalar(1)
      }
      // These prefabs replace the FBX author's root pose with the layout pose.
      // Applying both offsets displaces Minebox_03 by 8.88 m. Only the root
      // changes, never mesh-local child transforms or the separate lift.
      if(!a.source&&layout.scene==='m305'&&/^chap01_(?:prop_(?:minebox_0[13]|carton_01|underironplate_02|under_poster_18|understeelframe_01)|bd_under_furnacedome)_lod0$/.test(stem)){
        const authored=t.root.children[0]
        authored.position.setScalar(0)
        authored.quaternion.identity()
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
    clone.updateMatrixWorld(true)
    group.add(clone)
    if(/collider/i.test(inst.a))colliderClones.push(clone)
    count++
  }
  scene.add(group)
  group.updateMatrixWorld(true)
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
  if(museum)await illuminateMuseum(group,scene,config.exhibitArt||{},warn)
  let lift
  if(layout.scene==='m305'&&layout.lift&&collision){
    const car=await loadPart(layout.lift)
    lift=arenaLift(scene,collision,group,layout.lift.landing,car)
  }
  const prepareView=config.large?batchScenery(scene,group,templates):null
  return {group,count,lift,prepareView}
}

// Streaming world loader mirroring world.js semantics, consuming service scene manifests.
export async function loadSrdWorld(config,scene,warn,report,collision,renderer){
  const {loadPart}=createSrdSceneLoader(config,warn,scene)
  // shared atmosphere uniforms + base environment (same as gallery export path)
  scene.userData.roomUniforms={
    nightWeight:{value:1},
    distanceMist:{value:new T.Vector4(0,1,0,0)},verticalMist:{value:new T.Vector4(0,1,0,0)},
    mistHeight:{value:new T.Vector2(0,1)},surfaceScale:{value:new T.Vector2(1,1)},
    upperMist:{value:new T.Color()},lowerMist:{value:new T.Color()}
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
  if(!scene.userData.lampMaterial)scene.userData.lampMaterial=new T.MeshBasicMaterial({color:0xffffff})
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
    let airwall=null
    const colliderMeshes=[]
    for(const part of c.parts){
      const data=await loadPart(part)
      group.add(data.root)
      if(part.collider){
        for(const mesh of data.meshes){
          if(!airwall&&/airwall/i.test(part.name))airwall=mesh
          colliderMeshes.push({mesh,part})
        }
      }
    }
    if(airwall){
      const fm=furnitureMaterials()
      scene.userData.lampMaterial=fm.get('light')
      const matFor=id=>fm.get(id)||fm.get('oak')
      await dressRoom(group,matFor,propBounds(airwall.geometry))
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
  const museum=museumScene(config)
  if(museum&&!scene.getObjectByName('MarbleReflection'))installReflection(scene)
  // authoritative layout instances replace prefix-enumerated parts when present
  let layoutInfo=null
  if(config.layout?.instances){
    layoutInfo=await loadSrdLayoutInstances(config.layout,config,scene,warn,collision)
    if(config.requiresLayout)report(config.name,layoutInfo.count,config.layout.stats.placements,0)
    else report(config.name+' · 布局实例 '+layoutInfo.count,1,1,0)
  }
  return {chunks,loaded,update,spawn,layoutInfo,museum}
}
