import * as T from 'three'

// Top-down orthographic capture of the loaded scene, clipped a few metres
// above the spawn level so roofs and upper storeys do not hide the floor.
// The capture happens once per scene; every frame only re-windows the image.

const SIZE=2048          // capture resolution, covers the whole scene
const VIEW=192           // on-screen minimap diameter in CSS pixels
const METRE_PER_PX=.42   // display zoom: smaller = more zoomed in

export function createMinimap(renderer,scene,world,model,camera){
  const holder=document.getElementById('minimap')
  if(!holder)return null
  const canvas=document.getElementById('minimapCanvas')
  const ctx=canvas.getContext('2d')
  const state={map:null,span:1,cx:0,cz:0,visible:true,captured:false,timer:0,userZoom:1}
  canvas.width=canvas.height=VIEW

  function bounds(){
    // Walkable walls bound the playable area; pad so scenery at the rim
    // is not cut off. Fall back to the full scene graph for small rooms.
    const box=new T.Box3()
    let count=0
    // Collision volumes are baked in world space (MeshBVH geometry).
    for(const tree of [...world.collision?.trees??[],...world.collision?.walls??[]]){
      const b=tree.geometry?.boundingBox
      if(b){box.union(b);count++}
    }
    if(count<3)box.setFromObject(scene,true)
    if(box.isEmpty())box.set(new T.Vector3(-60,-5,-60),new T.Vector3(60,30,60))
    box.min.x-=15;box.min.z-=15;box.max.x+=15;box.max.z+=15
    return box
  }

  function capture(){
    // Rasterise collision triangles straight onto the map canvas. Collision
    // geometry is authoritative walkable space, independent of materials,
    // lighting, normals and streaming order. Painter order: low first so
    // upper decks cover lower ones.
    // Walkable surfaces only: light ground reads as "you can go there".
    const trees=[...world.collision?.trees??[]]
    const tris=[]
    let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity
    for(const tree of trees){
      const pos=tree.geometry?.attributes?.position
      if(!pos)continue
      const arr=pos.array
      for(let i=0;i<arr.length;i+=9){
        const ax=arr[i],ay=arr[i+1],az=arr[i+2]
        const bx=arr[i+3],by=arr[i+4],bz=arr[i+5]
        const cx=arr[i+6],cy=arr[i+7],cz=arr[i+8]
        minX=Math.min(minX,ax,bx,cx);maxX=Math.max(maxX,ax,bx,cx)
        minZ=Math.min(minZ,az,bz,cz);maxZ=Math.max(maxZ,az,bz,cz)
        tris.push({ax,az,bx,bz,cx,cz,y:Math.max(ay,by,cy),wall:false})
      }
    }
    if(!tris.length)return
    minX-=15;maxX+=15;minZ-=15;maxZ+=15
    const span=Math.max(maxX-minX,maxZ-minZ)
    const cx=(minX+maxX)/2,cz=(minZ+maxZ)/2
    const img=document.createElement('canvas')
    img.width=img.height=SIZE
    const ictx=img.getContext('2d')
    ictx.fillStyle='#0a1626'
    ictx.fillRect(0,0,SIZE,SIZE)
    const scale=SIZE/span
    const px=(x,z)=>[(x-cx)*scale+SIZE/2,(z-cz)*scale+SIZE/2]
    tris.sort((a,b)=>a.y-b.y)
    // Elevation tint: deeper floors slightly darker, all within walkable hues.
    const ys=tris.map(t=>t.y).sort((a,b)=>a-b)
    const yLo=ys[Math.floor(ys.length*.05)],yHi=ys[Math.floor(ys.length*.95)]
    for(const t of tris){
      const k=Math.max(0,Math.min(1,(t.y-yLo)/Math.max(1,yHi-yLo)))
      const l=38+k*26
      ictx.fillStyle=`hsl(205 32% ${l}%)`
      ictx.beginPath()
      const [x1,y1]=px(t.ax,t.az),[x2,y2]=px(t.bx,t.bz),[x3,y3]=px(t.cx,t.cz)
      ictx.moveTo(x1,y1);ictx.lineTo(x2,y2);ictx.lineTo(x3,y3)
      ictx.closePath()
      ictx.fill()
    }
    state.map=img
    state.span=span
    state.cx=cx
    state.cz=cz
    state.captured=true
    holder.hidden=false
    window.__minimapDebug={img,span,cx,cz,tris:tris.length}
  }

  function worldToPx(x,z){
    return [(x-state.cx)/state.span*SIZE+SIZE/2,(z-state.cz)/state.span*SIZE+SIZE/2]
  }

  function update(gates){
    if(!state.visible||!state.captured)return
    const p=model.position
    // capture px per metre = SIZE/span; draw with capture px scaled so that
    // one metre covers 1/METRE_PER_PX screen px.
    const metresAcross=Math.max(8,Math.min(240,Math.max(25,Math.min(90,state.span*.5))/state.userZoom))
    const capturePxPerMetre=SIZE/state.span
    const zoom=(VIEW/metresAcross)/capturePxPerMetre
    ctx.clearRect(0,0,VIEW,VIEW)
    ctx.save()
    ctx.beginPath()
    ctx.arc(VIEW/2,VIEW/2,VIEW/2-1,0,Math.PI*2)
    ctx.clip()
    ctx.fillStyle='#0a1626'
    ctx.fillRect(0,0,VIEW,VIEW)
    const [mx,my]=worldToPx(p.x,p.z)
    ctx.translate(VIEW/2,VIEW/2)
    ctx.scale(zoom,zoom)
    ctx.drawImage(state.map,-mx,-my)
    ctx.restore()
    // gates
    if(gates){
      ctx.save()
      ctx.beginPath()
      ctx.arc(VIEW/2,VIEW/2,VIEW/2-1,0,Math.PI*2)
      ctx.clip()
      state.hits=[]
      for(const g of gates){
        const [gx,gy]=worldToPx(g.p.x,g.p.z)
        const sx=VIEW/2+(gx-mx)*zoom,sy=VIEW/2+(gy-my)*zoom
        state.hits.push({sx,sy,label:g.label,connector:g.connector})
        if(sx<-8||sy<-8||sx>VIEW+8||sy>VIEW+8)continue
        ctx.fillStyle=g.connector?'#ffc35c':'#7df0ff'
        ctx.strokeStyle='#062033'
        ctx.lineWidth=2
        ctx.beginPath()
        ctx.arc(sx,sy,4.5,0,Math.PI*2)
        ctx.fill()
        ctx.stroke()
      }
      ctx.restore()
    }
    // player arrow, rotated by facing
    const fwd=new T.Vector3(0,0,1).applyQuaternion(model.quaternion)
    const yaw=Math.atan2(fwd.x,fwd.z)
    ctx.save()
    ctx.translate(VIEW/2,VIEW/2)
    ctx.rotate(Math.atan2(fwd.x,-fwd.z))
    ctx.fillStyle='#ffe9a8'
    ctx.strokeStyle='#3a2b07'
    ctx.lineWidth=1.6
    ctx.beginPath()
    ctx.moveTo(0,-8)
    ctx.lineTo(5.4,6)
    ctx.lineTo(0,3)
    ctx.lineTo(-5.4,6)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
    ctx.restore()
  }

  function zoomBy(f){
    state.userZoom=Math.max(.25,Math.min(8,state.userZoom*f))
  }
  // Hover a gate dot to reveal its destination name.
  const tip=document.createElement('div')
  tip.style.cssText='position:absolute;pointer-events:none;background:#0c1c31f0;color:#c4fff4;border:1px solid #82edd488;border-radius:6px;padding:2px 9px;font-size:12px;white-space:nowrap;z-index:5;transform:translate(-50%,-160%);display:none'
  holder.style.overflow='visible'
  holder.append(tip)
  canvas.addEventListener('mousemove',e=>{
    if(!state.hits?.length){tip.style.display='none';return}
    const rect=canvas.getBoundingClientRect()
    const x=(e.clientX-rect.left)*VIEW/rect.width,y=(e.clientY-rect.top)*VIEW/rect.height
    let best=null,bd=100
    for(const h of state.hits){
      const d=Math.hypot(h.sx-x,h.sy-y)
      if(d<bd){bd=d;best=h}
    }
    if(best&&bd<14){
      tip.textContent=best.label
      tip.style.left=best.sx+'px'
      tip.style.top=best.sy+'px'
      tip.style.display='block'
    }else tip.style.display='none'
  })
  canvas.addEventListener('mouseleave',()=>tip.style.display='none')
  holder.addEventListener('wheel',e=>{
    e.preventDefault()
    e.stopPropagation()
    zoomBy(e.deltaY<0?1.25:.8)
  },{passive:false})
  function key(code){
    if(code==='Minus'){zoomBy(.8);return true}
    if(code==='Equal'){zoomBy(1.25);return true}
    if(code!=='KeyN')return false
    state.visible=!state.visible
    holder.hidden=!state.visible||!state.captured
    return true
  }

  return {
    capture,
    update,
    setModel(m){model=m},
    key,
    get captured(){return state.captured},
    get visible(){return state.visible}
  }
}
