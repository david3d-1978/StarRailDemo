import * as T from 'three'

// SRD1 container: magic(4) u32 headerLen, JSON header, 16-aligned binary region.
export function parseSrd(buf){
  const dv=new DataView(buf)
  if(dv.getUint32(0,false)!==0x31524453&&String.fromCharCode(...new Uint8Array(buf,0,4))!=='SRD1')throw Error('不是 SRD1 数据')
  const hl=dv.getUint32(4,true)
  const header=JSON.parse(new TextDecoder().decode(new Uint8Array(buf,8,hl)))
  let binStart=8+hl
  binStart=(binStart+15)&~15
  const region=(ref)=>new Uint8Array(buf,binStart+ref.off,ref.len)
  const regionBuf=(ref)=>buf.slice(binStart+ref.off,binStart+ref.off+ref.len)
  return {header,region,regionBuf}
}

// ---- mesh: build Object3D/Bone tree + BufferGeometry + Skeleton ----
export function buildModel(buf){
  const {header,regionBuf}=parseSrd(buf)
  const nodes=header.nodes.map(n=>{
    const o=new T.Bone()
    // everything hangs off the same hierarchy; mark all as Object3D, bones get converted later by Skeleton binding
    o.name=n.name
    o.position.fromArray(n.pos)
    o.quaternion.fromArray(n.rot)
    o.scale.fromArray(n.scale)
    return o
  })
  header.nodes.forEach((n,i)=>{
    if(n.parent>=0)nodes[n.parent].add(nodes[i])
  })
  const root=new T.Group()
  if(nodes.length)root.add(nodes[0])
  // tag bones: any node referenced in a skin's bone list becomes a Bone-like transform
  const boneUse=new Set()
  for(const m of header.meshes)for(const b of m.bones||[])if(b>=0)boneUse.add(b)
  const meshes=[]
  for(const m of header.meshes){
    const geo=new T.BufferGeometry()
    const vb=regionBuf(m.vb),stride=m.stride
    // deinterleave manually
    const vc=m.vertexCount
    const pos=new Float32Array(vc*3),nor=new Float32Array(vc*3),uv=new Float32Array(vc*2)
    const hasT=!!m.attrs.tangent,tan=hasT?new Float32Array(vc*4):null
    const uv1=m.attrs.uv1?new Float32Array(vc*2):null
    const color=m.attrs.color?new Uint8Array(vc*4):null
    const si=m.skinned?new Uint16Array(vc*4):null,sw=m.skinned?new Float32Array(vc*4):null
    const src=new DataView(vb)
    for(let i=0;i<vc;i++){
      const b=i*stride
      if(color)for(let k=0;k<4;k++)color[i*4+k]=src.getUint8(b+m.attrs.color.off+k)
      pos[i*3]=src.getFloat32(b,true);pos[i*3+1]=src.getFloat32(b+4,true);pos[i*3+2]=src.getFloat32(b+8,true)
      nor[i*3]=src.getFloat32(b+12,true);nor[i*3+1]=src.getFloat32(b+16,true);nor[i*3+2]=src.getFloat32(b+20,true)
      uv[i*2]=src.getFloat32(b+24,true);uv[i*2+1]=src.getFloat32(b+28,true)
      let c=32
      if(uv1){
        uv1[i*2]=src.getFloat32(b+c,true)
        uv1[i*2+1]=src.getFloat32(b+c+4,true)
        c+=8
      }
      if(hasT){for(let k=0;k<4;k++)tan[i*4+k]=src.getFloat32(b+c+k*4,true);c+=16}
      if(m.skinned){
        for(let k=0;k<4;k++)si[i*4+k]=src.getUint8(b+c+k)
        c+=4
        for(let k=0;k<4;k++)sw[i*4+k]=src.getFloat32(b+c+k*4,true)
      }
    }
    geo.setAttribute('position',new T.BufferAttribute(pos,3))
    geo.setAttribute('normal',new T.BufferAttribute(nor,3))
    geo.setAttribute('uv',new T.BufferAttribute(uv,2))
    if(uv1)geo.setAttribute('uv1',new T.BufferAttribute(uv1,2))
    if(color)geo.setAttribute('color',new T.BufferAttribute(color,4,true))
    if(tan)geo.setAttribute('tangent',new T.BufferAttribute(tan,4))
    if(m.skinned){
      geo.setAttribute('skinIndex',new T.BufferAttribute(si,4))
      geo.setAttribute('skinWeight',new T.BufferAttribute(sw,4))
    }
    const ib=new Uint32Array(regionBuf(m.ib))
    geo.setIndex(new T.BufferAttribute(ib,1))
    // submesh groups
    for(const s of m.submeshes)geo.addGroup(s.firstIndex,s.indexCount,m.submeshes.indexOf(s))
    const mats=m.submeshes.map(s=>{
      const mat=new T.MeshLambertMaterial({name:s.material||('__none'+m.name)})
      if(!s.material)mat.visible=false
      return mat
    })
    let mesh
    if(m.skinned){
      mesh=new T.SkinnedMesh(geo,mats.length>1?mats:mats[0])
      const bones=(m.bones||[]).map(b=>b>=0?nodes[b]:null)
      const bindF32=new Float32Array(regionBuf(m.bindposes))
      const bindMats=(m.bones||[]).map((b,i)=>{
        return new T.Matrix4().fromArray(bindF32.subarray(i*16,i*16+16))
      })
      mesh.updateMatrixWorld(true)
      mesh.bind(new T.Skeleton(bones,bindMats),mesh.matrixWorld.clone())
    }else{
      mesh=new T.Mesh(geo,mats.length>1?mats:mats[0])
    }
    mesh.name=m.name
    mesh.userData.path=m.path
    mesh.userData.materialNames=m.submeshes.map(s=>s.material)
    // attach to its node
    if(m.node>=0&&nodes[m.node])nodes[m.node].add(mesh)
    else root.add(mesh)
    meshes.push(mesh)
  }
  return {root,meshes,nodes}
}

// ---- texture: compressed passthrough / data textures ----
export function buildTexture(buf,{srgb=false}={}){
  const {header,region}=parseSrd(buf)
  const data=region(header.data)
  const f=header.format==='raw:26'?'bc4':header.format
  // slice the mip chain (level 0 first) into per-level views so the GPU can
  // trilinear-filter: without mips the ground's dense tiling shimmers on motion
  const mipLevels=(blockBytes,start=0,end=data.length)=>{
    const levels=[]
    let off=start,mw=header.width,mh=header.height
    const total=header.mipmaps||1
    for(let i=0;i<total;i++){
      const sz=Math.max(1,Math.ceil(mw/4))*Math.max(1,Math.ceil(mh/4))*blockBytes
      if(off+sz>end)break
      levels.push({data:data.subarray(off,off+sz),width:mw,height:mh})
      off+=sz;mw=Math.max(1,mw>>1);mh=Math.max(1,mh>>1)
    }
    return levels
  }
  if(header.faces===6){
    const {width,height,mipmaps}=header
    if(f!=='bc6h'||width!==height||data.length%6)throw Error('反射立方图格式错误')
    const stride=data.length/6
    const faces=Array.from({length:6},(_,i)=>{
      const levels=mipLevels(16,i*stride,(i+1)*stride)
      if(!levels.length||levels.length!==mipmaps)throw Error('反射立方图数据不完整')
      return {width,height,mipmaps:levels}
    })
    const cube=new T.CompressedCubeTexture(faces,T.RGB_BPTC_UNSIGNED_Format)
    cube.minFilter=mipmaps>1?T.LinearMipmapLinearFilter:T.LinearFilter
    cube.needsUpdate=true
    return cube
  }
  if(f==='bc4'||f==='bc6h'||f==='raw:24'){
    const blockBytes=f==='bc4'?8:16
    const n=Math.ceil(header.width/4)*Math.ceil(header.height/4)*blockBytes
    if(data.length<n)throw Error(f+' 贴图数据不完整')
    const levels=mipLevels(blockBytes)
    const texture=new T.CompressedTexture(levels,header.width,header.height,
      f==='bc4'?T.RED_RGTC1_Format:T.RGB_BPTC_UNSIGNED_Format)
    texture.minFilter=levels.length>1?T.LinearMipmapLinearFilter:T.LinearFilter
    texture.magFilter=T.LinearFilter
    texture.needsUpdate=true
    return texture
  }
  if(f==='bc7'||f==='bc1'||f==='bc3'||f==='bc5'){
    const blockBytes=(f==='bc1'||f==='bc4')?8:16
    const levels=mipLevels(blockBytes)
    const tex=new T.CompressedTexture(levels,header.width,header.height)
    tex.format=f==='bc7'?T.RGBA_BPTC_Format:f==='bc5'?T.RED_GREEN_RGTC2_Format:f==='bc1'?T.RGB_S3TC_DXT1_Format:T.RGBA_S3TC_DXT5_Format
    tex.generateMipmaps=false
    tex.minFilter=levels.length>1?T.LinearMipmapLinearFilter:T.LinearFilter
    tex.magFilter=T.LinearFilter
    tex.colorSpace=srgb?T.SRGBColorSpace:T.NoColorSpace
    tex.wrapS=tex.wrapT=T.RepeatWrapping
    tex.needsUpdate=true
    return tex
  }
  if(f==='alpha8'||f==='raw:1'){
    const {width,height}=header
    if(data.length<width*height)throw Error('Alpha8 贴图数据不完整')
    const tex=new T.DataTexture(data.subarray(0,width*height),width,height,T.RedFormat)
    tex.magFilter=tex.minFilter=T.LinearFilter
    tex.needsUpdate=true
    return tex
  }
  if(f==='rgb24'||f==='rgba8'){
    let px=data,fmt=T.RGBAFormat
    if(f==='rgb24'){
      // WebGL2 only allows sRGB on RGBA8 — expand rgb24 in place of upload-time failure
      const n=header.width*header.height,out=new Uint8Array(n*4)
      for(let i=0;i<n;i++){out[i*4]=data[i*3];out[i*4+1]=data[i*3+1];out[i*4+2]=data[i*3+2];out[i*4+3]=255}
      px=out
    }
    const tex=new T.DataTexture(px,header.width,header.height,fmt)
    tex.colorSpace=srgb?T.SRGBColorSpace:T.NoColorSpace
    tex.needsUpdate=true
    tex.flipY=false
    return tex
  }
  if(f==='rgbahalf'){
    const tex=new T.DataTexture(data,header.width,header.height,T.RGBAFormat,T.HalfFloatType)
    tex.needsUpdate=true
    return tex
  }
  throw Error('未支持的贴图格式 '+f)
}

// ---- clip: tracks to KeyframeTrack ----
export function buildClip(buf,resolve,rootMotion='linear',yCorrection=0){
  const {header,regionBuf}=parseSrd(buf)
  const missing=new Set()
  const tracks=[]
  for(const t of header.tracks){
    const node=resolve?resolve(t.path):null
    if(resolve&&!node){missing.add(t.path);continue}
    const name=(node?node.uuid:t.path)+({pos:'.position',rot:'.quaternion',scale:'.scale'})[t.kind]
    const times=new Float32Array(regionBuf(t.times))
    const values=new Float32Array(regionBuf(t.values))
    // strip root-motion drift: the locomotion controller drives horizontal movement,
    // baked forward travel would double-move then snap on loop. Subtract linear drift
    // in XZ so end==start; cyclic sway and Y bobbing survive intact.
    if(t.kind==='pos'&&/\/(Root_M|Main|Weapon_All_JNT)$/.test(t.path)){
      const n=times.length
      if(n>1){
        const lx=values[(n-1)*3],lz=values[(n-1)*3+2],fx=values[0],fz=values[2]
        for(let i=0;i<n;i++){
          const f=i/(n-1)
          if(rootMotion==='zero'){
            // one-shot transitions: deceleration curves are non-linear, linear subtraction
            // leaves backward residual — kill horizontal motion entirely instead
            values[i*3]=fx
            values[i*3+2]=fz
          }else{
            values[i*3]-=(lx-fx)*f
            values[i*3+2]-=(lz-fz)*f
          }
          // the converted skeleton's Main node carries a static height offset the game rig
          // doesn't have; animation Y assumes Main at origin — correct the double-count
          values[i*3+1]-=yCorrection
        }
      }
    }
    const Track=t.kind==='rot'?T.QuaternionKeyframeTrack:T.VectorKeyframeTrack
    tracks.push(new Track(name,times,values))
  }
  const clip=new T.AnimationClip(header.name,header.duration,tracks)
  return {clip,missing:[...missing]}
}
