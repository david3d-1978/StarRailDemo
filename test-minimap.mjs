// Minimap verification: load scene, crop the minimap corner, walk forward, compare.
import {chromium} from 'playwright'
const scene=process.argv[2]||'square'
const browser=await chromium.launch({channel:'chrome'})
const page=await browser.newPage({viewport:{width:1280,height:720}})
const errors=[]
page.on('pageerror',e=>errors.push(e.message))
page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,200))})
await page.goto('http://127.0.0.1:5190/?scene='+scene,{waitUntil:'domcontentloaded'})
try{
  await page.waitForFunction(()=>window.__scene&&window.__charModel,{timeout:60000})
}catch(e){console.log('wait timeout')}
await page.waitForTimeout(11000)  // let all capture passes finish
const info=await page.evaluate(()=>{
  const holder=document.getElementById('minimap')
  const cv=document.getElementById('minimapCanvas')
  return {
    hidden:holder?.hidden,
    size:cv?[cv.width,cv.height]:null,
    pos:window.__charModel?.position.toArray().map(v=>+v.toFixed(2))
  }
})
console.log('INFO',JSON.stringify(info))
console.log('ERRORS',errors.length,errors.slice(0,3))
// full shot + minimap pixel audit (is it non-empty? diverse colors?)
const audit=await page.evaluate(()=>{
  const cv=document.getElementById('minimapCanvas')
  const ctx=cv.getContext('2d')
  const d=ctx.getImageData(0,0,cv.width,cv.height).data
  const colors=new Set()
  let nonBg=0
  for(let i=0;i<d.length;i+=16){
    const key=(d[i]>>4)+','+(d[i+1]>>4)+','+(d[i+2]>>4)
    colors.add(key)
    if(d[i+2]>60||d[i]>40)nonBg++
  }
  return {distinctColors:colors.size,sampledNonBg:nonBg}
})
console.log('AUDIT',JSON.stringify(audit))
await page.screenshot({path:'data/checks/minimap_'+scene+'.png'})
// walk forward 3s and re-shoot: player arrow should stay centered, map scrolls
await page.keyboard.down('w')
await page.waitForTimeout(3000)
await page.keyboard.up('w')
await page.waitForTimeout(600)
await page.screenshot({path:'data/checks/minimap_'+scene+'_walk.png'})
await browser.close()
console.log('done')
