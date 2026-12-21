import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {readFile,writeFile,mkdtemp,cp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {FBXLoader} from 'three/addons/loaders/FBXLoader.js'
import * as T from 'three'
import {unityClip} from './animation.js'
import {animationData} from './resources.mjs'

const temp=await mkdtemp(join(tmpdir(),'character-'))
const sample=join(temp,'本地 角色')
process.env.PORT='0'
process.env.SCENE_CONFIG='none'
process.env.CHARACTER_CONFIG=join(temp,'config.json')
delete process.env.CHARACTER_DIR
await writeFile(process.env.CHARACTER_CONFIG,'null')
const {server}=await import('./server.mjs')
const browser=await chromium.launch({channel:'chrome'})
try{
  const p=await browser.newPage()
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.on('console',m=>{
    if(m.type()==='error'&&!/404|400 \(Bad Request\)/.test(m.text()))errors.push(m.text().slice(0,150))
  })
  p.setDefaultTimeout(10000)
  const url='http://127.0.0.1:'+server.address().port
  const status=pattern=>p.locator('#stats',{hasText:pattern}).waitFor()
  await p.goto(url)
  await status(/Idle/)
  await p.waitForTimeout(500)
  await p.screenshot({path:'preview.jpg'})
  await p.keyboard.down('w')
  await status(/Walk.*Z -/)
  await p.click('#pause')
  await p.keyboard.up('w')
  await p.click('#toon')
  await p.route('**/porter.glb',route=>route.fulfill({status:404}),{times:1})
  await p.reload()
  await p.getByText(/加载失败/).waitFor()
  await p.reload()
  await status(/Idle/)
  console.log('GLB playback, movement and 404 recovery OK')

  await cp('samples/robot',sample,{recursive:true})
  await cp('porter.glb',join(sample,'Alternative.glb'))
  await writeFile(join(sample,'private.json'),'{}')
  await writeFile(join(sample,'Bad.anim'),Buffer.from([0,1,2]))
  const settings=JSON.parse(await readFile('character.local.example.json','utf8'))
  await writeFile(process.env.CHARACTER_CONFIG,JSON.stringify({...settings,root:sample}))
  const catalog=await (await fetch(url+'/api/character')).json()
  assert(!catalog.entries.some(x=>x.name==='private.json'))
  assert(!JSON.stringify(catalog).includes(temp))
  assert.equal((await fetch(url+'/assets/unknown')).status,404)
  assert.equal((await fetch(url+'/api/character',{headers:{Origin:'https://example.com'}})).status,403)
  const asset=name=>catalog.entries.find(x=>x.name.endsWith(name)).url
  const requests=[]
  p.on('request',r=>requests.push(r.url().slice(url.length)))
  await p.click('#refresh')
  await status(/6 骨骼.*Idle/)
  assert.equal(await p.innerText('#warning'),'')
  assert.match(await p.textContent('#names'),/Display ✓/)
  for(const file of ['Robot.fbx','Display.json','eyes.png','Idle.anim','Walk.anim'])assert(requests.includes(asset(file)),file)
  assert(!requests.includes(asset('Wave.anim')))
  assert(!requests.includes(asset('Alternative.glb')))
  await p.waitForTimeout(350)
  await p.screenshot({path:'robot-preview.jpg'})
  await p.selectOption('#clip',{label:'animation/Wave.anim'})
  await status(/Wave/)
  assert(requests.includes(asset('Wave.anim')))
  await p.click('#toon')
  await p.selectOption('#clip',{label:'Bad.anim'})
  await p.locator('#warning',{hasText:/二进制/}).waitFor()
  await status(/Idle/)
  await cp(join(sample,'animation/Wave.anim'),join(sample,'Bad.anim'))
  await p.selectOption('#clip',{label:'Bad.anim'})
  await status(/Wave/)
  await p.selectOption('#clip','')
  await p.keyboard.down('w')
  await status(/Walk.*Z -/)
  await p.keyboard.up('w')
  await p.selectOption('#model','Alternative.glb')
  await status(/5 骨骼/)
  await writeFile(join(sample,'materials/Trim.json'),JSON.stringify({
    m_Name:'Trim',m_SavedProperties:{m_TexEnvs:{_MainTex:{m_Texture:{m_PathID:42}}}}
  }))
  process.env.CHARACTER_DIR=sample
  await p.goto(url+'/?model=Robot.fbx')
  await status(/6 骨骼.*Idle/)
  assert.match(await p.innerText('#warning'),/Trim 主贴图只有资源 ID/)
  await p.selectOption('#model','Alternative.glb')
  await status(/5 骨骼.*Idle/)
  assert.deepEqual(errors,[])
  console.log('Local FBX, texture, materials, on-demand actions, errors and model switching OK')

  const bytes=await readFile(join(sample,'Robot.fbx'))
  const root=new FBXLoader().parse(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length),'')
  const raw=await animationData(join(sample,'animation/Wave.anim'))
  const {clip,missing}=unityClip(raw,root,{},'Wave')
  assert.deepEqual(missing,[])
  const mixer=new T.AnimationMixer(root)
  mixer.clipAction(clip).play()
  mixer.update(.5)
  assert(Math.abs(root.getObjectByName('ArmL').quaternion.z-Math.sin(80*Math.PI/180))<1e-5)
  const scalar={m_EditorCurves:[{path:'source',attribute:'m_LocalPosition.x',curve:{m_Curve:[{time:0,value:1},{time:1,value:3}]}}]}
  const converted=unityClip(scalar,root,{bones:{source:'Head'},positionScale:2},'test')
  assert.equal(converted.clip.tracks[0].values[3],-6)
  console.log('Bone rotation, scalar curve, alias and unit conversion OK')
}finally{
  await browser.close()
  server.close()
  await rm(temp,{recursive:true,force:true})
}
