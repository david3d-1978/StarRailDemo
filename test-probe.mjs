import {chromium} from 'playwright'
const browser=await chromium.launch({channel:'chrome'})
const page=await browser.newPage({viewport:{width:960,height:540}})
await page.goto('http://127.0.0.1:5190/',{waitUntil:'domcontentloaded'})
await page.waitForFunction(()=>window.__scene?.getObjectByName('srd_layout'),{timeout:60000}).catch(()=>{})
await page.waitForTimeout(5000)
const info=await page.evaluate(()=>{
  const g=window.__scene.getObjectByName('srd_layout')
  const out={ground:[],samples:[],totalInvisible:0,totalVisible:0}
  const seen=new Set()
  g.traverse(o=>{
    if(!o.isMesh)return
    const mats=[o.material].flat()
    for(const m of mats){
      if(m.visible===false)out.totalInvisible++;else out.totalVisible++
    }
    const asset=(o.parent?.userData?.layoutAsset)||''
    if(/grd_m305_0/.test(asset)&&out.ground.length<3){
      out.ground.push({mesh:o.name,mats:mats.map(m=>({name:m.name,vis:m.visible!==false,hasMap:!!m.map,color:m.color?.getHexString()}))})
    }
    if(!seen.has(asset)&&out.samples.length<8){
      seen.add(asset)
      out.samples.push({asset,mesh:o.name,mats:mats.map(m=>({name:m.name,hasMap:!!m.map,vis:m.visible!==false}))})
    }
  })
  return out
})
console.log(JSON.stringify(info,null,1).slice(0,3000))
await browser.close()
