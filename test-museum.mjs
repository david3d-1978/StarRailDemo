// Uses the local museum export; no teleport or direct position writes.
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'

const url='http://127.0.0.1:'+(process.env.PORT||5190)
const browser=await chromium.launch({channel:'chrome'})
try{
  await mkdir('data/checks',{recursive:true})
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  const errors=[],loaded=new Set()
  page.setDefaultTimeout(30000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,240))})
  page.on('response',res=>{
    if(res.ok())loaded.add(new URL(res.url()).pathname)
    else errors.push(res.url()+' '+res.status())
  })
  const manifest=await (await fetch(url+'/api/scene')).json()
  assert.equal(manifest.chunks[0].key,'Lobby_02')
  await page.goto(url)
  await page.locator('#stats[data-ready=true]').waitFor()
  const key=page.keyboard
  const pos=async()=> (await page.getAttribute('#stats','data-position')).split(',').map(Number)
  const until=(axis,sign,value)=>page.waitForFunction(([axis,sign,value])=>{
    const p=document.querySelector('#stats').dataset.position.split(',').map(Number)
    return p[axis]*sign>=value*sign
  },[axis,sign,value])
  const shot=async name=>{
    console.log(name,await pos(),await page.textContent('#stream'))
    await page.screenshot({path:'data/checks/museum-'+name+'.png'})
  }
  const start=await pos()
  assert.deepEqual(start,[4.3,.67,-6.5])
  const hall=manifest.chunks[0]
  for(const file of [...hall.parts.map(a=>a.model),...hall.floors,...hall.walls,...hall.camera])assert(loaded.has(file.url),file.name)
  if(manifest.icon){
    assert(loaded.has(manifest.icon.url))
    const extras=Object.values(manifest.surfaces).filter(s=>s.tablet||s.history)
    assert.equal(extras.length,11)
    for(const s of extras)assert(loaded.has(s.map.url),s.map.name)
    assert(!JSON.stringify(manifest).includes('export_env_art'))
  }
  await page.click('#pause')
  const capture=async()=>{
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
    return page.screenshot({clip:{x:430,y:0,width:830,height:800}})
  }
  const set=async(id,value)=>page.locator('#'+id).evaluate((el,v)=>{
    el.value=v;el.dispatchEvent(new Event('input'))
  },value)
  const initialMode=await page.inputValue('#lighting')
  const {profiles,warnings}=manifest.lighting
  assert.deepEqual(warnings,[])
  const museum=profiles.find(p=>p.id==='museum')
  assert.equal(initialMode,museum?'museum':'blue')
  if(museum){
    assert.equal(await page.getAttribute('#profileSource','title'),museum.file)
    assert(museum.g.AmbientColor.length>0)
    assert(museum.f.FogFar>museum.f.FogNear)
  }
  const baseline=await capture()
  assert.equal(await page.inputValue('#pipeline'),'hybrid')
  assert.equal(manifest.surfaces.stone.ssr,true)
  for(const control of ['reflection','bloom','grading']){
    const initial=await page.inputValue('#'+control)
    await set(control,'0')
    assert(!baseline.equals(await capture()),control+' must change the frame')
    await set(control,initial)
  }
  const modes=new Map()
  for(const mode of ['classic','planar','ssr','hybrid']){
    await page.selectOption('#pipeline',mode)
    const frame=await capture()
    for(const [other,image] of modes)assert(!image.equals(frame),other+' vs '+mode)
    modes.set(mode,frame)
    if(mode==='ssr'){
      const amount=await page.inputValue('#reflection')
      await set('reflection','0')
      assert(!frame.equals(await capture()),'screen-space hits without planar fallback')
      await set('reflection',amount)
    }
  }
  assert(modes.get('hybrid').equals(baseline),'post-processing round trip')
  for(const preset of [...profiles.map(p=>p.id),'blue','day','neutral']){
    if(preset===initialMode)continue
    await page.selectOption('#lighting',preset)
    assert(!baseline.equals(await capture()),preset)
    assert.equal(await page.getAttribute('#profileSource','title'),profiles.find(p=>p.id===preset)?.file||'')
  }
  await page.selectOption('#lighting',initialMode)
  assert(baseline.equals(await capture()),'lighting preset round trip')
  console.log('Museum textures, light presets, reflection and bloom OK',profiles.map(p=>p.id))
  await page.click('#pause')
  await key.press('h')
  await shot('spawn')

  await key.down('w')
  await until(2,1,1)
  await key.up('w')
  await key.press('Shift')
  await page.waitForTimeout(650)
  await key.down('d')
  await until(0,-1,2.18)
  await page.waitForTimeout(500)
  assert(Math.abs((await pos())[0]-2.15)<.04)
  await shot('wall')
  await key.down('w')
  await until(2,1,4.6)
  assert(Math.abs((await pos())[0]-2.15)<.04)
  await key.up('w')
  await key.up('d')
  await key.press('h')
  await page.click('#reset')
  await page.waitForFunction(()=>document.querySelector('#stats').dataset.position==='4.300,0.670,-6.500')
  await key.press('h')

  await key.press('Shift')
  await key.down('s')
  await until(2,-1,-18)
  await shot('threshold')
  await until(2,-1,-43)
  await key.up('s')
  await key.press('Shift')
  await page.waitForTimeout(700)
  const end=await pos()
  await shot('stairs')
  assert(Math.abs(end[1]-.151)<.01)
  assert.equal(await page.textContent('#warning'),'')
  assert.deepEqual(errors,[])
  console.log('Museum spawn, exhibit collision, slide, doorway, stairs and materials OK')
}finally{await browser.close()}
