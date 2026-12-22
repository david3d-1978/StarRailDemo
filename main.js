import {setupTravel} from './chapter.js'
import * as T from 'three'
import {Locomotion,movementClips,wrap} from './movement.js'
import {FollowCamera} from './camera.js'
import {loadCharacter} from './loader.js'
import {characterShader} from './toon.js'
import {loadWorld} from './world.js'
import {createMinimap} from './minimap.js'
import {museumLighting,arenaLighting,stageLighting} from './atmosphere.js'
// Cover the HUD as well as the canvas, including while the scene is loading.
document.addEventListener('contextmenu',e=>e.preventDefault())
document.addEventListener('keydown',e=>{
 if((e.ctrlKey||e.metaKey)&&e.code==='KeyA')e.preventDefault()
})
const $=id=>document.getElementById(id)
$('refresh').onclick=()=>location.reload()
const warnings=new Set()
function warn(msg){
 warnings.add(msg)
 $('warning').textContent=[...warnings].join('\n')
}
async function init(){
 const start=performance.now(),r=new T.WebGLRenderer({antialias:true}),scene=new T.Scene(),cam=new T.PerspectiveCamera(39,1,.15,140)
 document.body.append(r.domElement)
 r.shadowMap.enabled=true
 window.onresize=()=>{
  r.setPixelRatio(Math.min(2,Math.max(1.25,devicePixelRatio),Math.max(1,Math.sqrt(3600000/(innerWidth*innerHeight)))))
  r.setSize(innerWidth,innerHeight);cam.aspect=innerWidth/innerHeight;cam.updateProjectionMatrix()
 }
 onresize()
 const obstacles=[]
 scene.background=new T.Color(0xffe3cd)
 scene.fog=new T.FogExp2(0xffe3cd,.032)
 const sun=new T.DirectionalLight(0xffead0,2.4)
 sun.castShadow=true
 sun.shadow.mapSize.set(2048,2048)
 Object.assign(sun.shadow.camera,{left:-18,right:18,top:18,bottom:-18})
 sun.shadow.camera.updateProjectionMatrix()
 sun.shadow.normalBias=.015
 scene.add(sun,new T.HemisphereLight(0xfffaff,0xb6bcff,1.65))
 $('light').oninput=()=>sun.position.set(10*Math.cos($('light').value),12,10*Math.sin($('light').value)).add(sun.target.position)
 $('light').oninput()
 function box(x,y,z,w,h,d,color){
 const m=new T.Mesh(new T.BoxGeometry(w,h,d),new T.MeshStandardMaterial({color}))
 m.position.set(x,y,z);m.receiveShadow=true;scene.add(m);return m
 }
 window.__scene=scene
 window.__cam=cam
 const world=await loadWorld(scene,warn,(name,loaded,total,pending)=>{
   $('zone').textContent=name
   $('stream').textContent='分块 '+loaded+' / '+total+(pending?' · 加载中 '+pending:'')
 },r)
 if(!world){
 for(let i=-3;i<=3;i++)for(let j=-7;j<=7;j++)box(i*2,-.11,j*2,1.985,.22,1.985,(i+j)%2?0xb5cadd:0xc6d8e4)
 for(let i=0;i<48;i++){
 const a=i*2.4,l=23+i%7*3,h=8+12*Math.sin(i*17)
 box(Math.sin(a)*l,h-22,Math.cos(a)*l,4,44,4,i%2?0x7292b7:0x91b7c7)
 }
 for(let s of [-1,1]){
 box(0,.01,s*14,14,.02,.14,0xffaa38)
 obstacles.push([box(s*6.8,.48,0,.12,.96,30,0x284465),
                 box(s*6.8,1,0,.16,.06,30,0x66ffee)])
 for(let z of [-14,-7,0,7,14]){
 obstacles.push([box(s*6.8,2,z,.3,4,.3,0x243961),
                 box(s*6.8,3.6,z,.36,.68,.36,0xffefac)])
 }
 }
 }else{
   scene.background=new T.Color(0x112039)
   if(scene.fog?.density===.032)scene.fog=null
   scene.add(sun.target)
 }
 // From the upper landing the far side of the arena is over 160 m away.
 if(world?.arena||world?.large){cam.far=world.large?480:320;cam.updateProjectionMatrix()}
 const atmosphere=world?.museum?museumLighting(r,scene,sun,world.icon,world.profiles):
   world?.arena?arenaLighting(r,scene,sun,world.profiles?.find(p=>p.id==='m305')):
   world?.stage?stageLighting(r,scene,sun,world.profiles,world.large):null
 // ---- character state (hot-swappable: swapping never reloads the scene) ----
const CHARACTERS=[['mar_7th_00','三月七'],['pearl_00','真珠'],['gepard_00','杰帕德'],['danheng_00','丹恒'],['bronya_00','布洛妮娅'],['seele_00','希儿'],['klara_00','克拉拉']]
const charSel=document.createElement('select')
charSel.style.cssText='background:#0c1c31;color:#d8e6ff;border:1px solid #3a5a80;border-radius:6px;margin-right:6px'
for(const [id,name] of CHARACTERS)charSel.add(new Option(name,id))
charSel.value=new URLSearchParams(location.search).get('char')||'mar_7th_00'
$('info').before(charSel)
let model=null,library=null,choose=null,shader=null,mats=[],palette=new Map(),bones=0,tris=0,report=''
let clips={},run=false,player=null,camera=null,travel=null,minimap=null
let request=0,preview,paused=false,manual=false,cartoon=false,turn=0,mounting=false
const keys=new Set()
const lift=world?.lift,guide=$('liftGuide')
const select=$('clip')
function disposeModel(m){
 const tex=new Set()
 m.traverse(o=>{
  if(!o.isMesh&&!o.isSkinnedMesh)return
  o.geometry?.dispose?.()
  for(const mat of [o.material].flat()){
   if(!mat)continue
   for(const k of ['map','alphaMap','normalMap','emissiveMap'])if(mat[k])tex.add(mat[k])
   mat.dispose?.()
  }
 })
 for(const t of tex)t.dispose?.()
}
function showGait(){$('gaitName').textContent=run?'跑步':'步行'}
async function mountCharacter(charId){
 const t0=performance.now()
 const keepPos=model?model.position.clone():null,keepYaw=model?model.rotation.y:null
 if(model){scene.remove(model);disposeModel(model);model=null}
 for(const m of palette.values())m.dispose?.()
 mats=[];palette=new Map();bones=0;tris=0;shader=null;cartoon=false;request++;preview=null
 const loaded=await loadCharacter($('model'),warn,charId)
 model=loaded.model;library=loaded.library;choose=loaded.choose
 scene.add(model)
 window.__charModel=model
 $('info').textContent=loaded.title
 function toonFor(m){
  if(!palette.has(m))palette.set(m,new T.MeshToonMaterial({
   color:m.color,map:m.map||null,side:m.side,normalMap:m.normalMap||null,
   transparent:m.transparent,opacity:m.opacity,alphaTest:m.alphaTest,alphaMap:m.alphaMap||null,
   vertexColors:m.vertexColors,emissive:m.emissive||0,emissiveMap:m.emissiveMap||null
  }))
  return palette.get(m)
 }
 model.traverseVisible(m=>{
  if(m.isBone)bones++
  if(!m.isMesh)return
  m.castShadow=true
  tris+=(m.geometry.index||m.geometry.attributes.position).count/3
  mats.push([m,m.material,Array.isArray(m.material)?m.material.map(toonFor):toonFor(m.material)])
 })
 shader=characterShader(model,mats,r,scene,sun)
 $('styleControls').hidden=!shader
 const names=[...palette.keys()].map(m=>(m.name||'未命名')+(m.map?' ✓':''))
 $('names').textContent=[...new Set(names)].join(' / ')
 select.innerHTML='<option value="">自动 · 跟随移动</option>'
 library.forEach(({name},i)=>{
  const match=name.match(/(?:^|\/)Avatar_.*?_(Adv_)?Ani_(.+)\.anim$/i)
  const option=new Option(match?(match[1]?'探索 · ':'动作 · ')+match[2]:name,String(i))
  option.title=name
  select.add(option)
 })
 const mc=await movementClips(choose)
 clips=mc.clips
 const warm=mc.warm
 run=Boolean(clips.run)
 $('gait').hidden=!clips.run
 showGait()
 model.updateMatrixWorld(true)
 const height=model.userData.visibleHeight??new T.Box3().setFromObject(model,true).getSize(new T.Vector3()).y
 player=new Locomotion(model,clips,world)
 window.__player=player
 if(keepPos){model.position.copy(keepPos);model.rotation.y=keepYaw}
 if(camera)camera.setModel(model,height)
 else camera=new FollowCamera(cam,r.domElement,model,height,obstacles,world?.collision,world?.entryPitch)
 travel=setupTravel(world?.travel,model,camera,()=>{keys.clear();turn=0},
   ()=>paused||lift?.moving||lift?.guide(model.position).key==='F')
 window.__travel=travel
 if(world){
  if(minimap)minimap.setModel(model)
  else{
   minimap=createMinimap(r,scene,world,model,camera)
   window.__minimap=minimap
   // Streamed blocks settle within seconds; capture again while instances arrive.
   for(const delay of [1800,5000,10000])setTimeout(()=>{try{minimap.capture()}catch(e){console.warn('minimap',e)}},delay)
  }
 }
 $('toon').textContent='原材质'
 if(shader)toggleStyle()
 report=bones+' 骨骼 · '+palette.size+' 材质 · '+tris+' 面 · '+Math.round(performance.now()-t0)+' ms'
 warm().then(()=>{$('stats').dataset.ready='true'})
}
charSel.onchange=async()=>{
 if(mounting){charSel.value=new URLSearchParams(location.search).get('char')||'mar_7th_00';return}
 const q=new URLSearchParams(location.search)
 q.set('char',charSel.value)
 history.replaceState(null,'',location.pathname+'?'+q)
 mounting=true;charSel.disabled=true
 try{await mountCharacter(charSel.value)}
 catch(e){warn('切换角色失败 '+e.message)}
 finally{mounting=false;charSel.disabled=false}
}
function interact(code){
 if(!lift||lift.moving||paused||!player||!camera)return
 const cue=lift.guide(model.position)
 if(code!==cue.key)return
 if(camera.portrait)camera.reset()
 if(code==='G'){
  camera.centering=false
  camera.targetYaw=camera.yaw+wrap(cue.yaw-Math.PI-camera.yaw)
  camera.targetPitch=.23
 }else if(code==='F'){
  automatic()
  turn=0
  keys.clear()
  lift.activate(player,camera)
 }
}
if(lift){
 lift.reset()
 guide.hidden=false
 guide.onclick=()=>interact(guide.dataset.key)
}
function automatic(){
 select.value=''
 select.onchange()
}
select.onchange=async()=>{
 manual=false
 $('walk').textContent='原地走'
 const ticket=++request
 preview=null
 if(!select.value||!library)return
 const entry=library[Number(select.value)]
 try{
  const clip=await entry.load()
  if(ticket===request)preview=clip
 }catch(e){
  if(ticket===request){warn(entry.name+' '+e.message);select.value=''}
 }
}
$('reset').onclick=()=>{
 automatic()
 keys.clear()
 turn=0
 player?.reset()
 lift?.reset()
 camera?.reset()
 $('portrait').textContent='近景'
}
$('portrait').onclick=()=>{
 if(!camera)return
 if(camera.portrait)camera.reset()
 else camera.inspect()
 $('portrait').textContent=camera.portrait?'全身':'近景'
}
$('pause').onclick=()=>{paused=!paused;$('pause').textContent=paused?'继续':'暂停'}
$('walk').onclick=()=>{
 const activate=!manual
 automatic()
 manual=activate
 $('walk').textContent=manual?'待机':'原地走'
}
function toggleStyle(){
 if(!mats.length)return
 cartoon=!cartoon
 for(const [m,a,b] of mats)m.material=cartoon?b:a
 $('toon').textContent=cartoon?'原材质':'卡通'
 $('styleControls').disabled=!cartoon
}
$('toon').onclick=toggleStyle
window.onkeydown=e=>{
 if(e.altKey||e.ctrlKey||e.metaKey||e.repeat)return
 if(travel?.key(e.code))return
 if(minimap?.key(e.code))return
 if(e.code==='KeyF'||e.code==='KeyG'){interact(e.code.slice(3));return}
 if(e.code==='ShiftLeft'||e.code==='ShiftRight'){
  if(clips.run){run=!run;showGait()}
  return
 }
 if(/^Key[WASDQE]$/.test(e.code)){
  if(select.value||manual)automatic()
  if(camera?.portrait){camera.reset();$('portrait').textContent='近景'}
 }
 if(e.code==='KeyQ'||e.code==='KeyE')turn=e.code==='KeyQ'?1:-1
 if(e.code==='KeyR'&&camera){camera.align();$('portrait').textContent='近景'}
 if(e.code==='KeyH')document.body.classList.toggle('clean')
 keys.add(e.code)
}
window.onkeyup=e=>keys.delete(e.code)
window.onblur=()=>{keys.clear();turn=0}
await mountCharacter(charSel.value)
 // remember where you were: a plain refresh returns to the same spot. Gate
 // arrivals (from/via) and explicit entries keep their authored landing.
 const posKey='srd.pos.'+(new URLSearchParams(location.search).get('scene')||'default')
 const posParams=new URLSearchParams(location.search)
 function savePos(){
  if(!model||travel?.busy)return
  try{localStorage.setItem(posKey,JSON.stringify({
   x:+model.position.x.toFixed(3),y:+model.position.y.toFixed(3),z:+model.position.z.toFixed(3),
   yaw:+model.rotation.y.toFixed(4)}))}catch{}
 }
 if(!posParams.has('from')&&!posParams.has('via')&&!posParams.has('entry')){
  try{
   const saved=JSON.parse(localStorage.getItem(posKey)||'null')
   if(saved&&Number.isFinite(saved.x)&&Number.isFinite(saved.z)){
    model.position.set(saved.x,Number.isFinite(saved.y)?saved.y:model.position.y,saved.z)
    if(Number.isFinite(saved.yaw))model.rotation.y=saved.yaw
    camera.reset()
   }
  }catch{}
 }
 setInterval(savePos,1000)
 window.addEventListener('pagehide',savePos)
 const direction=new T.Vector3(),up=new T.Vector3(0,1,0),zero=new T.Vector3()
 let last=performance.now()
 r.setAnimationLoop(t=>{
 const dt=Math.min(.05,Math.max(0,(t-last)/1000));last=t
 if(!model||!player||!camera){
  // mid hot-swap: character is being rebuilt, keep rendering the scene
  if(atmosphere)atmosphere.render(cam);else r.render(scene,cam)
  return
 }
 if(!paused&&!travel?.busy){
   if(world?.arena)scene.userData.arenaSeconds=(scene.userData.arenaSeconds??0)+dt
   direction.set(keys.has('KeyD')-keys.has('KeyA'),0,keys.has('KeyS')-keys.has('KeyW')).normalize().applyAxisAngle(up,camera.yaw)
   const riding=lift?.riding
   player.update(dt,riding?{direction:zero,run:false}:{direction,turn,run,preview:preview||(manual&&clips.walk)})
   lift?.advance(dt,player,camera)
   turn=0
 }
 if(lift){
   const {key='',text}=lift.guide(model.position)
   const label=key==='G'?'看向'+text:text
   guide.dataset.key=key
   guide.dataset.state=lift.riding?'riding':lift.moving?'calling':'ready'
   guide.disabled=!key||paused
   guide.firstElementChild.hidden=!key
   if(guide.firstElementChild.textContent!==key)guide.firstElementChild.textContent=key
   if(guide.lastElementChild.textContent!==label)guide.lastElementChild.textContent=label
 }
 model.alignFeet?.(world?.collision?.ringSurface)
 if(world){
   world.update(model.position,t)
   sun.position.sub(sun.target.position).add(model.position)
   sun.target.position.copy(model.position)
 }
 camera.update(dt,paused||travel?.busy?zero:player.velocity)
 travel?.update()
 const clip=player.clip
 const stats=$('stats')
 stats.dataset.state=player.state
 if(world)stats.dataset.position=model.position.toArray().map(x=>x.toFixed(3)).join(',')
 stats.textContent=report+' · '+(clip?.name.replace(/^.*_Ani_/,'')||'静态')+' · Z '+model.position.z.toFixed(2)+(clip?.supplemented?' · 肢体补足':'')
 shader?.({enabled:cartoon,outline:$('ink').checked,temperature:Number($('warm').value),
    gloss:Number($('gloss').value),shadow:Number($('shade').value)})
 world?.prepareView?.(cam)
 minimap?.update(travel?.gateMarks)
 if(atmosphere)atmosphere.render(cam)
 else r.render(scene,cam)
 })
}
init().catch(e=>{$('info').textContent='加载失败 '+e.message+' · 刷新重试';console.error(e)})
