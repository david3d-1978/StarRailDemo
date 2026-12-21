import {chromium} from 'playwright'
const browser=await chromium.launch({channel:'chrome'})
const page=await browser.newPage({viewport:{width:640,height:360}})
const warns=[]
page.on('console',m=>{const t=m.text();if(/贴图失败|warn/i.test(t))warns.push(t.slice(0,120))})
await page.goto('http://127.0.0.1:5190/?scene=m305',{waitUntil:'domcontentloaded'})
await page.waitForFunction(()=>window.__scene?.getObjectByName('srd_layout'),{timeout:60000}).catch(()=>{})
await page.waitForTimeout(7000)
const info=await page.evaluate(()=>{
  const g=window.__scene.getObjectByName('srd_layout')
  const out=[]
  const targets=['bleacher','bd_under_01','furnacedome','wall_01','bridge']
  const seen=new Set()
  g.traverse(o=>{
    if(!o.isMesh)return
    let a=o
    while(a.parent&&!a.userData.layoutAsset)a=a.parent
    const asset=a.userData.layoutAsset||''
    if(!targets.some(t=>asset.includes(t)))return
    if(seen.has(asset))return
    seen.add(asset)
    const mats=[o.material].flat().map(m=>({
      name:m.name,
      vis:m.visible!==false,
      hasMap:!!m.map,
      mapLoaded:!!(m.map&&m.map.image&&(m.map.image.width>0||m.map.image.naturalWidth>0)),
      mapSrc:m.map?String(m.map.image?.width||m.map.image||'noimg').slice(0,30):null,
    }))
    out.push({asset,mesh:o.name,mats:mats.slice(0,3)})
  })
  return out
})
console.log(JSON.stringify(info,null,1).slice(0,2400))
console.log('WARNS:',warns.length,warns.slice(0,5))
await browser.close()
