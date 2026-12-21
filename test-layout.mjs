// Quick layout verification: load scene, wait for instances, screenshot + stats.
import {chromium} from 'playwright'
const browser=await chromium.launch({channel:'chrome'})
const page=await browser.newPage({viewport:{width:1280,height:720}})
const errors=[]
page.on('pageerror',e=>errors.push(e.message))
page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,200))})
await page.goto('http://127.0.0.1:5190/',{waitUntil:'domcontentloaded'})
// wait for scene load (stats element state) up to 60s
try{
  await page.waitForFunction(()=>{
    const el=document.getElementById('stats')
    return el?.dataset.state?.includes('就绪')||el?.dataset.state?.includes('ready')||window.__scene
  },{timeout:60000})
}catch(e){console.log('wait timeout')}
await page.waitForTimeout(8000)
const info=await page.evaluate(()=>{
  const out={instances:0,layoutGroup:false,meshes:0,collisionTrees:0}
  const g=window.__scene?.getObjectByName('srd_layout')
  out.layoutGroup=!!g
  if(g){g.traverse(o=>{if(o.isMesh)out.meshes++});out.instances=g.children.length}
  out.collisionTrees=window.__collision?.trees?.size??-1
  out.stats=document.getElementById('stats')?.dataset.state
  return out
})
console.log('INFO',JSON.stringify(info))
console.log('ERRORS',errors.length,errors.slice(0,4))
await page.screenshot({path:'data/checks/layout_m305.png'})
// bird view: reposition camera high above arena center
await page.evaluate(()=>{
  const cam=window.__camera
  if(cam){cam.position.set(0,60,40);cam.lookAt(0,0,0)}
})
await page.waitForTimeout(1500)
await page.screenshot({path:'data/checks/layout_m305_bird.png'})
await browser.close()
console.log('screenshots saved')
