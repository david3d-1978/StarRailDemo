import {chromium} from 'playwright'
const browser=await chromium.launch({channel:'chrome'})
const page=await browser.newPage({viewport:{width:960,height:540}})
await page.goto('http://127.0.0.1:5190/',{waitUntil:'domcontentloaded'})
await page.waitForFunction(()=>window.__scene?.getObjectByName('srd_layout'),{timeout:60000}).catch(()=>{})
await page.waitForTimeout(5000)
const info=await page.evaluate(()=>{
  const g=window.__scene.getObjectByName('srd_layout')
  const out=[]
  const center=new (Object.getPrototypeOf(window.__scene.position).constructor)(0,2,0)
  g.traverse(o=>{
    if(!o.isMesh)return
    // 世界坐标包围盒中心距原点 25m 内的网格
    o.geometry.computeBoundingBox?.()
    if(!o.geometry.boundingBox)return
    const c=o.geometry.boundingBox.getCenter(new center.constructor()).applyMatrix4(o.matrixWorld)
    if(c.distanceTo(center)>25)return
    const root=o;let a=o
    while(a.parent&&!a.userData.layoutAsset)a=a.parent
    const mats=[o.material].flat().map(m=>({name:m.name,vis:m.visible!==false,hasMap:!!m.map,metalness:m.metalness,rough:m.roughness}))
    out.push({asset:a.userData.layoutAsset||'?',mesh:o.name,dist:+c.distanceTo(center).toFixed(1),mats:mats.slice(0,3),slots:mats.length})
  })
  return out.slice(0,12)
})
console.log(JSON.stringify(info,null,1).slice(0,3500))
await browser.close()
