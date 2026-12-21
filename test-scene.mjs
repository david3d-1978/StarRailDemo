import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import * as T from 'three'
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js'
import {OBJExporter} from 'three/addons/exporters/OBJExporter.js'
import {chromium} from 'playwright'
import {bakeCollision,CollisionWorld} from './collision.js'
import {sceneIndex} from './scene-index.mjs'
import {environmentProfiles} from './env-profile.mjs'

const v=(...args)=>new T.Vector3(...args)
function box(x,y,z,w,h,d,color=0x657399){
  const m=new T.Mesh(new T.BoxGeometry(w,h,d),new T.MeshStandardMaterial({color}))
  m.position.set(x,y,z)
  return m
}
const space=new CollisionWorld()
space.trees.add(bakeCollision(new T.Group().add(
  box(0,-.1,0,14,.2,14),box(0,1,-3,10,2,.05),
  box(1,.09,0,1,.18,2),box(3,.28,0,1,.56,2)
)))
function move(x,z){
  const p=space.place(v())
  space.move(p,v(x,0,z))
  return p
}
assert(Math.abs(move(0,-10).z+2.69)<.005)
assert(move(-3,-6).x<-2.95)
assert(Math.abs(move(1,0).y-.18)<.001)
assert(move(6,0).x<2.22)
assert(move(0,9).z<=7.001)
assert.throws(()=>space.place(v(30,0,0)))
assert(Math.abs(space.cast(new T.Ray(v(0,1,0),v(0,0,-1)),10)-2.975)<.001)
const slope=new CollisionWorld()
const ramp=box(0,0,0,4,.1,8)
ramp.rotation.x=.2
slope.trees.add(bakeCollision(ramp))
const p=slope.place(v())
slope.move(p,v(0,0,-2))
assert(p.y>.43&&p.y<.48)
console.log('Thin wall, slide, step, edge, slope, camera and spawn checks passed')

// Temporary two-cell test, no edits to the user's scene files or configuration.
const root=await mkdtemp(join(tmpdir(),'scene-test-'))
process.env.SCENE_CONFIG=join(root,'test.json')
process.env.CHARACTER_CONFIG=join(root,'character.json')
delete process.env.CHARACTER_DIR
await writeFile(process.env.CHARACTER_CONFIG,'null')
process.env.PORT='0'
globalThis.FileReader=class {
  async readAsArrayBuffer(blob){this.result=await blob.arrayBuffer();this.onloadend()}
}
const {server}=await import('./server.mjs')
const browser=await chromium.launch({channel:'chrome'})
try{
  const profilePath=join(root,'Chap01_CloseView_ADV_INT_Museum_01_Day.enviroProfile.V2Profile.json')
  await writeFile(profilePath,JSON.stringify({m_Name:'legacy'}))
  const legacy=await environmentProfiles(root)
  assert.equal(legacy.profiles.length,0)
  assert.equal(legacy.warnings.length,1)
  const rows=fields=>Object.entries(fields).map(([name,v])=>({internalName:'AutoPipelineEnvObject.'+name,v}))
  const black={x:0,y:0,z:0},white={x:1,y:1,z:1}
  const ramp={m_NumColorKeys:2,ctime0:0,key0:{r:0,g:0,b:0},ctime1:65535,key1:{r:1,g:.5,b:.25}}
  for(const exposure of [0,.15]){
    await writeFile(profilePath,JSON.stringify({
      floatPropertyDatas:rows({SceneLightIntensity:0,MainLightIntensity:1,AmbientIntensity:.4,
        FogNear:-50,FogFar:100,FogDensity:.5,Exposure:exposure}),
      Vector4PropertyDatas:rows({MainLightDir:white,SceneLightDir:black,SceneLightColor:black,MainLightColor:white,FogColor:black}),
      boolPropertyDatas:rows({EnableMainLightShadow:false}),
      gradientPropertyDatas:rows({AmbientColor:ramp,FogColor:ramp})
    }))
    const {profiles:[profile],warnings}=await environmentProfiles(root)
    assert.deepEqual(warnings,[])
    assert.equal(profile.f.Exposure,exposure)
    assert.equal(profile.b.EnableMainLightShadow,false)
    assert.deepEqual(profile.v.FogColor,[0,0,0])
    assert.deepEqual(profile.g.FogColor[1],[1,1,.5,.25])
  }
  console.log('Legacy profile fallback, V2 field types and reloading passed')
  const room=new T.Group().add(box(0,-.1,0,10,.2,10),box(-3,1,-1,1,2,1,0xffac4a))
  const next=new T.Group().add(box(0,-.1,0,10,.2,10),box(0,1,2,10,2,.06,0x4c91aa))
  const exporter=new GLTFExporter()
  for(const [name,obj] of [['first',room],['second',next]]){
    await writeFile(join(root,name+'.glb'),Buffer.from(await exporter.parseAsync(obj,{binary:true})))
  }
  next.updateMatrixWorld(true)
  await writeFile(join(root,'walls.obj'),new OBJExporter().parse(next))
  const config={root,name:'分块测试',spawn:[0,1,0],range:2.5,chunks:[
    {model:'first.glb',radius:5},{model:'second.glb',position:[0,1,-10],radius:5,collider:'walls.obj'}
  ]}
  config.chunks[0].position=[0,1,0]
  await writeFile(process.env.SCENE_CONFIG,JSON.stringify({root,chunks:[{model:'../outside.fbx'}]}))
  await assert.rejects(sceneIndex(),/超出/)
  await writeFile(process.env.SCENE_CONFIG,JSON.stringify(config))
  const url='http://127.0.0.1:'+server.address().port
  const manifest=await (await fetch(url+'/api/scene')).json()
  assert(!JSON.stringify(manifest).includes(root))
  assert.equal((await fetch(url+'/map/missing')).status,404)
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  const errors=[],requests=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,220))})
  page.on('request',r=>requests.push(new URL(r.url()).pathname))
  page.setDefaultTimeout(15000)
  await page.goto(url)
  await page.locator('#stats[data-ready=true]').waitFor()
  assert.equal(await page.textContent('#stream'),'分块 1 / 2')
  assert(!requests.includes(manifest.chunks[1].model.url))
  const position=()=>page.locator('#stats').evaluate(e=>e.dataset.position.split(',').map(Number))
  assert.deepEqual(await position(),[0,1,0])
  await page.keyboard.down('w')
  await page.waitForFunction(()=>Number(document.getElementById('stats').dataset.position.split(',')[2]) < -7.65)
  await page.waitForTimeout(500)
  const [x,y,z]=await position()
  console.log('Player at wall',x,y,z)
  assert(Math.abs(z+7.685)<.006&&y===1)
  assert.equal(await page.textContent('#stream'),'分块 2 / 2')
  assert(requests.includes(manifest.chunks[1].collider.url))
  await page.keyboard.down('d')
  await page.waitForFunction(()=>Number(document.getElementById('stats').dataset.position.split(',')[0])>1)
  assert((await position())[2]>=-7.69)
  await page.keyboard.up('w')
  await page.keyboard.up('d')
  await page.click('#reset')
  await page.locator('#stats[data-position="0.000,1.000,0.000"]').waitFor()
  assert.deepEqual(await position(),[0,1,0])
  await page.locator('#stream',{hasText:'分块 1 / 2'}).waitFor()
  await page.keyboard.down('w')
  await page.locator('#stream',{hasText:'分块 2 / 2'}).waitFor()
  await page.keyboard.up('w')
  assert.equal(requests.filter(path=>path===manifest.chunks[1].model.url).length,2)
  assert.deepEqual(errors,[])
  console.log('Browser streaming, crossing, external OBJ collider, slide, reset, unload and reload passed')
}finally{
  await browser.close()
  server.close()
  await rm(root,{recursive:true,force:true})
}
