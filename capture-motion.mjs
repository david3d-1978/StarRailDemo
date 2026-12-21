// Optional reproducible WebGL recording. Step the browser render loop at 30 Hz
// so the recording is independent of GPU readback and encoder throughput.
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdir} from 'node:fs/promises'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
process.env.PORT='0'
const museum=process.argv.includes('--museum')
const service=process.argv.includes('--srd')
if(!museum)process.env.SCENE_CONFIG='none'
const {server}=await import('./server.mjs')
const browser=await chromium.launch({channel:'chrome'})
await mkdir('data/checks',{recursive:true})
const fps=30
const encoder=spawn('ffmpeg',['-loglevel','error','-y','-f','image2pipe','-framerate',String(fps),'-c:v','mjpeg','-i','pipe:0',
  '-c:v','libx264','-pix_fmt','yuv420p','-crf','17','-preset','fast','-movflags','+faststart',museum?(service?'data/checks/srd-museum.mp4':'data/checks/museum.mp4'):'data/checks/movement.mp4'],
  {windowsHide:true,stdio:['pipe','ignore','inherit']})
const finished=once(encoder,'close')
try{
  const page=await browser.newPage({viewport:{width:1024,height:576},deviceScaleFactor:1})
  page.on('pageerror',console.error)
  await page.addInitScript(()=>{
    const native=window.requestAnimationFrame.bind(window)
    const queue=[]
    window.requestAnimationFrame=callback=>window.manualFrame?queue.push(callback):native(callback)
    window.advance=dt=>{
      window.manualFrame+=dt
      for(const fn of queue.splice(0))fn(window.manualFrame)
      const data=document.querySelector('canvas').toDataURL('image/jpeg',.96)
      return {jpeg:data.split(',')[1],state:document.getElementById('stats').dataset.state}
    }
  })
  await page.goto('http://127.0.0.1:'+server.address().port+(museum?'/?scene=museum':'/'))
  await page.locator('#stats[data-ready=true]').waitFor()
  if(service&&museum)assert(await page.evaluate(()=>window.__scene.getObjectByName('srd_layout')?.children.length>0))
  await page.evaluate(async()=>{
    document.getElementById('reset').click()
    await new Promise(resolve=>requestAnimationFrame(t=>{window.manualFrame=t;resolve()}))
  })
  await page.waitForTimeout(120)
  const events=museum?{
    12:['Shift','-Shift','w'],66:['Shift','-Shift'],148:['-w'],251:['r','-r'],
    281:['w'],378:['Shift','-Shift'],408:['-w'],434:['e','-e']
  }:{
    15:['Shift','-Shift','w'],85:['-w'],126:['q','-q'],
    156:['Shift','-Shift','d'],201:['-d','a'],255:['-a','Shift','-Shift'],
    300:['s'],342:['Shift','-Shift'],379:['-s'],423:['r','-r']
  }
  const seen=new Set()
  let last
  for(let i=0;i<465;i++){
    if(museum&&i===176){await page.mouse.move(505,300);await page.mouse.down()}
    if(museum&&i>=176&&i<=226){
      const u=.5-.5*Math.cos(Math.PI*(i-176)/50)
      await page.mouse.move(505+198*u,300-35*u)
    }
    if(museum&&i===227)await page.mouse.up()
    for(const e of events[i]||[]){
      if(e.startsWith('-'))await page.keyboard.up(e.slice(1))
      else await page.keyboard.down(e)
    }
    const {jpeg,state}=await page.evaluate(ms=>window.advance(ms),1000/fps)
    if(last!==state){console.log(i,state);last=state;seen.add(state)}
    if(!encoder.stdin.write(Buffer.from(jpeg,'base64')))await once(encoder.stdin,'drain')
  }
  if(!museum)assert(seen.has('reverse'))
  for(const state of ['walk','run','pivot','start','stop'])assert(seen.has(state),state)
}finally{
  encoder.stdin.end()
  await browser.close()
  server.close()
  assert.equal((await finished)[0],0)
}
