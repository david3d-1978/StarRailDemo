// Local integration test. Requires the running Node gateway and SrData service.
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {mkdir,readdir,readFile} from 'node:fs/promises'

const base='http://127.0.0.1:'+(process.env.PORT||5190)
await mkdir('data/checks',{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
try{
  for(const id of ['museum','m305']){
    const page=await browser.newPage({viewport:{width:1152,height:720}})
    page.setDefaultTimeout(45000)
    const errors=[],requests=new Set()
    page.on('pageerror',e=>errors.push(e.message))
    page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,320))})
    page.on('response',r=>r.ok()?requests.add(new URL(r.url()).pathname):errors.push(r.url()+' '+r.status()))
    const raw=await (await fetch('http://127.0.0.1:5290/srd/layout/'+id)).json()
    const manifest=await (await fetch(base+'/api/scene?scene='+id)).json()
    assert.equal(manifest.sceneId,id)
    assert.deepEqual(manifest.layout.instances,raw.instances)
    assert(raw.instances.length>0)
    await page.goto(base+'/?scene='+id)
    await page.locator('#stats[data-ready=true]').waitFor()
    const info=await page.evaluate(async()=>{
      const T=await import('three')
      const scene=window.__scene,layout=scene.getObjectByName('srd_layout')
      const body=window.__charModel.getObjectsByProperty('name','Body').find(o=>o.isMesh)
      const cases=layout.children.filter(p=>p.userData.layoutAsset.endsWith('cabinet_03b'))
      const invisible=new Set(),fallbacks=new Set(),arenaFallbacks=new Set()
      const centres=[],mineSlots=[]
      for(const asset of layout.children){
        const id=asset.userData.layoutAsset
        if(/(?:minebox_0[13]|carton_01|underironplate_02|under_poster_18|understeelframe_01|bd_under_furnacedome)_lod0$/.test(id)){
          centres.push([id,asset.position.toArray(),-T.MathUtils.radToDeg(asset.rotation.y),
            new T.Box3().setFromObject(asset).getCenter(new T.Vector3()).toArray()])
        }
        if(/collider/i.test(id))continue
        let drawn=false
        asset.traverseVisible(o=>{
          if(!o.isMesh)return
          if(id.endsWith('minebox_03_lod0'))mineSlots.push([o.material].flat().map(m=>m.map?m.name:null))
          for(const m of [o.material].flat()){
            if(m.visible)drawn=true
            if(m.userData.museumFallback)fallbacks.add(id)
            if(m.userData.arenaFallback)arenaFallbacks.add(id)
          }
        })
        if(!drawn)invisible.add(id)
      }
      return {count:layout.children.length,centres,mineSlots,reflection:!!scene.getObjectByName('MarbleReflection'),
        walls:window.__collision.walls.size,cases:cases.map(p=>p.position.x),
        invisible:[...invisible],fallbacks:[...fallbacks],arenaFallbacks:[...arenaFallbacks],
        height:window.__charModel.userData.visibleHeight,
        toon:[body.material].flat().filter(m=>m.visible).every(m=>m.isShaderMaterial)}
    })
    console.log(id,info.count,'instances',info.walls,'wall meshes',errors.slice(0,2))
    console.log('Hidden non-collider assets',info.invisible.length,'with local finishes',info.fallbacks.length+info.arenaFallbacks.length)
    assert.equal(info.count,raw.instances.length)
    for(const {mesh} of Object.values(raw.assets))assert(requests.has(mesh),mesh)
    assert(info.toon&&info.height>1.5)
    assert.equal(info.reflection,id==='museum')
    const pos=async()=> (await page.getAttribute('#stats','data-position')).split(',').map(Number)
    const start=await pos()
    const key=page.keyboard
    await key.press('h')
    const frame=async(name)=>{
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
      return page.screenshot(name?{path:'data/checks/srd-'+name+'.png'}:{})
    }
    await page.evaluate(()=>{document.getElementById('reset').click();document.getElementById('pause').click()})
    const baseline=await frame(id)
    if(id==='museum'){
      assert(!info.invisible.some(name=>/artillery_01|grab_02|cabinet_03b|museum_railing|lobby_02/.test(name)))
      assert.deepEqual(start,[4.3,.67,-6.5])
      assert(info.walls>0)
      assert.deepEqual(info.cases,raw.instances.filter(i=>i.a.endsWith('cabinet_03b')).map(i=>-i.pos[0]))
      assert.equal(await page.inputValue('#lighting'),'museum')
      if(manifest.exhibitArt.art0){
        assert(requests.has(manifest.exhibitArt.art0))
        await page.evaluate(()=>document.querySelector('#projector').click())
        assert(!baseline.equals(await frame('glass')),'projection switch')
        await page.evaluate(()=>document.querySelector('#projector').click())
      }
      const mode=v=>page.evaluate(v=>{
        const p=document.getElementById('pipeline')
        p.value=v
        p.dispatchEvent(new Event('change'))
      },v)
      await mode('ssr')
      assert(!baseline.equals(await frame()),'planar fallback')
      await mode('hybrid')
      assert(baseline.equals(await frame()),'render round trip')
      await page.evaluate(()=>document.getElementById('pause').click())
      await key.down('w')
      await page.waitForFunction(()=>Number(document.querySelector('#stats').dataset.position.split(',')[2])>1)
      await key.up('w')
      await key.press('Shift')
      await page.waitForTimeout(650)
      await key.down('d')
      await page.waitForFunction(()=>Number(document.querySelector('#stats').dataset.position.split(',')[0])<2.2)
      await page.waitForTimeout(550)
      await key.up('d')
      const wall=await pos()
      console.log('cabinet contact',wall)
      assert(Math.abs(wall[0]-2.15)<.05)
      await key.down('w')
      await page.waitForFunction(()=>Number(document.querySelector('#stats').dataset.position.split(',')[2])>4.5)
      await key.up('w')
      assert(Math.abs((await pos())[0]-2.15)<.05,'cabinet slide')
    }else{
      const mine=raw.bindingEvidence.chap01_prop_minebox_03_lod0
      assert.equal(mine.meshPathId,'8470345855582177092')
      assert(info.mineSlots.length>0)
      for(const pair of info.mineSlots)assert.deepEqual(pair,mine.slots)
      assert(requests.has(raw.lift.mesh))
      const dir='data/layout/m305/blocks/'
      const blocks=await Promise.all((await readdir(dir)).filter(n=>n.includes('MAZ')).map(async file=>
        JSON.parse(await readFile(dir+file,'utf8')).StagePrefabInfoList))
      const placements=blocks.flat().filter(b=>b.Active!==0)
      for(const [id,[x,y,z],yaw,centre] of info.centres){
        const {X,Y,Z}=placements.find(p=>p.AssetPath.toLowerCase().endsWith('/'+id+'.prefab')&&
          Math.abs((p.RotY||0)-yaw)<.005&&Math.hypot(p.PosX+x,p.PosY-y,p.PosZ-z)<.005).Bound.Center
        assert(Math.hypot(centre[0]+X,centre[1]-Y,centre[2]-Z)<.01,id+' bounds')
      }
      console.log('Checked layout centres',info.centres.length,'two-slot mine boxes',info.mineSlots.length)
      assert.equal(info.fallbacks.length,0)
      assert.deepEqual(info.invisible,[])
      assert.equal(manifest.lighting.profiles[0].id,'m305')
      assert(await page.isChecked('#arenaNight'))
      for(const [name,d] of Object.entries(manifest.materials)){
        if(d.map?.name)assert(!/grd_snow|pattem/i.test(d.map.name),name)
      }
      await page.evaluate(()=>document.querySelector('#arenaNight').click())
      assert(!baseline.equals(await frame('arena-direct')),'night lighting')
      await page.evaluate(()=>document.querySelector('#arenaNight').click())
      assert(baseline.equals(await frame()),'night lighting round trip')
      assert(await page.locator('#environment').isHidden())
      assert(![...requests].some(url=>url.startsWith('/art/')))
      assert(start.every(Number.isFinite))
    }
    assert.equal(await page.textContent('#warning'),'')
    assert.deepEqual(errors,[])
    await page.close()
  }
}finally{await browser.close()}
