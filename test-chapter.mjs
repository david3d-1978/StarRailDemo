// Local integration test. Requires the supplied chapter export and both services.
import assert from 'node:assert/strict'
import {readFile,mkdir} from 'node:fs/promises'
import {chromium} from 'playwright'
import {chapterGraph,chapterFor} from './chapter-graph.mjs'
import {route} from './chapter.js'
const meta=async file=>JSON.parse((await readFile('data/layout/_meta/'+file+'.json','utf8')).replace(/^\uFEFF/,''))
const original=chapterGraph(await meta('chapter01_topology'))
const floors=new Map(original.nodes.filter(n=>n.floor).map(n=>[n.floor,n.id]))
const reference=(await meta('MazeFloorConnectivity')).filter(e=>floors.has(e.FromFloorID)&&floors.has(e.ToFloorID))
assert.equal(floors.size,13)
assert.equal(reference.length,23)
const graph=await chapterFor("square")
assert.equal(graph.nodes.length,16)
assert.equal(graph.edges.flatMap(e=>e.doors??[]).length,31)
assert.equal(graph.edges.filter(e=>e.preview).length,2)
assert.equal(graph.indirect.length,3)
for(const r of reference)assert.ok(original.edges.some(e=>e.from===floors.get(r.FromFloorID)&&e.to===floors.get(r.ToFloorID)&&
  e.group===r.WayPointGroupID&&e.entity===r.WayPointEntityID))
for(const {id:current} of graph.nodes)for(const {id} of graph.nodes){
  const path=route({...graph,current},id)
  if(current!==id)assert.equal(path.at(-1)?.to,id)
}
assert.deepEqual(route({...graph,current:'hotel_room'},'square').map(e=>e.to),['hotel_corridor','hotel_lobby','square'])
assert.deepEqual(route(graph,'hotel_room').map(e=>e.to),['hotel_lobby','hotel_corridor','hotel_room'])
assert.deepEqual(route(graph,'m305').map(e=>e.to),['undercity','m202','m305'])
console.log('16 floors, 31 physical doors, one battle preview, all destinations reachable')
if(process.argv.includes('--graph'))process.exit()
const base='http://127.0.0.1:'+(process.env.PORT||5190)
await mkdir('data/checks',{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
const page=await browser.newPage({viewport:{width:1280,height:800}})
page.setDefaultTimeout(75000)
const errors=[]
page.on('pageerror',e=>errors.push(e.message))
page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,230))})
page.on('response',r=>{if(!r.ok())errors.push(r.url()+' '+r.status())})
const press=key=>page.keyboard.press(key)
const shot=async id=>page.screenshot({path:'data/checks/chapter-'+id+'.jpg',quality:94})
let current
const seen=new Set()
async function ready(id){
  await page.waitForFunction(id=>window.__travel?.graph.current===id&&document.querySelector('#stats').dataset.ready,id)
  const report=await page.evaluate(async()=>{
    const {landingFor}=await import('/chapter.js')
    const {graph,gates,missing,landing}=window.__travel,c=window.__collision
    const bad=missing.map(d=>d.to+' missing')
    for(const {p,door} of gates){
      const [x,,z]=door.trigger.point
      if(!Number.isFinite(c.ground(p))||Math.hypot(p.x-x,p.z-z)>1.6)bad.push([door.to,p.toArray()])
    }
    for(const e of graph.edges.filter(e=>e.to===graph.current)){
      for(const d of e.doors??[]){
        const arrival=landingFor(graph,new URLSearchParams({from:e.from,via:d.entrance}),c)
        if(!arrival.position||arrival.entrance!==d.entrance)bad.push('anchor '+d.entrance)
      }
    }
    if(!landing?.position)bad.push('spawn')
    return {bad,links:gates.length,miss:landing?.position?.distanceTo(window.__charModel.position),
      count:window.__scene.getObjectByName('srd_layout').children.length}
  })
  console.log(id,report.count,report.links,'links',report.bad.length?'check '+JSON.stringify(report.bad):'ok')
  assert.ok(report.count>0&&report.miss<.12)
  assert.equal(report.links,graph.edges.filter(e=>e.from===id).flatMap(e=>e.doors??[]).length)
  assert.deepEqual(report.bad,[])
  assert.deepEqual(errors,[])
  if(!seen.has(id))await shot(id)
  seen.add(id)
  current=id
}
async function select(id){
  await press('m')
  await page.click('#railMap button[data-id="'+id+'"]')
}
async function hop(end){
  const next=route({...graph,current},end)[0].to
  await select(end)
  assert.match(await page.innerText('#nextStop'),new RegExp(graph.nodes.find(n=>n.id===next).name))
  if(current==='square'&&end==='m305'){await page.waitForTimeout(240);await shot('map')}
  await page.click('#nextStop')
  await ready(next)
  assert.equal(new URL(page.url()).searchParams.get('goal'),end===next?null:end)
}
async function walk(id){
  await select(id)
  await page.click('#track')
  await page.waitForTimeout(1300)
  await page.keyboard.down('w')
  try{
    await page.waitForFunction(id=>{
      const h=document.querySelector('#gateHint')
      return !h.hidden&&h.dataset.action==='enter'&&h.dataset.to===id
    },id,{timeout:12000})
  }finally{await page.keyboard.up('w')}
  await shot('enter-'+id)
  await press('f')
  await page.waitForURL(url=>url.searchParams.get('scene')===id,{timeout:12000})
  await ready(id)
}
// Offline search only. In the browser, walk a coarse grid on the live
// collision trees, checking both directions on every candidate segment.
async function paths(){
 const {canEnter}=await import("/chapter.js")
 const c=window.__collision,spawn=window.__charModel.position
 const sets=[...c.trees,...c.walls]
 function trace(gate){
   const goal=gate.approach?.[0]??gate.p
   let start=spawn.clone(),scale=__travel.graph.current.startsWith("hotel")?.65:1.25
   const round=p=>[p.x,p.y,p.z].map(x=>Math.round(x*10)/10)
   const key=p=>[Math.round(p.x/scale),Math.round(p.y*1.2),Math.round(p.z/scale)].join('/')
   const queue=[{p:start,d:0,s:0}],seen=new Set([key(start)])
   let count=0,best=Infinity,near
   // Restrict each short step to nearby BVHs including capsule clearance.
   const probe=new c.constructor(c.stepHeight)
   while(queue.length&&count++<8200){
     let bestIndex=0
     for(let j=1;j<queue.length;j++)if(queue[j].s<queue[bestIndex].s)bestIndex=j
     const {p,d}=queue.splice(bestIndex,1)[0]
     const left=p.distanceTo(goal)
     if(gate.approach&&left<1.6){
       const v=p.clone()
       const [head,,platform]=gate.approach
       for(const target of [head,platform,gate.p]){
         c.move(v,target.clone().sub(v).setY(0))
         if(target!==gate.p&&v.distanceTo(target)>1)break
       }
       if(canEnter(gate,v,c))return {found:true,metres:Math.round(d+head.distanceTo(platform)+platform.distanceTo(gate.p))}
     }
     if(left<15&&canEnter(gate,p,c))return {found:true,metres:Math.round(d)}
     if(left<4&&!gate.approach){
        const v=p.clone()
        const part=goal.clone().sub(p).setY(0).normalize().multiplyScalar(.1)
        for(let i=0;i<40;i++){
          c.move(v,part)
          if(canEnter(gate,v,c))return {found:true,metres:Math.round(d+v.distanceTo(p))}
        }
     }
     if(left<best){best=left;near=p}
     probe.trees.clear();probe.walls.clear()
     for(const t of sets)if(t.geometry.boundingBox.distanceToPoint(p)<3.2)(c.trees.has(t)?probe.trees:probe.walls).add(t)
     for(let i=0;i<8;i++){
       let dx=Math.round(Math.sin(i*Math.PI/4))*scale,dz=Math.round(Math.cos(i*Math.PI/4))*scale
       const delta=p.clone().set(dx,0,dz)
       const next=p.clone().add(delta)
       if(seen.has(key(next)))continue
       const end=p.clone()
       probe.move(end,delta)
       const k=key(end)
       if(seen.has(k)||end.distanceTo(p)<scale*.6)continue
       const back=end.clone()
       probe.move(back,p.clone().sub(end).setY(0))
       if(back.distanceTo(p)>.23)continue
       const cost=d+p.distanceTo(end)
       seen.add(k)
       queue.push({p:end,d:cost,s:cost+end.distanceTo(goal)*1.7})
     }
   }
   return {found:false,closest:round(near),distance:best}
 }
 return __travel.gates.map(g=>[g.links[0].to,trace(g)])
}
function stairs(){
  const c=window.__collision, failures=[]
  const legs=[[13,24.4,2.3,0],[13,24.4,3.25,0],[24.5,16.2,-1.6,5],[24.5,16.2,-1.05,5]]
  for(const [a,b,z,height] of legs)for(const pace of [.08,.047,.103,.18]){
    const p=window.__charModel.position.clone().set(a,height+.25,z)
    c.place(p)
    for(const target of [b,a]){
      const leg=target-p.x, count=Math.ceil(Math.abs(leg)/pace)
      const delta=p.clone().set(leg/count,0,0)
      for(let i=0;i<count;i++)c.move(p,delta)
      if(Math.abs(p.x-target)>.1)failures.push({z,pace,target,actual:p.toArray()})
    }
  }
  return failures
}
async function checkPaths(){
  const failed=[]
  for(const id of ['m202','square','undercity','hotel_lobby','hotel_corridor','m305','museum','m201']){
    await page.goto(base+'/?scene='+id)
    await ready(id)
    const routes=await page.evaluate(paths)
    console.log(id,JSON.stringify(routes))
    for(const [to,path] of routes)if(!path.found)failed.push([id,to,path])
    if(id==='undercity')assert.deepEqual(await page.evaluate(stairs),[])
  }
  assert.deepEqual(failed,[])
  console.log('PASS approaches and stairs')
}
// Same key path as a player. Start on the street, use T at the stair
// head and platform, then trigger the door and the return interaction.
async function train(){
  await page.goto(base+'/?scene=chapter01&goal=undercity')
  await ready('square')
  const [head,,platform]=graph.edges.find(e=>e.from==='square'&&e.to==='undercity').doors[0].approach
  for(const marker of [head,platform]){
    await press('t')
    await page.waitForTimeout(1200)
    await page.keyboard.down('w')
    try{
      await page.waitForFunction(([x,y,z])=>{
        const p=window.__charModel.position
        return Math.hypot(p.x-x,p.y-y,p.z-z)<1.6
      },marker.point,{timeout:35000})
    }finally{await page.keyboard.up('w')}
    await page.waitForTimeout(380)
  }
  await shot('platform')
  await walk('undercity')
  await walk('square')
  assert.equal(new URL(page.url()).searchParams.get('via'),'101010110')
  console.log('PASS station round trip')
}
async function tour(){
  await page.goto(base+'/?scene=chapter01')
  await ready('square')
  await select('m305')
  assert.equal(await page.locator('#railMap button').count(),16)
  assert.equal(await page.locator('#railLines .active').count(),3)
  assert.equal(await page.locator('#railMap').evaluate(e=>getComputedStyle(e).position),'relative')
  await press('Escape')
  await hop('hotel_lobby')
  await walk('square')
  await hop('hotel_lobby')
  await hop('hotel_corridor')
  await walk('hotel_lobby')
  await hop('hotel_corridor')
  await hop('hotel_room')
  await walk('hotel_corridor')
  await hop('square')
  await hop('square')
  if(!process.argv.includes('--short')){
    for(const id of ['m305','m305','m305'])await hop(id)
    await walk('m202')
    await hop('undercity')
    await hop('m201')
    await walk('undercity')
    for(const id of ['cheap_room','clinic','boxing_club']){
      await hop(id)
      await walk('undercity')
    }
    await hop('square')
    for(const id of ['museum','machinehouse','florist','qlipoth','city_battlefield']){
      await hop(id)
      if(id==='florist'||id==='machinehouse')await walk('square')
      else await hop('square')
    }
    assert.equal(seen.size,16)
  }
  assert.deepEqual(errors,[])
  console.log('PASS',seen.size,'scenes')
}
try{
  if(process.argv.includes('--paths'))await checkPaths()
  else if(process.argv.includes('--train'))await train()
  else await tour()
}finally{await browser.close()}
