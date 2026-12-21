import {chromium} from 'playwright'
const browser=await chromium.launch({channel:'chrome'})
const page=await browser.newPage({viewport:{width:960,height:540}})
await page.goto('http://127.0.0.1:5190/?scene=m305',{waitUntil:'domcontentloaded'})
await page.waitForFunction(()=>window.__scene?.getObjectByName('srd_layout'),{timeout:60000}).catch(()=>{})
await page.waitForTimeout(6000)
// 实验：全部布局材质 metalness 0 / roughness 0.92
await page.evaluate(()=>{
  window.__scene.getObjectByName('srd_layout').traverse(o=>{
    if(o.isMesh)for(const m of [o.material].flat()){
      if(m&&m.isMeshStandardMaterial){m.metalness=0;m.roughness=.92;m.needsUpdate=true}
    }
  })
})
await page.waitForTimeout(1200)
await page.screenshot({path:'data/checks/spec_off.png'})
console.log('specular-off screenshot saved')
await browser.close()
