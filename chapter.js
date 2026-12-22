import * as T from 'three'

// Preserve direction even when several destinations share one waypoint.
export function route(graph,goal){
  const queue=[{id:graph.current,path:[]}], seen=new Set([graph.current])
  for(const {id,path} of queue){
    if(id===goal)return path
    for(const edge of graph.edges)if(edge.from===id&&!seen.has(edge.to)){
      seen.add(edge.to)
      queue.push({id:edge.to,path:[...path,edge]})
    }
  }
  return []
}

// Approximate public approaches in renderer coordinates (Unity X mirrored).
// The table contains waypoint keys, not transforms. Snap to the correct deck
// and walk a short approach with the same capsule that the player uses.
const approaches={
  square:{
    qlipoth:[-29,0,-55,90], florist:[22,-4,21,180],
    hotel_lobby:[5,0,-121,0], machinehouse:[-7,0,-85,90],
    museum:[35,0,-40,-90], undercity:[-12,0,8,180], city_battlefield:[5,0,-60,0]
  },
  undercity:{
    cheap_room:[9,0,61,90],clinic:[75,5,-14,-90],boxing_club:[84,5,50,-90],
    square:[44,5.6,-8,90],m201:[57,5,31,180]
  },
  m305:{boxing_club:[4.2,11,46,0]}
}
const interiorBearing={
  qlipoth:0,florist:0,cheap_room:-32,clinic:90,boxing_club:0,
  hotel_corridor:90,city_battlefield:180
}
const step=(yaw,metres)=>new T.Vector3(Math.sin(yaw)*metres,0,Math.cos(yaw)*metres)
function walk(collision,p,yaw,length){
  const end=p.clone(),delta=step(yaw,length)
  collision.move(end,delta)
  return end
}
function locate(collision,spawn,yaw,anchor){
  if(anchor){
    const [x,y,z,degrees]=anchor
    for(let i=0;i<=96;i++){
      const p=new T.Vector3(x,y,z).add(step(i*2.4,Math.sqrt(i)*.7))
      p.y=collision.ground(p,1.8,1.8)
      if(!Number.isFinite(p.y))continue
      try{collision.place(p)}catch{continue}
      for(const offset of [0,45,-45,90,-90,180]){
        const facing=T.MathUtils.degToRad(degrees+offset)
        const entry=walk(collision,p,facing,2.7)
        if(entry.distanceTo(p)>2.4&&walk(collision,entry,facing+Math.PI,2.7).distanceTo(p)<.2)
          return {p,entry,yaw:facing}
      }
    }
  }
  // Small rooms have a known clear spawn. Find an exit in that connected
  // space and use the approach in reverse for the arrival camera.
  let best,score=-Infinity
  for(const turn of [0,1,-1,2,-2,3,-3,4]){
    const angle=yaw+turn*Math.PI/4
    const p=walk(collision,spawn,angle,3.6)
    const facing=Math.atan2(spawn.x-p.x,spawn.z-p.z)
    const rank=p.distanceTo(spawn)-Math.abs(turn)*.22
    if(rank>score&&walk(collision,p,facing,p.distanceTo(spawn)).distanceTo(spawn)<.3){
      best={p,entry:spawn.clone(),yaw:facing}
      score=rank
    }
  }
  return best??{p:spawn.clone(),entry:spawn.clone(),yaw}
}

// RuntimeFloor and level group coordinates are converted once by the importer.
// Resolve small floor/mesh discrepancies without accepting a different storey.
function snap(collision,target,door=false){
  const center=new T.Vector3().fromArray(target.point)
  for(let i=0;i<=(door?240:80);i++){
    const p=center.clone().add(step(2.4*i,Math.sqrt(i)*.32))
    const y=collision.ground(p,door ? .5 : .65,door ? 3.45 : .85)
    if(!Number.isFinite(y))continue
    p.y=y
    try{collision.place(p)}catch{continue}
    return p
  }
}

export function landingFor(graph,params,collision){
  if(!graph?.defaults||params.has('entry')&&params.get('entry')!=='original')return
  const edge=graph.edges.find(e=>e.from===params.get('from')&&e.to===graph.current)
  const door=edge?.doors?.find(d=>d.entrance===Number(params.get('via')))??edge?.doors?.[0]
  const anchor=door?.arrival??graph.defaults[graph.current]
  const position=snap(collision,anchor)
  return {anchor,position,entrance:door?.entrance,yaw:anchor.yaw}
}

function realGates(graph,collision,yaw,landing){
  const gates=[],missing=[]
  for(const edge of graph.edges.filter(e=>e.from===graph.current)){
    for(const door of edge.doors??[]){
      const p=snap(collision,door.trigger,true)
      if(!p){missing.push(door);continue}
      const approach=door.approach?.map(a=>new T.Vector3().fromArray(a.point))
      gates.push({links:[edge],p,door,approach})
    }
  }
  return {graph,gates,missing,landing,yaw}
}

export function placeGates(graph,spawn,yaw,collision,from,landing){
  if(graph?.defaults)return realGates(graph,collision,yaw,landing)
  if(!graph)return null
  const {current,edges}=graph
  const grouped=new Map()
  for(const edge of edges.filter(e=>e.from===current)){
    const key=edge.connector?edge.to:edge.group+'/'+edge.entity
    if(!grouped.has(key))grouped.set(key,[])
    grouped.get(key).push(edge)
  }
  const gates=[]
  for(const links of grouped.values()){
    const anchor=links.map(e=>approaches[current]?.[e.to]).find(Boolean)
    const bearing=T.MathUtils.degToRad(interiorBearing[current]??T.MathUtils.radToDeg(yaw)+180)
    const gate=locate(collision,spawn,bearing+Math.PI*gates.length,anchor)
    gates.push({...gate,links})
  }
  // Face the landmark instead of the rear of the station at first entry.
  if(current==='square'){
    const plaza=new T.Vector3(12,.3,-52)
    try{
      collision.place(plaza)
      spawn.copy(plaza)
      yaw=T.MathUtils.degToRad(-55)
    }catch{ /* Retain the validated automatic spawn for different layouts. */ }
  }
  const source=edges.find(e=>e.from===from&&e.to===current)
  const arrival=source&&gates.find(g=>g.links.some(e=>e.to===from))
  if(arrival){
    spawn.copy(arrival.entry)
    yaw=arrival.yaw
  }
  return {graph,gates,yaw}
}

// Test authored trigger footprints at the walkable elevation. Props sit
// above the ground, often at the height of a sign or a door handle.
export function canEnter(g,pos,collision){
  const delta=g.p.clone().sub(pos),t=g.door?.trigger
  if(Math.abs(delta.y)>(t?.box?Math.max(1,t.box[1]/2):.85))return false
  if(t?.box){
    const local=delta.clone().applyAxisAngle(new T.Vector3(0,1,0),-T.MathUtils.degToRad(t.yaw))
    if(Math.abs(local.x)>t.box[0]/2||Math.abs(local.z)>t.box[2]/2)return false
  }else{
    // A doorway's mesh can sit between the sign and the player. Use
    // capsule overlap with the trigger, not camera visibility of the sign.
    const r=t?t.radius+collision.radius:1.7
    if(Math.hypot(delta.x,delta.z)>r&&(!t||Math.hypot(pos.x-t.point[0],pos.z-t.point[2])>r))return false
  }
  if(t)return true
  const distance=delta.length()
  if(distance<.32)return true
  const ray=new T.Ray(pos.clone().add(new T.Vector3(0,1,0)),delta.normalize())
  const far=distance-.3
  if(collision.cast(ray,far)<far)return false
  for(const wall of collision.walls){
    if(wall.geometry.boundingBox&&!ray.intersectsBox(wall.geometry.boundingBox))continue
    if(wall.raycastFirst(ray,T.DoubleSide,0,far))return false
  }
  return true
}

const positions={
  qlipoth:[12,12],florist:[12,32],machinehouse:[12,52],museum:[40,12],
  square:[40,32],city_battlefield:[49,52],hotel_lobby:[69,12],
  hotel_corridor:[87,32],hotel_room:[69,52],
  undercity:[31,74],cheap_room:[11,91],clinic:[31,91],boxing_club:[58,74],
  m201:[51,91],m202:[70,91],m305:[89,91]
}
const $=id=>document.getElementById(id)
const make=(tag,txt,parent)=>{
  const node=document.createElement(tag)
  node.textContent=txt
  parent.append(node)
  return node
}

export function setupTravel(travel,model,camera,stop,blocked){
  if(!travel)return
  const {graph,gates}=travel,{current,edges,nodes}=graph
  const name=id=>nodes.find(n=>n.id===id)?.name
  const dialog=$('chapterMap'),map=$('railMap'),open=$('openMap'),hint=$('gateHint'),pin=$('gatePin')
  const params=new URLSearchParams(location.search)
  let goal=params.get('goal'),selected,near,walkingTo,loading=false
  if(!route(graph,goal).length)goal=null
  const keys=new Map(),lines=[]
  const visited=new Set([current])
  try{
    for(const id of JSON.parse(localStorage.getItem('chapter01.visited')||'[]'))visited.add(id)
    localStorage.setItem('chapter01.visited',JSON.stringify([...visited]))
  }catch{}
  let next=goal&&route(graph,goal)[0]
  if(graph.defaults)$('legend').textContent='◆ 当前位置　 ━ 原始通道　┄ 战场预览　 ·　按行进方向逐站前往'
  open.hidden=false
  $('currentArea').textContent=name(current)
  open.title='贝洛伯格 · 打开地图'
  for(const e of edges){
    const reverse=edges.find(r=>r.from===e.to&&r.to===e.from)
    if(reverse&&e.from>e.to)continue
    const [x,y]=positions[e.from],[u,v]=positions[e.to]
    const line=document.createElementNS('http://www.w3.org/2000/svg','line')
    for(const [attr,n] of Object.entries({x1:x,y1:y,x2:u,y2:v}))line.setAttribute(attr,n+'%')
    if(e.connector)line.classList.add('extra')
    $('railLines').append(line)
    lines.push({line,e,reverse})
  }
  for(const n of nodes){
    const button=make('button',n.name,map)
    button.dataset.id=n.id
    const [x,y]=positions[n.id]
    button.style.left=x+'%'
    button.style.top=y+'%'
    button.classList.toggle('here',n.id===current)
    button.title=n.floor?'楼层 '+n.floor:'Demo 接驳'
    if(visited.has(n.id))button.classList.add('visited')
    button.onclick=()=>select(n.id)
    keys.set(n.id,button)
  }
  $('explored').textContent=nodes.filter(n=>visited.has(n.id)).length+' / '+nodes.length+' 已到访'
  function select(id){
    selected=id
    const path=route(graph,id),first=path[0]
    for(const [key,b] of keys)b.setAttribute('aria-pressed',String(key===id))
    for(const {line,e,reverse} of lines)line.classList.toggle('active',path.includes(e)||path.includes(reverse))
    const text=$('itinerary')
    text.replaceChildren()
    make('span',name(current),text)
    if(!first)make('small','当前所在区域',text)
    for(const e of path){
      make('small',e.preview?'⇢ 战场预览 ⇢':e.connector?'⇢ Demo 接驳 ⇢':'→',text)
      make('span',name(e.to),text)
    }
    $('track').disabled=first?.preview||(!first&&!goal)
    $('track').textContent=first?'追踪入口':'取消追踪'
    $('nextStop').disabled=!first
    $('nextStop').textContent=first?'前往 '+name(first.to):'已抵达'
  }
  function show(id){
    if(loading)return
    stop()
    select(id||goal||current)
    dialog.showModal()
    keys.get(selected).focus({preventScroll:true})
  }
  function go(edge,end,door){
    if(!edge||loading)return
    loading=true
    stop()
    const url=new URL(location.href)
    url.searchParams.set('scene',edge.to)
    url.searchParams.set('from',current)
    url.searchParams.delete('entry')
    const via=door??gates.filter(g=>g.links.includes(edge)).sort((a,b)=>a.p.distanceTo(model.position)-b.p.distanceTo(model.position))[0]?.door
    if(via)url.searchParams.set('via',via.entrance)
    else url.searchParams.delete('via')
    const time=$('timeOfDay').value
    if(time)url.searchParams.set('time',time)
    if(end&&end!==edge.to)url.searchParams.set('goal',end)
    else url.searchParams.delete('goal')
    if(dialog.open)dialog.close()
    $('onTrain').textContent='正在前往　'+name(edge.to)
    $('onTrain').hidden=false
    location.assign(url)
  }
  window.addEventListener('pageshow',()=>{loading=false;$('onTrain').hidden=true})
  open.onclick=()=>show()
  $('closeMap').onclick=()=>dialog.close()
  $('nextStop').onclick=()=>go(route(graph,selected)[0],selected)
  $('track').onclick=()=>{
    goal=selected===current?null:selected
    const url=new URL(location.href)
    next=goal&&route(graph,goal)[0]
    if(goal)url.searchParams.set('goal',goal)
    else url.searchParams.delete('goal')
    history.replaceState(null,'',url)
    dialog.close()
    update()
    if(goal)focusGate()
  }
  function focusGate(){
    if(!walkingTo||blocked())return
    const p=walkingTo.p,a=model.position
    if(camera.portrait){camera.reset();$('portrait').textContent='近景'}
    const diff=Math.atan2(p.x-a.x,p.z-a.z)-Math.PI-camera.yaw
    camera.centering=false
    camera.targetYaw=camera.yaw+Math.atan2(Math.sin(diff),Math.cos(diff))
    camera.targetPitch=.155
  }
  function enter(){
    if(!near||blocked()||!canEnter(near,model.position,camera.collision))return
    if(near.links.length>1)show(near.links.includes(next)?next.to:near.links[0].to)
    else go(near.links[0],near.links.includes(next)?goal:null,near.door)
  }
  hint.onclick=()=>near?enter():focusGate()
  const proj=new T.Vector3()
  function update(){
    if(dialog.open||loading||!gates.length)return
    const pos=model.position,dist=g=>pos.distanceTo(g.p)
    const tracked=next&&gates.reduce((best,g)=>g.links.includes(next)&&(!best||dist(g)<dist(best))?g:best,null)
    const closest=gates.reduce((a,b)=>dist(a)<dist(b)?a:b)
    near=blocked()?null:gates.reduce((best,g)=>
      (!best||dist(g)<dist(best))&&canEnter(g,pos,camera.collision)?g:best,null)
    const g=near||tracked||closest
    let p=g.p,via=''
    if(g.approach&&tracked===g&&!near){
      const [north,south,platform]=g.approach
      const head=pos.distanceTo(north)<pos.distanceTo(south)?north:south
      const mid=(north.z+south.z)/2
      const inStair=Math.abs(pos.x-head.x)<5&&Math.abs(pos.z-mid)<Math.abs(head.z-mid)&&pos.y<head.y+.4
      if(pos.y>-9&&!inStair&&pos.distanceTo(head)>3){
        p=head
        via='车站楼梯'
      }else if(pos.distanceTo(platform)>6){
        p=platform
        via='地下站台'
      }
    }
    walkingTo={p}
    hint.hidden=pin.hidden=blocked()||(!tracked&&dist(g)>9)
    if(hint.hidden)return
    const edge=g.links.includes(next)?next:g.links[0]
    const label=g.links.length>1&&!g.links.includes(next)?(current==='square'?'歌德宾馆':'宾馆楼层'):name(edge.to)
    const title=via||((edge.connector?'接驳 · ':'')+label)
    hint.dataset.to=edge.to
    hint.dataset.action=near?'enter':'focus'
    const angle=Math.atan2(p.x-pos.x,p.z-pos.z)-Math.PI-camera.yaw
    const arrow='↑↖←↙↓↘→↗'[((Math.round(angle*4/Math.PI)%8)+8)%8]
    const msg=near?'F　'+title+(g.links.length>1?' · 选择':''):'T　'+title+'　'+arrow+' '+Math.ceil(pos.distanceTo(p))+' m'
    if(hint.textContent!==msg)hint.textContent=msg
    const cam=camera.camera
    cam.updateMatrixWorld()
    proj.copy(p)
    proj.y+=2.05
    proj.project(cam)
    pin.hidden=(!tracked&&dist(g)>4.5)||proj.z>1||proj.z<0||Math.abs(proj.x)>.97||Math.abs(proj.y)>.92||dist(g)>70
    if(!pin.hidden){
      pin.style.left=(50+proj.x*50)+'%'
      pin.style.top=(50-proj.y*50)+'%'
      pin.classList.toggle('extra',!!edge.connector)
    }
  }
  function key(code){
    if(code==='KeyM'){
      if(dialog.open)dialog.close()
      else show()
      return true
    }
    if(dialog.open||loading)return true
    if(code==='KeyT'){focusGate();return true}
    if(code==='KeyF'&&near&&!blocked()){enter();return true}
    return false
  }
  return {update,key,
  get busy(){return dialog.open||loading},
  get gateMarks(){return gates.map(g=>({p:g.p,connector:!!g.links[0].connector,label:name(g.links[0].to)}))}}
}
