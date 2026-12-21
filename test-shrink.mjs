import {chromium} from 'playwright'
const browser=await chromium.launch({channel:'chrome'})
const page=await browser.newPage({viewport:{width:640,height:360}})
await page.goto('http://127.0.0.1:5190/?scene=museum',{waitUntil:'domcontentloaded'})
await page.waitForFunction(()=>window.__charModel&&window.__scene,{timeout:60000}).catch(()=>{})
await page.waitForTimeout(6000)
async function sample(label,frames=6,gap=150){
  const rows=[]
  for(let i=0;i<frames;i++){
    rows.push(await page.evaluate((label)=>{
      const m=window.__charModel
      let head=null,ankle=null
      m.traverse(o=>{if(o.isBone){if(o.name==='Head_M')head=o;if(o.name==='Root_M')ankle=o}})
      if(!head||!ankle)return {label,err:'bone missing'}
      m.updateMatrixWorld(true)
      const hv=new head.position.constructor(),av=new ankle.position.constructor()
      head.getWorldPosition(hv);ankle.getWorldPosition(av)
      return {label,headY:+hv.y.toFixed(3),ankleY:+av.y.toFixed(3),height:+(hv.y-av.y).toFixed(3)}
    },label))
    if(i<frames-1)await page.waitForTimeout(gap)
  }
  return rows
}
const idle=await sample('idle')
await page.keyboard.down('w')
await page.waitForTimeout(900)
const run=await sample('run')
await page.keyboard.up('w')
await page.waitForTimeout(1800)
const stop=await sample('stop')
const pick=rows=>rows.map(r=>r.height??r.err)
console.log('idle heights:',pick(idle))
console.log('run  heights:',pick(run))
console.log('stop heights:',pick(stop))
console.log('detail run:',JSON.stringify(run.slice(0,2)))
await browser.close()
