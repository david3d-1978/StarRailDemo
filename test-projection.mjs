import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {chromium} from 'playwright'
import {PNG} from 'playwright-core/lib/utilsBundle'
import {curveValue,projectionFrame} from './projection.js'

const base='http://127.0.0.1:'+(process.env.PORT||5190)
const layout=await (await fetch(base+'/srd/layout/museum')).json()
assert.deepEqual(layout.stats.projectionErrors,{})
const key='chap01_eff_museum_projectorbeam'
const [track]=Object.values(layout.projections[key])
const renderer=layout.bindingEvidence[key].renderers.find(r=>r.node===track.node)
const def=layout.materials[renderer.slots[0]]
assert.equal(def.map.name,'Eff_Film')
assert.equal(track.switchSpeed,15)
assert.equal(track.imageSetNum,2)
assert.deepEqual(track.curve.map(k=>k.value),[0,1,1,2,2,3,3])
assert.equal(track.images.length,9)
assert.deepEqual(track.maleReplacements.map(r=>r.index),[6,7])
assert.equal(track.beam.end,4)
const photos=[...track.images,...track.maleReplacements.map(r=>r.image)]
assert.equal(new Set(photos.map(p=>p.url)).size,11)
for(const key of track.curve)assert.equal(curveValue(track.curve,key.time),key.value)
for(const set of [0,1,2]){
  for(const [i,t] of [1,7,11].entries()){
    const frame=projectionFrame(track,t,set)
    assert.equal(frame.from,set*3+i)
    assert(Math.abs(frame.weight)<1e-6)
    assert.deepEqual(projectionFrame(track,t+15,set),frame)
  }
}
const mid=projectionFrame(track,track.switchSpeed*.3375,2)
assert(mid.from===6&&mid.to===7&&Math.abs(mid.weight-.5)<1e-5)

function changed(first,second){
  const a=PNG.sync.read(first).data,b=PNG.sync.read(second).data
  let pixels=0
  for(let i=0;i<a.length;i+=4)if(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>10)pixels++
  return pixels
}

await mkdir('data/checks',{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage({viewport:{width:1194,height:794}})
  const errors=[],requests=new Set()
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,500))})
  page.on('response',r=>r.ok()?requests.add(new URL(r.url()).pathname):errors.push(r.url()))
  await page.goto(base+'/?scene=museum&entry=projection')
  await page.waitForFunction(()=>document.querySelector('#stats').dataset.position)
  await page.evaluate(()=>document.querySelector('#pause').click())
  await page.keyboard.press('h')
  const picker=page.locator('[data-projection]')
  assert.equal(await picker.inputValue(),String(track.imageSetNum))
  const frame=async(t,group,tag)=>{
    await picker.evaluate((el,g)=>{el.value=g;el.dispatchEvent(new Event('change'))},group)
    await page.evaluate(async t=>{
      window.__scene.userData.stageSeconds=t
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
    },t)
    return page.screenshot(tag?{path:'data/checks/projection-'+tag+'.png'}:{})
  }
  const first=await frame(1,'2','first')
  assert.equal(changed(first,await frame(1,'2')),0)
  assert(changed(first,await frame(7,'2','second'))>100000)
  assert(changed(first,await frame(11,'2','third'))>100000)
  assert(changed(first,await frame(1,'2-male','alternate'))>1000)
  assert(changed(first,await frame(1,'0','set1'))>100000)
  assert(changed(first,await frame(1,'1','set2'))>100000)
  assert.equal(await page.evaluate(()=>window.__scene.userData.stageSeconds),1)
  // Orbit to see the projector side-on. Hold the same camera and slide
  // while removing just the volumetric contribution for comparison.
  await page.mouse.move(440,430)
  await page.mouse.down()
  await page.mouse.move(816,430)
  await page.mouse.up()
  await page.waitForTimeout(950)
  const beam=await frame(1,'2','beam')
  await page.evaluate(()=>window.__scene.userData.projectionVolumes[0].node.position.x+=100)
  const unlit=await frame(1,'2','no-beam')
  assert(changed(beam,unlit)>1000,'beam should be visible')
  await page.evaluate(()=>window.__scene.userData.projectionVolumes[0].node.position.x-=100)
  await page.evaluate(()=>document.querySelector('#pause').click())
  await page.waitForFunction(()=>window.__scene.userData.stageSeconds>1.2)
  for(const tex of [def.map,...photos])assert(requests.has(tex.url),tex.name)
  assert(![...requests].some(url=>url.startsWith('/art/')))
  assert.equal(await page.textContent('#warning'),'')
  assert.deepEqual(errors,[])
  console.log('Projection verified: 3 sets, 9 pages, 2 replacements, film, pause and resume')
}finally{await browser.close()}
