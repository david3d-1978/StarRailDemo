// Check the real, blended SRD pose against the visible ground, independent
// of the runtime sole sampler. Optionally capture the same frames for review.
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {chromium} from 'playwright'

const video=process.argv.includes('--video')
const base='http://127.0.0.1:'+(process.env.PORT||5190)
await mkdir('data/checks',{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
const encoder=video&&spawn('ffmpeg',['-loglevel','error','-y','-f','image2pipe','-framerate','30',
  '-c:v','mjpeg','-i','pipe:0','-c:v','libx264','-pix_fmt','yuv420p','-crf','17','-preset','fast',
  '-movflags','+faststart','data/checks/m305-motion.mp4'],{windowsHide:true,stdio:['pipe','ignore','inherit']})
const done=video&&once(encoder,'close')
try{
  const page=await browser.newPage({viewport:{width:1024,height:576}})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,220))})
  await page.addInitScript(()=>{
    const native=requestAnimationFrame.bind(window),queue=[]
    window.requestAnimationFrame=fn=>window.stepTime?queue.push(fn):native(fn)
    window.stepPose=()=>{
      window.stepTime+=1000/30
      for(const fn of queue.splice(0))fn(window.stepTime)
    }
  })
  await page.goto(base+'/?scene=m305&entry=ring')
  await page.locator('#stats[data-ready=true]').waitFor({timeout:45000})
  await page.keyboard.press('h')
  await page.evaluate(async()=>{
    const T=await import('three')
    document.getElementById('reset').click()
    await new Promise(resolve=>requestAnimationFrame(t=>{window.stepTime=t;resolve()}))
    const model=window.__charModel
    const mesh=model.getObjectsByProperty('name','Body').find(o=>o.isSkinnedMesh)
    const pos=new T.Vector3(),ray=new T.Ray(new T.Vector3(),new T.Vector3(0,-1,0))
    const socks=[]
    const {skinIndex,skinWeight}=mesh.geometry.attributes
    for(let i=0;i<skinIndex.count;i++){
      for(let j=0;j<4;j++){
        const bone=mesh.skeleton.bones[skinIndex.getComponent(i,j)]
        if(skinWeight.getComponent(i,j)>.15&&/^(Ankle|Toes)_/.test(bone?.name)){
          socks.push(i)
          break
        }
      }
    }
    if(!socks.length)throw Error('No weighted boot vertices')
    window.checkPose=capture=>{
      window.stepPose()
      let low=Infinity
      for(const i of socks)low=Math.min(low,mesh.getVertexPosition(i,pos).applyMatrix4(mesh.matrixWorld).y)
      ray.origin.copy(model.position).y+=.5
      const floor=window.__collision.ringSurface.raycastFirst(ray,T.DoubleSide,0,1)
      if(!floor)throw Error('Lost visible ring surface')
      return {state:document.querySelector('#stats').dataset.state,mm:Math.round(1000*(low-floor.point.y)),
        jpg:capture?document.querySelector('canvas').toDataURL('image/jpeg',.94).split(',')[1]:null}
    }
  })
  const events={10:['Shift','-Shift','w'],55:['Shift','-Shift'],103:['-w'],155:['q','-q'],195:['w'],234:['-w']}
  const byState={}
  for(let i=0;i<297;i++){
    for(const k of events[i]||[])await page.keyboard[k.startsWith('-')?'up':'down'](k.replace('-',''))
    const {state,mm,jpg}=await page.evaluate(capture=>window.checkPose(capture),video)
    ;(byState[state]??=[]).push(mm)
    if(video&&!encoder.stdin.write(Buffer.from(jpg,'base64')))await once(encoder.stdin,'drain')
  }
  for(const [name,a] of Object.entries(byState))console.log(name,a.length,Math.min(...a),Math.max(...a),'mm')
  assert.deepEqual(errors,[])
  for(const name of ['idle','walk','run','start','stop','pivot'])assert(byState[name]?.length,name)
  assert(Math.min(...Object.values(byState).flat())>=-8,'sole penetration')
  assert(Math.max(...byState.run)>50,'run flight phase')
  assert(Math.abs(byState.idle.at(-1))<10,'standby floor')
}finally{
  if(video)encoder.stdin.end()
  await browser.close()
  if(video)assert.equal((await done)[0],0)
}
