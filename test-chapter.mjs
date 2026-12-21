// Local integration test. Requires the supplied chapter export and both services.
import assert from 'node:assert/strict'
import {readFile,mkdir} from 'node:fs/promises'
import {chromium} from 'playwright'
import {chapterGraph} from './chapter-graph.mjs'
import {route} from './chapter.js'
const meta=async file=>JSON.parse((await readFile('data/layout/_meta/'+file+'.json','utf8')).replace(/^\uFEFF/,''))
const graph=chapterGraph(await meta('chapter01_topology'))
const floors=new Map(graph.nodes.filter(n=>n.floor).map(n=>[n.floor,n.id]))
const reference=(await meta('MazeFloorConnectivity')).filter(e=>floors.has(e.FromFloorID)&&floors.has(e.ToFloorID))
assert.equal(floors.size,13)
assert.equal(reference.length,23)
assert.equal(graph.nodes.length,15)
assert.equal(graph.edges.length,31)
for(const r of reference)assert.ok(graph.edges.some(e=>e.from===floors.get(r.FromFloorID)&&e.to===floors.get(r.ToFloorID)&&
  e.group===r.WayPointGroupID&&e.entity===r.WayPointEntityID))
for(const {id:current} of graph.nodes)for(const {id} of graph.nodes){
  const path=route({...graph,current},id)
  if(current!==id)assert.equal(path.at(-1)?.to,id)
}
assert.deepEqual(route({...graph,current:'hotel_room'},'square').map(e=>e.to),['hotel_corridor','hotel_lobby','square'])
console.log('13 floors, 23 reference links plus 8 demo links, all destinations reachable')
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
  const report=await page.evaluate(()=>{
    const {graph,gates}=window.__travel,c=window.__collision
    const bad=[]
    for(const {p,entry,links} of gates){
      const end=entry.clone()
      c.move(end,p.clone().sub(end).setY(0))
      if(end.distanceTo(p)>.32||entry.distanceTo(p)<1.75||!Number.isFinite(c.ground(p)))
        bad.push([links[0].to,p.toArray(),end.toArray()])
    }
    const reciprocal=gates.find(g=>g.links.some(e=>e.to===new URL(location.href).searchParams.get('from')))
    return {bad,links:gates.flatMap(g=>g.links).length,
      miss:reciprocal?.entry.distanceTo(window.__charModel.position)??0,
      count:window.__scene.getObjectByName('srd_layout').children.length}
  })
  console.log(id,report.count,report.links,'links',report.bad.length?'check '+JSON.stringify(report.bad):'ok')
  assert.ok(report.count>0&&report.miss<.12)
  assert.equal(report.links,graph.edges.filter(e=>e.from===id).length)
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
  if(current==='square'&&end==='m305')await shot('map')
  await page.click('#nextStop')
  await ready(next)
  assert.equal(new URL(page.url()).searchParams.get('goal'),end===next?null:end)
}
async function walk(id,shared=false){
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
  if(shared){
    await page.waitForSelector('#chapterMap[open]')
    await page.click('#nextStop')
  }
  await ready(id)
}
// Offline search only. In the browser, walk a coarse grid on the live
// collision trees, checking both directions on every candidate segment.
function paths(){
 const c=window.__collision,spawn=window.__charModel.position
 const sets=[...c.trees,...c.walls]
 function trace(goal){
   let start=spawn.clone(),scale=1.25
   const round=p=>[p.x,p.y,p.z].map(x=>Math.round(x*10)/10)
   const key=p=>[Math.round(p.x/scale),Math.round(p.y*1.2),Math.round(p.z/scale)].join('/')
   const queue=[{p:start,d:0,s:0}],seen=new Set([key(start)])
   let count=0,best=Infinity,near
   // Restrict each short step to nearby BVHs including capsule clearance.
   const probe=new c.constructor(c.stepHeight)
   while(queue.length&&count++<4600){
     let bestIndex=0
     for(let j=1;j<queue.length;j++)if(queue[j].s<queue[bestIndex].s)bestIndex=j
     const {p,d}=queue.splice(bestIndex,1)[0]
     const left=p.distanceTo(goal)
     if(left<1.55&&Math.abs(p.y-goal.y)<.75){
        const v=p.clone()
        c.move(v,goal.clone().sub(p).setY(0))
        if(v.distanceTo(goal)<.3)return {found:true,metres:Math.round(d)}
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
 return __travel.gates.map(g=>[g.links[0].to,trace(g.p)])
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
  for(const id of ['square','undercity']){
    await page.goto(base+'/?scene='+id)
    await ready(id)
    const routes=await page.evaluate(paths)
    console.log(id,JSON.stringify(routes))
    assert.ok(routes.every(([,path])=>path.found))
    if(id==='undercity')assert.deepEqual(await page.evaluate(stairs),[])
  }
  console.log('PASS outdoor approaches and stairs')
}
async function tour(){
  await page.goto(base+'/?scene=chapter01')
  await ready('square')
  await select('m305')
  assert.equal(await page.locator('#railMap button').count(),15)
  assert.equal(await page.locator('#railLines .active').count(),3)
  assert.equal(await page.locator('#railMap').evaluate(e=>getComputedStyle(e).position),'relative')
  await press('Escape')
  await walk('city_battlefield')
  await walk('square')
  await hop('hotel_lobby')
  await walk('hotel_corridor',true)
  await walk('hotel_room')
  await walk('hotel_corridor')
  await hop('square')
  await hop('square')
  if(!process.argv.includes('--short')){
    for(const id of ['m305','m305','m305','clinic','clinic','clinic','undercity','m201','undercity','cheap_room','undercity','square'])await hop(id)
    for(const id of ['museum','machinehouse','florist','qlipoth']){
      await hop(id)
      await hop('square')
    }
    assert.equal(seen.size,15)
  }
  assert.deepEqual(errors,[])
  console.log('PASS',seen.size,'scenes')
}
try{
  if(process.argv.includes('--paths'))await checkPaths()
  else await tour()
}finally{await browser.close()}
