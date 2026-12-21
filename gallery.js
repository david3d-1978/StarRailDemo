import * as T from 'three'
import {OBJLoader} from 'three/addons/loaders/OBJLoader.js'
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js'
import {Reflector} from 'three/addons/objects/Reflector.js'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {bakeCollision} from './collision.js'

const mat=(color,metalness=0,roughness=.6)=>new T.MeshStandardMaterial({color,metalness,roughness,side:T.DoubleSide})

// Shared by existing and subsequently streamed rooms. Retain the stock fog
// path for hand-tuned presets and the original material program cache key.
export function environmentMaterial(m,uniforms){
  const compile=m.onBeforeCompile
  const key=m.customProgramCacheKey()
  m.customProgramCacheKey=()=>key+'-gallery'
  m.onBeforeCompile=function(shader,renderer){
    compile.call(this,shader,renderer)
    Object.assign(shader.uniforms,uniforms)
    shader.vertexShader='varying float roomHeight;\n'+shader.vertexShader.replace(
      '#include <worldpos_vertex>',`#include <worldpos_vertex>
        vec4 localPos=vec4(transformed,1.);
        #ifdef USE_INSTANCING
          localPos=instanceMatrix*localPos;
        #endif
        roomHeight=(modelMatrix*localPos).y;`)
    shader.fragmentShader=`
      varying float roomHeight;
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
  return m
}

// The exported alpha planes contain material data, not transparency.
export function packedMaterial(id,data,map,normalMap){
  const m=mat(0xffffff,0,.73)
  m.map=map
  m.normalMap=normalMap
  m.normalScale.setScalar(id==='trim' ? .94 : .8)
  m.name=id
  if(id==='stone')m.color.set(0x99afbd)
  if(id==='cool')m.color.set(0xabc1db)
  if(id==='warm')m.color.set(0xccaa94)
  if(data.tint)m.color.setRGB(data.tint.r,data.tint.g,data.tint.b)
  m.color.multiplyScalar(data.albedo)
  const [metal,rough]=({
    stone:[0,.36],cool:[0,.85],warm:[0,.86],wood:[.1,.55],ceiling:[.08,.63],
    panels:[.6,.48],trim:[.93,.31],roof:[.68,.52],sign:[.61,.54]
  })[id]||[.72,.55]
  m.roughness=data.roughness??rough
  m.customProgramCacheKey=()=>id
  m.onBeforeCompile=shader=>{
    if(id==='stone')shader.defines.MARBLE=1
    shader.vertexShader='varying vec3 hallPos;\n'+shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\n hallPos=(modelMatrix*vec4(position,1.)).xyz;')
    shader.uniforms.smoothGain={value:data.smoothness}
    shader.uniforms.metalGain={value:(data.metalness??metal)*data.metal}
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
        outgoingLight*=mix(vec3(.70,.77,1.),vec3(1.18,1.07,.92),pool*.72+sky*.28)*vault*foot;
        float wall=1.-abs(normalize(cross(dFdx(hallPos),dFdy(hallPos))).y);
        outgoingLight+=diffuseColor.rgb*vec3(1.05,.64,.28)*wash*wall;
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
    // Opaque HDR target: reserve alpha below .7 for floor roughness. The
    // colour buffer still stores unblended linear light, even at MSAA edges.
    if(data.ssr&&(id==='stone'||id==='wood')){
      shader.fragmentShader=shader.fragmentShader.replace('#include <dithering_fragment>',`
        #include <dithering_fragment>
        if(wall<.015)gl_FragColor.a=.1+.55*roughnessFactor;
      `)
    }
  }
  return m
}

// Both lobby meshes combine wall panels and stairs in slot 0. Classify
// complete triangles by flight width, rise and run, including the return flights.
export function splitStairs(mesh,wall,tread,riser,skirting,slot=0){
  // SRD stores indexed multi-material meshes. Expand before assigning UVs so
  // adjacent risers, treads and wall panels never share a modified vertex.
  if(mesh.geometry.index)mesh.geometry=mesh.geometry.toNonIndexed()
  const g=mesh.geometry,{position:p,uv}=g.attributes
  const palette=[wall].flat()
  const {start:first,count}=g.groups.find(q=>q.materialIndex===slot)??{start:0,count:p.count}
  const other=g.groups.filter(q=>q.materialIndex!==slot)
  const batches=[[],[],[],[]],box=new T.Box3(),point=new T.Vector3(),size=new T.Vector3(),center=new T.Vector3()
  for(let i=first;i<first+count;i+=3){
    box.makeEmpty()
    for(let j=i;j<i+3;j++)box.expandByPoint(point.fromBufferAttribute(p,j))
    box.getSize(size)
    box.getCenter(center)
    const width=Math.max(size.x,size.z),depth=Math.min(size.x,size.z)
    const side=size.z>size.x
    const flight=side
      ? (center.z< -11&&center.z> -18&&width>2.72&&width<2.81)||
        (center.z>40&&center.z<45&&Math.abs(width-3.68)<.02)
      : (center.z>30&&center.z<37.4&&Math.abs(width-4.37)<.02)||
        (center.z< -39.7&&center.z> -41.8&&Math.abs(width-22.46)<.04)
    const t=flight&&depth>.32&&depth<.44&&size.y<.025
    const r=flight&&depth<.025&&size.y>.10&&size.y<.17
    const base=Math.abs(box.min.y-.67)<.002&&width>1.15&&
      (Math.abs(box.max.y-.91)<.002||Math.abs(box.max.y-1.001)<.002)
    batches[t?1:r?2:base?3:0].push(i,i+1,i+2)
    if(!t&&!r&&!base)continue
    const uphill=side?(center.z<0?(center.z> -14?1:-1):Math.sign(center.x)):1
    const axis=t?(side?'x':'z'):'y'
    for(let j=i;j<i+3;j++){
      point.fromBufferAttribute(p,j)
      const v=(point[axis]-box.min[axis])/size[axis]
      uv.setXY(j,(side?point.z:point.x)/2,t&&uphill<0?1-v:v)
    }
  }
  const ids=batches.flat()
  g.clearGroups()
  let start=0
  batches.forEach((batch,i)=>{
    if(batch.length)g.addGroup(start,batch.length,i===0?slot:palette.length+i-1)
    start+=batch.length
  })
  for(const q of other){
    g.addGroup(ids.length,q.count,q.materialIndex)
    for(let j=0;j<q.count;j++)ids.push(q.start+j)
  }
  g.setIndex(ids)
  mesh.material=[...palette,tread,riser,skirting]
}

export function stairMaterial(stone,id){
  const top=id==='tread',base=id==='skirting'
  const m=mat(top?0xb6c0d2:base?0x837b84:0x8793ac,.08,top ? .42 : .58)
  m.map=stone.map
  m.customProgramCacheKey=()=>'marble-'+id
  m.onBeforeCompile=shader=>{
    shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
      float along=clamp(vMapUv.y,0.,1.);
      vec2 marbleUV=vec2(vMapUv.x,along*${top?'.19':'.07'}+roomHeight*.37);
      diffuseColor.rgb*=texture2D(map,marbleUV).rgb;
      ${top?`
        diffuseColor.rgb*=1.-.42*smoothstep(.56,1.,along);
        float aa=min(.12,fwidth(along)*.65);
        float trim=1.-smoothstep(.012,.025+aa,abs(along-.068));
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.74,.47,.19),trim);
      `:base?`
        float band=1.-smoothstep(.02,.045+fwidth(along),abs(along-.84));
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.57,.34,.12),band);
      `:`
        diffuseColor.rgb*=.64+.36*smoothstep(0.,.52,along);
        diffuseColor.rgb*=1.-.42*smoothstep(.76,1.,along);
      `}
    `)
  }
  return m
}

export function gallery(config,scene,renderer,request){
  const uniforms=scene.userData.roomUniforms={
    distanceMist:{value:new T.Vector4(0,1,0,0)},verticalMist:{value:new T.Vector4(0,1,0,0)},
    mistHeight:{value:new T.Vector2(0,1)},surfaceScale:{value:new T.Vector2(1,1)},
    upperMist:{value:new T.Color()},lowerMist:{value:new T.Color()}
  }
  const pmrem=new T.PMREMGenerator(renderer)
  const room=new RoomEnvironment()
  scene.environment=pmrem.fromScene(room,.04).texture
  scene.environmentIntensity=.42
  pmrem.dispose()
  room.dispose()
  scene.fog=new T.FogExp2(0x7086a1,.012)
  const textures=new T.TextureLoader()
  async function texture(file,color){
    const t=await textures.loadAsync(file.url)
    t.colorSpace=color?T.SRGBColorSpace:T.NoColorSpace
    t.wrapS=t.wrapT=T.RepeatWrapping
    t.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy())
    return t
  }
  const materials=new Map([
    ['gold',mat(0xc49856,.73,.32)],['bronze',mat(0x604536,.53,.45)],
    ['glass',new T.MeshBasicMaterial({color:new T.Color(1.13,1.72,2.3),side:T.DoubleSide})],
    ['oak',mat(0x4c2c27,.12,.55)],['ink',mat(0x142137,.22,.42)],
    ['light',new T.MeshBasicMaterial({color:new T.Color(3.8,2.5,1.12)})],
    ['rug',rugMaterial()]
  ])
  for(const material of materials.values())environmentMaterial(material,uniforms)
  scene.userData.lampMaterial=materials.get('light')
  async function surface(id){
    if(!materials.has(id)){
      const d=config.surfaces[id]
      if(!d)throw Error('未定义场景材质 '+id)
      materials.set(id,Promise.all([texture(d.map,true),d.normal?texture(d.normal,false):null])
        .then(([map,normal])=>{
          if(d.tablet){
            // Several inventory icons contain a wide transparent margin.
            const width=Math.min(1,520/map.image.width)
            map.offset.x=(1-width)/2
            map.repeat.x=width
            return new T.MeshBasicMaterial({map,alphaTest:.48,side:T.DoubleSide})
          }
          if(d.history||id.startsWith('art'))return new T.MeshBasicMaterial({map})
          return packedMaterial(id,d,map,normal)
        })
        .then(m=>environmentMaterial(m,uniforms))
        .catch(e=>{materials.delete(id);throw e}))
    }
    return materials.get(id)
  }
  const parse=async file=>new OBJLoader().parse(await (await request(file.url)).text())
  const stairGroups=/Lobby_(?:01b_Lod0_0|02a_Lod0_0|01a_Lod0_1|02_Railing_Lod0_3)$/
  async function loadPart({model,slots,position,angle=0}){
    const [part,palette]=await Promise.all([parse(model),Promise.all(slots.map(surface))])
    if(part.children.some(o=>stairGroups.test(o.name))){
      const stone=await surface('stone')
      if(!materials.has('tread'))for(const id of ['tread','riser','skirting'])
        materials.set(id,environmentMaterial(stairMaterial(stone,id),uniforms))
    }
    if(position)part.position.fromArray(position)
    part.rotation.y=angle
    part.traverse(o=>{
      if(!o.isMesh)return
      const index=Number(o.name.split('_').at(-1))
      const material=palette[index]
      if(!material)throw Error('子网格缺少材质 '+o.name)
      o.material.dispose()
      o.material=material
      if(stairGroups.test(o.name)){
        splitStairs(o,material,materials.get('tread'),materials.get('riser'),materials.get('skirting'))
      }
      o.receiveShadow=true
    })
    return part
  }
  async function collider(files,group,furniture){
    const root=new T.Group()
    const objects=await Promise.all(files.map(parse))
    root.add(...objects)
    files.forEach((file,i)=>{
      if(group&&file.name.includes('Ground_Carpet'))carpets(group,objects[i],materials.get('rug'))
      if(furniture)objects[i].traverse(o=>{if(o.isMesh)furniture.push(...propBounds(o.geometry))})
    })
    const tree=bakeCollision(root)
    root.traverse(o=>{if(o.isMesh){o.geometry.dispose();o.material.dispose()}})
    return tree
  }
  installReflection(scene)
  return async chunk=>{
    const group=new T.Group()
    const furniture=[]
    const [parts,tree,walls,camera]=await Promise.all([
      Promise.all(chunk.parts.map(loadPart)),collider(chunk.floors,group),collider(chunk.walls,null,furniture),
      collider(chunk.camera.length?chunk.camera:chunk.walls)
    ])
    group.name=chunk.key
    group.add(...parts)
    await dressRoom(group,surface,furniture,!!config.surfaces.tablet0)
    return {group,tree,walls,camera}
  }
}

// Ground_Carpet supplies the footprint but no visible carpet was exported.
function rugMaterial(){
  const canvas=document.createElement('canvas')
  canvas.width=512;canvas.height=1024
  const c=canvas.getContext('2d')
  c.fillStyle='#6f2430'
  c.fillRect(0,0,512,1024)
  for(const [offset,width,color] of [[4,7,'#301926'],[11,4,'#d09960'],[22,2,'#dfb874'],[38,3,'#ad7046'],[44,1,'#c39863']]){
    c.lineWidth=width;c.strokeStyle=color
    c.strokeRect(offset,offset,512-2*offset,1024-2*offset)
  }
  for(let y=0;y<8;y++)for(let x=0;x<4;x++){
    c.save();c.translate(64+x*128,64+y*128);c.rotate(Math.PI/4)
    c.strokeStyle='#8b3540';c.lineWidth=2
    c.strokeRect(-41,-41,82,82)
    c.fillStyle='#9c4750';c.fillRect(-4,-4,8,8)
    c.restore()
  }
  for(const x of [38,474])for(const y of [45,512,979]){
    c.save();c.translate(x,y);c.rotate(Math.PI/4)
    c.fillStyle='#d5a266';c.fillRect(-9,-9,18,18)
    c.restore()
  }
  const map=new T.CanvasTexture(canvas)
  map.anisotropy=8
  map.colorSpace=T.SRGBColorSpace
  return new T.MeshStandardMaterial({map,roughness:.92})
}

function carpets(group,root,material){
  root.traverse(o=>{
    if(!o.isMesh)return
    const p=o.geometry.attributes.position
    for(let i=0;i+5<p.count;i+=6){
      const bounds=new T.Box3()
      for(let j=i;j<i+6;j++)bounds.expandByPoint(new T.Vector3().fromBufferAttribute(p,j))
      const size=bounds.getSize(new T.Vector3())
      const mesh=new T.Mesh(new T.PlaneGeometry(Math.min(size.x,size.z),Math.max(size.x,size.z)),material)
      mesh.rotation.x=-Math.PI/2
      if(size.x>size.z)mesh.rotation.z=Math.PI/2
      bounds.getCenter(mesh.position)
      mesh.position.y+=.012
      mesh.receiveShadow=true
      group.add(mesh)
    }
  })
}

export function installReflection(scene){
  // A single reduced-resolution pass for the continuous marble floor.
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

// Reconstructed furnishings fill identifiable empty exhibit volumes in the
// air-wall mesh. The framed artwork is from the local projector textures.
async function dressRoom(group,surface,furniture,extras){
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
    if(group.name==='Lobby_02'&&Math.abs(x)<10&&z>-4&&z<26)continue
    if(group.name==='Lobby_01'&&x<1&&z>-31)continue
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
  if(group.name==='Lobby_02'){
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
        // These narrow cases sit on the footprints along both carpet lanes.
        for(const t of [-1,1]){
          const px=s*5.7-.05,pz=z+2.52*t
          add('oak',px,1.04,pz,.72,.74,1.6)
          add('gold',px,1.43,pz,.75,.06,1.64)
          add('ink',px,2.26,pz,.59,1.61,1.47)
          add('gold',px,3.09,pz,.7,.07,1.6)
          add('light',px,3.15,pz,.59,.042,1.52)
          for(const face of [-1,1]){
            add('gold',px,2.24,pz+face*.74,.49,.73,.025)
            add('ink',px,2.24,pz+face*.76,.46,.69,.022)
            if(extras){
              const item=i*4+(s>0?0:2)+(t>0?1:0)
              add('tablet'+item,px,2.25,pz+face*.782,.42,.365,.006,face<0?pi:0)
              add('light',px,1.976,pz+face*.783,.14,.008,.01)
            }
          }
          const item=i*4+(s>0?0:2)+(t>0?1:0)
          display(extras?'history'+item%3:(i*2+(t>0?8:5))%10,px-.296*s,2.29,pz,1.06,-s*pi/2)
        }
        display(i+8,s*9.61,3.18,z,6.3,-s*pi/2)
        add('oak',s*9.32,1.16,z,.8,.97,8.68)
        add('gold',s*9.32,1.66,z,.81,.04,8.69)
      }
    }
    for(const s of [-1,1])display(s>0?7:2,s*4.6,3.1,44.38,3.4,pi)
  }
  if(group.name==='Lobby_01'){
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
  if(group.name==='ShowRoom'){
    for(let i=0;i<4;i++){
      display(i+2,-37.22,3.18,1+i*10,5.6,pi/2)
      display(i+6,-18.0,3.18,6+i*10,5.6,-pi/2)
    }
  }
  await Promise.all([...sets].map(async([id,geometries])=>{
    const mesh=new T.Mesh(mergeGeometries(geometries),await surface(id))
    for(const g of geometries)g.dispose()
    mesh.receiveShadow=true
    mesh.castShadow=id==='oak'||id==='ink'
    group.add(mesh)
  }))
}

// Connected low box colliders mark small props omitted by the static export.
// Leave pillars, walls, non-box shapes and the authored display bays untouched.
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
