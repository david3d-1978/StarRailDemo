import * as T from 'three'
import {buildModel,buildTexture} from './srd.js'
import {Reflector} from 'three/addons/objects/Reflector.js'
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {bakeCollision} from './collision.js'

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

export function createSrdSceneLoader(config,warn){
  // museum hall treatments (vault/pool/wash/marble inlay) only apply to the museum;
  // other scenes render straight PBR with the game's own packed-channel values
  const isMuseumScene=config.layout?config.layout.scene==='museum':(config.parts||[]).some(pt=>/int_museum/.test(pt.name||''))
  const texCache=new Map()
  async function tex(ref,srgb){
    if(!ref?.url)return null
    if(!texCache.has(ref.url))texCache.set(ref.url,(async()=>{
      const buf=await (await get(ref.url)).arrayBuffer()
      return buildTexture(buf,{srgb})
    })().catch(e=>{warn('贴图失败 '+e.message);return null}))
    return texCache.get(ref.url)
  }

  // find real material key in the service manifest by substring
  function materialKeyFor(slot){
    const needle=slotMaterial[slot]
    if(!needle)return null
    for(const key of Object.keys(config.materials||{})){
      if(key.toLowerCase().includes(needle))return key
    }
    return null
  }

  // materials: build lazily per real material name — gallery packedMaterial port.
  // Unity material floats/colors arrive in the service manifest, so the gains are
  // the game's own values, same as the export pipeline.
  const matCache=new Map()
  async function materialFor(name){
    if(matCache.has(name))return matCache.get(name)
    const def=config.materials?.[name]
    const promise=(async()=>{
      const slot=slotOf(name)
      const fl=def?.floats||{},co=def?.colors||{}
      const data={
        albedo:fl._AlbedoScale??1,
        smoothness:fl._SmoothnessScale??1,
        metal:fl._MetallicScale??fl._MetalScale??1,
        ssr:fl._EnableSSR===1,
        tint:co._BaseColor||co._TintColor||co._Color||null,
      }
      const [metal,rough]=({
        stone:[0,.36],cool:[0,.85],warm:[0,.86],wood:[.1,.55],ceiling:[.08,.63],
        panels:[.6,.48],trim:[.93,.31],roof:[.68,.52],sign:[.61,.54],glass:[.05,.1]
      })[slot]||[0,.62]
      const m=new T.MeshStandardMaterial({name,side:T.DoubleSide,roughness:rough,metalness:0})
      if(slot==='stone')m.color.set(0x99afbd)
      if(slot==='cool')m.color.set(0xabc1db)
      if(slot==='warm')m.color.set(0xccaa94)
      if(data.tint)m.color.setRGB(data.tint[0],data.tint[1],data.tint[2])
      m.color.multiplyScalar(data.albedo)
      if(slot==='glass'){
        m.transparent=true;m.opacity=.18;m.depthWrite=false
      }
      if(def){
        const [map,normal]=await Promise.all([tex(def.map,true),tex(def.normal,false)])
        if(map)m.map=map
        if(normal){m.normalMap=normal;m.normalScale.setScalar(slot==='trim'?.94:.8)}
      }
      // packed-channel shader: metalness from albedo alpha, roughness from normal alpha,
      // plus the marble hall treatment (tile seams, inlay, pool wash, exhibit AO).
      m.customProgramCacheKey=()=>slot+'-srd'+(isMuseumScene?'-mus':'-gen')
      m.onBeforeCompile=shader=>{
        if(slot==='stone'&&isMuseumScene)shader.defines.MARBLE=1
        if(isMuseumScene)shader.defines.HALLTREAT=1
        shader.vertexShader='varying vec3 hallPos;\n'+shader.vertexShader.replace('#include <begin_vertex>',
          '#include <begin_vertex>\n hallPos=(modelMatrix*vec4(position,1.)).xyz;')
        shader.uniforms.smoothGain={value:isMuseumScene?data.smoothness:data.smoothness*.5}
        shader.uniforms.metalGain={value:isMuseumScene?metal*data.metal:0}
        shader.fragmentShader='uniform float smoothGain, metalGain; varying vec3 hallPos;\n'+shader.fragmentShader
          .replace('#include <roughnessmap_fragment>',`
            float roughnessFactor = roughness;
            #ifdef USE_NORMALMAP
              float polish=texture2D(normalMap,vNormalMapUv).a;
              roughnessFactor=mix(roughness,clamp(1.-polish*smoothGain,.18,.98),.72);
            #endif
          `)
          .replace('#include <metalnessmap_fragment>',`
            float metalnessFactor=diffuseColor.a*metalGain;
            diffuseColor.a=1.;
          `)
          .replace('#include <opaque_fragment>',`
            float underGallery=smoothstep(7.,13.,abs(hallPos.x));
            float sky=1.-smoothstep(25.,35.,abs(hallPos.z-13.));
            float vault=.61+.39*sky*(1.-underGallery);
            float pool=pow(max(0.,cos((hallPos.z+.45)*.347)),4.);
            float foot=mix(.52,1.,smoothstep(.66,1.52,hallPos.y));
            float wash=exp(-.45*abs(hallPos.y-3.6))*pow(max(0.,cos(hallPos.z*1.12-1.6)),6.);
            float wall=1.-abs(normalize(cross(dFdx(hallPos),dFdy(hallPos))).y);
            #ifdef HALLTREAT
            outgoingLight*=mix(vec3(.70,.77,1.),vec3(1.18,1.07,.92),pool*.72+sky*.28)*vault*foot;
            outgoingLight+=diffuseColor.rgb*vec3(1.05,.64,.28)*wash*wall;
            #endif
            #ifdef MARBLE
              vec2 tile=hallPos.xz/1.8;
              vec2 seam=abs(fract(tile+.5)-.5)/max(fwidth(tile),vec2(.0001));
              float grid=1.-smoothstep(.08,.83,min(seam.x,seam.y));
              float inlay=1.-smoothstep(.012,.024,abs(abs(hallPos.x)-2.94));
              vec3 polished=totalDiffuse+min(totalSpecular,vec3(.024));
              vec2 exhibit=abs(vec2(hallPos.x+.1,min(abs(hallPos.z-2.),abs(hallPos.z-19.8))))-vec2(2.,3.7);
              float ao=1.-.55*exp(-length(max(exhibit,0.))*3.);
              outgoingLight=polished*vec3(.71,.80,.94)*vault*(.78+.34*pool)*ao;
              outgoingLight*=1.-.36*grid;
              outgoingLight=mix(outgoingLight,vec3(.53,.32,.115),inlay*sky);
            #endif
            #include <opaque_fragment>
          `)
        if(data.ssr&&(slot==='stone'||slot==='wood')){
          shader.fragmentShader=shader.fragmentShader.replace('#include <dithering_fragment>',`
            #include <dithering_fragment>
            if(wall<.015)gl_FragColor.a=.1+.55*roughnessFactor;
          `)
        }
      }
      // gallery mist injection (shared uniforms in scene.userData.roomUniforms)
      const uniforms=window.__scene?.userData?.roomUniforms
      if(uniforms){
        const compile=m.onBeforeCompile
        const key=m.customProgramCacheKey()
        m.customProgramCacheKey=()=>key+'-gallery'
        m.onBeforeCompile=function(shader,renderer){
          compile.call(this,shader,renderer)
          Object.assign(shader.uniforms,uniforms)
          shader.vertexShader='varying float roomHeight;\n'+shader.vertexShader.replace(
            '#include <worldpos_vertex>','#include <worldpos_vertex>\n roomHeight=(modelMatrix*vec4(transformed,1.)).y;')
          shader.fragmentShader=`varying float roomHeight;
            uniform vec4 distanceMist, verticalMist;
            uniform vec2 mistHeight, surfaceScale;
            uniform vec3 upperMist, lowerMist;
          `+shader.fragmentShader.replace('#include <fog_fragment>',`
            #ifdef USE_FOG
              if(distanceMist.w<.5){
                #include <fog_fragment>
              }else{
                float a=clamp((vFogDepth-distanceMist.x)/distanceMist.y,0.,1.);
                float b=clamp((vFogDepth-verticalMist.x)/verticalMist.y,0.,1.);
                float h=clamp((roomHeight-mistHeight.x)/mistHeight.y,0.,1.);
                float opticalDepth=distanceMist.z*a;
                float heightDepth=verticalMist.z*h*b;
                gl_FragColor.rgb=mix(gl_FragColor.rgb,upperMist,1.-exp(-opticalDepth*opticalDepth));
                gl_FragColor.rgb=mix(gl_FragColor.rgb,lowerMist,1.-exp(-heightDepth*heightDepth));
              }
            #endif
          `)
          if(m.isMeshStandardMaterial)shader.fragmentShader=shader.fragmentShader.replace(
            '#include <transmission_fragment>',
            'totalDiffuse*=surfaceScale.x;totalSpecular*=surfaceScale.y;\n#include <transmission_fragment>')
        }
      }
      m.userData.slot=slot
      m.userData.def=def
      return m
    })()
    matCache.set(name,promise)
    return promise
  }

  async function loadPart(part){
    const buf=await (await get(part.mesh)).arrayBuffer()
    const {root,meshes}=buildModel(buf)
    for(const mesh of meshes){
      mesh.receiveShadow=true
      mesh.castShadow=!part.collider
      const names=mesh.userData.materialNames
      const slots=slotsForMesh(mesh.name)
      const mats=[mesh.material].flat()
      // stem fallback: scenes like m305 use deterministic naming — the material is
      // "M_"+mesh stem with the lod digit dropped (bleachers_01_Lod0 -> M_Chap01_BD_M305_bleachers_01_Lod)
      const stemKey=(()=>{
        const base=mesh.name.replace(/_?lod\d*$/i,'')
        const cand='m_'+base
        return Object.keys(config.materials||{}).find(k=>k.toLowerCase()===cand.toLowerCase())
          ||Object.keys(config.materials||{}).find(k=>k.toLowerCase().includes(base.toLowerCase().replace(/^chap01_/,'')))
      })()
      const built=await Promise.all(mats.map((_,i)=>{
        const realName=names[i]||(slots&&slots[i]?materialKeyFor(slots[i]):null)||stemKey
        return realName?materialFor(realName):null
      }))
      for(let i=0;i<mats.length;i++){
        if(built[i])mats[i]=built[i]
        else mats[i].visible=false
      }
      mesh.material=mats.length>1?mats:mats[0]
      if(part.collider)mesh.visible=false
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

// Layout-driven instance rendering: authoritative placements from design data.
// Each unique asset is converted once (mesh blob -> template), instances clone the
// template sharing geometry/materials, then apply world transform from the layout.
export async function loadSrdLayoutInstances(layout,config,scene,warn,collision){
  const {loadPart,materialFor}=createSrdSceneLoader(config,warn)
  const group=new T.Group()
  group.name='srd_layout'
  const templates=new Map()
  await Promise.all(Object.entries(layout.assets).map(async([stem,a])=>{
    try{
      const t=await loadPart({name:stem,mesh:a.mesh,collider:/collider/i.test(stem)})
      // server-verified material binding: apply the matched material to every visible
      // submesh — fbx containers carry no slot names, so the client fallback chain
      // (slot table/stem guessing) is unreliable for props.
      if(a.mats||a.mat){
        // authentic per-slot bindings (mats array, ordered by submesh) take priority;
        // single-material fill is the fallback for stem-matched assets
        const slotMats=a.mats?await Promise.all(a.mats.map(n=>n?materialFor(n).catch(()=>null):null)):null
        const fill=a.mat?await materialFor(a.mat):null
        t.root.traverse(o=>{
          if(!o.isMesh)return
          const mats=[o.material].flat()
          o.material=mats.map((x,i)=>{
            if(slotMats&&slotMats[i])return slotMats[i]
            if(slotMats&&a.mats[i]==='')return x // unresolved authentic slot stays as-is
            return x.visible===false?(fill||slotMats?.find(Boolean)||x):x
          })
          if(o.material.length===1)o.material=o.material[0]
        })
      }
      templates.set(stem,t)
    }catch(e){warn('布局资产失败 '+stem+' '+e.message)}
  }))
  let count=0
  const colliderClones=[]
  for(const inst of layout.instances){
    const t=templates.get(inst.a)
    if(!t)continue
    const clone=t.root.clone(true)
    clone.position.fromArray(inst.pos)
    if(inst.rotY)clone.rotation.y=T.MathUtils.degToRad(inst.rotY)
    if(inst.rotX)clone.rotation.x=T.MathUtils.degToRad(inst.rotX)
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
      clone.traverse(o=>{
        if(!o.isMesh)return
        const was=o.visible
        o.visible=true
        try{
          const tree=bakeCollision(o)
          // airwalls are game-flow fences that block open-looking space; skip them so
          // walking follows visible geometry (experiment: concrete+visual ground suffice)
          if(/airwall/i.test(clone.userData.layoutAsset)){/* not baked */}
          else if(/camera/i.test(clone.userData.layoutAsset))collision.camera.add(tree)
          else collision.trees.add(tree)
        }catch(e){}
        o.visible=was
      })
    }
    // visible ground truth: walking surfaces baked from visible ground meshes
    group.traverse(o=>{
      if(!o.isMesh||!o.visible)return
      if(!/grd|floor|ground|bleacher/i.test(o.name))return
      if(o.userData._layoutBaked)return
      o.userData._layoutBaked=true
      try{collision.trees.add(bakeCollision(o))}catch(e){}
    })
  }
  return {group,count}
}

// Streaming world loader mirroring world.js semantics, consuming service scene manifests.
export async function loadSrdWorld(config,scene,warn,report,collision,renderer){
  const {loadPart}=createSrdSceneLoader(config,warn)
  // shared atmosphere uniforms + base environment (same as gallery export path)
  scene.userData.roomUniforms={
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
  // marble floor reflection — museum-specific hand-tuned plane
  const isMuseum=chunks.some(c=>c.key.startsWith('Lobby'))
  if(isMuseum&&!scene.getObjectByName('MarbleReflection')){
    const reflect=new Reflector(new T.PlaneGeometry(34.8,84),{
      textureWidth:640,textureHeight:360,multisample:0,clipBias:.001
    })
    reflect.rotation.x=-Math.PI/2
    reflect.position.set(0,.675,2.5)
    reflect.material.transparent=true
    reflect.material.depthWrite=false
    reflect.name='MarbleReflection'
    reflect.material.uniforms.reflectivity={value:.28}
    reflect.material.fragmentShader='uniform float reflectivity;\n'+reflect.material.fragmentShader.replace(
      'vec4( blendOverlay( base.rgb, color ), 1.0 )','vec4( min(base.rgb,vec3(1.3)), reflectivity*mix(.46,1.,smoothstep(1.,8.,vUv.w)) )')
      .replace('vec4 base = texture2DProj( tDiffuse, vUv );',`
        vec2 projected=vUv.xy/vUv.w;
        vec2 blur=vec2(.001,.0025)*clamp(vUv.w*.24,.6,2.5);
        vec4 base=texture2D(tDiffuse,projected)*.36;
        base+=.16*(texture2D(tDiffuse,projected+blur)+texture2D(tDiffuse,projected-blur)
            +texture2D(tDiffuse,projected+vec2(blur.x,-blur.y))
            +texture2D(tDiffuse,projected+vec2(-blur.x,blur.y)));
      `)
    scene.add(reflect)
  }
  // authoritative layout instances replace prefix-enumerated parts when present
  let layoutInfo=null
  if(config.layout?.instances){
    layoutInfo=await loadSrdLayoutInstances(config.layout,config,scene,warn,collision)
    report(config.name+' · 布局实例 '+layoutInfo.count,1,1,0)
  }
  return {chunks,loaded,update,spawn,layoutInfo}
}
