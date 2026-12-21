import {chromium} from 'playwright'
const browser=await chromium.launch({channel:'chrome'})
const page=await browser.newPage({viewport:{width:1280,height:720}})
const errors=[]
page.on('pageerror',e=>errors.push(e.message.slice(0,150)))
await page.goto('http://127.0.0.1:5190/?scene=museum',{waitUntil:'domcontentloaded'})
await page.waitForTimeout(12000)
const info=await page.evaluate(()=>{
  const g=window.__scene?.getObjectByName('srd_layout')
  return {layout:!!g,instances:g?.children.length??0}
})
console.log('INFO',JSON.stringify(info),'ERRORS',errors.length,errors.slice(0,2))
await page.screenshot({path:'data/checks/layout_museum.png'})
await browser.close()
