// Drive the same keyboard/controller path used by the player, without
// changing the model, camera, animation mixer or collision coordinates.
import assert from 'node:assert/strict'
import {mkdir,writeFile} from 'node:fs/promises'
import {chromium} from 'playwright'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
const base='http://127.0.0.1:'+(process.env.PORT||5190)
const video=process.argv.includes('--video')
const call=process.argv.includes('--call')
const out='data/checks/'
await mkdir(out,{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
const page=await browser.newPage({viewport:{width:1024,height:576}})
const errors=[]
page.on('pageerror',e=>{errors.push(e.message);console.log(e.message.slice(0,200))})
page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,300))})
page.on('response',r=>{if(!r.ok())errors.push(r.url()+' '+r.status())})
const key=page.keyboard
const encoder=video&&spawn('ffmpeg',['-loglevel','error','-y','-f','image2pipe','-framerate','20',
  '-c:v','mjpeg','-i','pipe:0','-c:v','libx264','-pix_fmt','yuv420p','-crf','18','-preset','fast','-movflags','+faststart',
  out+'lift-trip.mp4'],{windowsHide:true,stdio:['pipe','ignore','inherit']})
const done=video&&once(encoder,'close')
let state
async function frame(n=1){
  for(let i=0;i<n;i++){
    state=await page.evaluate(record=>window.stepLift(record),video)
    if(video&&!encoder.stdin.write(Buffer.from(state.jpg,'base64')))await once(encoder.stdin,'drain')
  }
}
async function shot(tag){
  console.log(tag,state.p,state.text)
  if(video)await writeFile(out+'trip-'+tag+'.jpg',Buffer.from(state.jpg,'base64'))
  else await page.screenshot({path:out+'trip-'+tag+'.jpg',quality:93})
}
async function go(axis,goal,tag,button='w'){
  const sign=Math.sign(goal-state.p[axis])
  await key.down(button)
  let stuck=0
  for(let i=0;i<440;i++){
    const old=state.p[axis]
    await frame()
    if((state.p[axis]-goal)*sign>=0)break
    if(Math.abs(old-state.p[axis])<.001)stuck++
    else stuck=0
    if(stuck>36)break
  }
  await key.up(button)
  await frame(12)
  await shot(tag)
  assert(Math.abs(state.p[axis]-goal)<.6,tag+' missed '+goal)
}
async function face(){
  await key.press('g')
  await frame(10)
}
async function ride(dir){
  assert.equal(state.key,'F')
  const start=state.p
  await key.press('f')
  await frame()
  assert.equal(state.mode,'riding')
  const offset=state.p[1]-state.deck
  let prev=state.p[1]
  for(let j=0;j<135&&state.mode==='riding';j++){
    if(j===40)await key.press('f')
    if(j===20)await key.down('w')
    if(j===38)await key.up('w')
    await frame()
    assert((state.p[1]-prev)*dir>=-.001&&Math.abs(prev-state.p[1])<.45)
    assert(Math.abs(state.p[1]-state.deck-offset)<.003)
    assert(Math.hypot(start[0]-state.p[0],start[2]-state.p[2])<.005)
    if(j===56)await shot(dir<0?'down':'up')
    prev=state.p[1]
  }
  assert.equal(state.mode,'ready')
  assert(Math.abs((state.p[1]-start[1])*dir-30.454)<.04)
  await frame(7)
  await shot(dir<0?'bottom':'top')
}
try{
  await page.addInitScript(()=>{
    const native=requestAnimationFrame.bind(window),queue=[]
    window.requestAnimationFrame=fn=>window.testClock?queue.push(fn):native(fn)
    window.stepLift=record=>{
      window.testClock+=50
      for(const fn of queue.splice(0))fn(window.testClock)
      const guide=document.getElementById('liftGuide')
      return {p:document.getElementById('stats').dataset.position.split(',').map(Number),
        deck:window.__scene.getObjectByName('M305Lift').position.y,mode:guide.dataset.state,key:guide.dataset.key,
        text:guide.textContent,jpg:record?document.querySelector('canvas').toDataURL('image/jpeg',.92).split(',')[1]:null}
    }
  })
  await page.goto(base+'/?scene=m305'+(call?'&entry=ring':'&entry=upper'))
  await page.locator('#stats[data-ready=true]').waitFor({timeout:45000})
  await page.evaluate(async()=>new Promise(resolve=>requestAnimationFrame(t=>{window.testClock=t;resolve()})))
  await frame(3)
  if(!call){
    await shot('start')
    await go(2,78.8,'stairs')
    await face()
    await go(0,14.6,'turn')
    await face()
    await go(2,88.75,'aboard')
    await ride(-1)
    await go(0,4.4,'bridge')
    await face()
    await go(2,136,'approach')
    await go(2,153,'ring')
  }
  if(!video||call||process.argv.includes('--roundtrip')){
    await face()
    await go(2,89.2,'back')
    await face()
    if(call){
      await go(0,10,'call')
      assert.equal(state.key,'F')
      await key.press('f')
      await frame(10)
      assert.equal(state.mode,'calling')
      await key.down('w')
      await frame(32)
      await key.up('w')
      assert(state.p[0]<12.34,'empty shaft must be blocked')
      await frame(80)
      assert.equal(state.mode,'ready')
    }
    await go(0,14.6,'return')
    await ride(1)
    await go(2,79,'exit')
    await face()
    await go(0,4.32,'landing')
    await face()
    await go(2,49,'finish')
    assert(Math.abs(state.p[1]-10.77)<.18)
    await page.evaluate(()=>document.getElementById('reset').click())
    await frame(2)
    assert.equal(state.mode,'ready')
    assert.equal(state.p[2],call?152:49)
  }
  assert.deepEqual(errors,[])
  assert.equal(await page.textContent('#warning'),'')
}finally{
  if(video)encoder.stdin.end()
  await browser.close()
  if(video)assert.equal((await done)[0],0)
}
