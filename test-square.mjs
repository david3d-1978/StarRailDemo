// Local integration test. Requires SrData, the Node gateway and Chrome.
import {chromium} from 'playwright'
import {PNG} from 'playwright-core/lib/utilsBundle'
import {mkdir} from 'node:fs/promises'
import assert from 'node:assert/strict'

const base='http://127.0.0.1:'+(process.env.PORT||5190)
const {layout,lighting,materials}=await (await fetch(base+'/api/scene?scene=square')).json()
const masks=Object.values(layout.terrainMasks)
const masked=layout.instances.filter(i=>layout.terrainMasks[i.a])
assert.equal(masked.length,354)
assert.equal(new Set(masks.map(m=>m.url)).size,12)
assert.equal(layout.stats.skipped,0)
assert.equal(layout.stats.convertErrors,0)
const ground=materials.M_Chap01_Grd_Stone_06
const roof=materials.M_Chap01_BD_FlowerShop_Roof_01
for(const surface of [ground,roof]){
  assert.notEqual(surface.map.url,surface.terrainMap.url)
  assert.notEqual(surface.normal.url,surface.terrainNormal.url)
  assert.equal(surface.terrainMap.property,'_TerrainPackAlbedoMetallic')
}
const day=lighting.profiles.find(p=>p.id==='day')
const pool=layout.bindingEvidence.chap01_arch_pool_01_lod0
assert.deepEqual(pool.omittedEffects,[])
assert.deepEqual(pool.inactiveEffects.map(s=>s.split('/').pop()).sort(),['water_cy','water_down'])
const flows=pool.renderers.filter(r=>r.node.includes('/Eff_water_01/'))
assert.equal(flows.length,7)
assert.equal(flows.flatMap(r=>r.slots).length,13)
assert(layout.environmentLights.some(l=>l.phase==='day'&&l.direction))
assert(layout.environmentLights.some(l=>l.phase==='day'&&!l.direction))
assert(day.b.TerrainUseGlintSnow&&day.f.WispOpacity>0)
await mkdir('data/checks',{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage({viewport:{width:1720,height:720}})
  const errors=[],requests=new Set()
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,600))})
  page.on('response',r=>r.ok()?requests.add(new URL(r.url()).pathname):errors.push(r.url()+' '+r.status()))

  // Only the test page fixes the player pose and lens for visual comparisons.
  await page.route('**/main.js',async route=>{
    const response=await route.fetch()
    const body=(await response.text()).replace('camera.update(dt,paused',`if(window.fixedView){
      const [x,y,z,yaw,pitch,distance,fov]=window.fixedView
      model.position.set(x,y,z)
      model.rotation.y=yaw
      camera.reset()
      camera.pitch=camera.targetPitch=pitch
      camera.zoom=camera.radius=camera.arm=distance
      camera.update(0,zero)
      cam.fov=fov
      cam.updateProjectionMatrix()
    }else camera.update(dt,paused`)
    assert(body.includes('window.fixedView'))
    await route.fulfill({response,body})
  })
  await page.goto(base+'/?scene=square&time=day')
  await page.locator('#stats[data-ready=true]').waitFor({timeout:90000})
  await page.keyboard.press('h')
  await page.evaluate(()=>document.querySelector('#pause').click())
  const architecture=Object.entries(layout.bindingEvidence).filter(([k])=>/_(bd|arch)_/.test(k))
  const audit=await page.evaluate(keys=>{
    const bindings={}
    for(const asset of __scene.getObjectByName('srd_layout').children){
      const id=asset.userData.layoutAsset
      if(!keys.includes(id)||bindings[id])continue
      const nodes=bindings[id]={}
      asset.traverse(o=>{
        if(o.isMesh)nodes[o.userData.path]=[o.material].flat().map(m=>({
          name:m.name,visible:m.visible,transparent:m.transparent,cube:m.userData.reflectionProbe,
          map:!!m.map
        }))
      })
    }
    return bindings
  },architecture.map(([key])=>key))
  const unique=new Set()
  for(const [key,asset] of architecture){
    for(const {node,slots} of asset.renderers){
      const bound=audit[key]?.[node]
      assert(bound?.length>=slots.length,node)
      for(const [i,slot] of slots.entries()){
        unique.add(slot)
        const surface=bound[i],def=materials[slot]
        assert(surface.visible&&surface.name===slot,node+' '+slot)
        if(def.map&&!def.colors._MainSpeed)assert(surface.map,node+' '+slot)
        if(def.floats._RefractionMode){
          assert(surface.transparent,slot)
          if(def.reflectioncube){
            assert.equal(surface.cube,def.reflectioncube.name)
            assert(requests.has(def.reflectioncube.url))
          }else assert(def.colors._ReflectionFallBackColor,slot)
        }
      }
    }
  }
  console.log('Architecture prefabs and distinct materials',architecture.length,unique.size)
  const views={
    flower:[39,.013,-28,-.484,.018,5.25,45],
    church:[16,-.093,-40,Math.PI/2,-.145,5.85,58],
    crystal:[53,.007,-43,-1.52,-.139,5.85,58],
    street:[24,-.093,-39,Math.PI+.075,-.093,3.52,45],
    shop:[8.4,.01,-62,Math.PI+.18,-.072,4.25,45],
    entrance:[26.8,-.093,-44,1.62,-.185,3.91,45],
    fountain:[64,1.14,-44.5,1.42,.01,4.5,45]
  }
  for(const [name,pose] of Object.entries({...views,night:views.crystal,return:views.flower})){
    if(name==='night'||name==='return')await page.evaluate(time=>{
      const menu=document.getElementById('timeOfDay')
      menu.value=time
      menu.dispatchEvent(new Event('change'))
    },name==='night'?'night':'day')
    const state=await page.evaluate(async pose=>{
      window.fixedView=pose
      for(let i=0;i<6;i++)await new Promise(requestAnimationFrame)
      const batches=__scene.getObjectByName('srd_batches')
      const road=batches.children.find(b=>b.userData.layoutAsset==='chap01_grd_square_01_lod0')
      const sun=__scene.children.find(o=>o.isDirectionalLight)
      return {uv:road.geometry.attributes.uv1?.count,vertices:road.geometry.attributes.position.count,
        far:__cam.far,span:sun.shadow.camera.right*2,outdoor:__scene.userData.roomUniforms.outdoor.value,
        grid:!!__scene.userData.roomUniforms.lightCells.value,visible:batches.userData.stats.submitted}
    },pose)
    assert.equal(state.uv,state.vertices)
    assert(state.far>1500&&state.visible>0)
    assert.equal(state.outdoor,1)
    assert.equal(state.grid,name!=='night')
    if(name!=='night')assert.equal(state.span,day.f.VSM_CSMShadowDistance)
    const frame=await page.screenshot({path:'data/checks/square-'+name+'.png'})
    if(name==='street'||name==='shop'){
      // An intact material binding can still discard the entire pane. Measure
      // the visible contribution by hiding just the refractive submeshes.
      const key=name==='street'?'chap01_bd_hotel_01_lod0':'chap01_bd_shop_01_lod0'
      const setGlass=visible=>page.evaluate(async ({key,visible})=>{
        const asset=__scene.getObjectByName('srd_layout').children.find(o=>o.userData.layoutAsset===key)
        asset.traverse(o=>{
          if(o.isMesh&&[o.material].flat().every(m=>m.userData.def?.floats._RefractionMode))
            o.visible=visible
        })
        for(let i=0;i<4;i++)await new Promise(requestAnimationFrame)
      },{key,visible})
      await setGlass(false)
      const hidden=PNG.sync.read(await page.screenshot())
      await setGlass(true)
      const original=PNG.sync.read(frame)
      let changed=0
      for(let i=2;i<original.data.length;i+=4)
        if(Math.abs(original.data[i]-hidden.data[i])>5)changed++
      console.log(name,'glass pixels',changed)
      assert(changed>(name==='street'?3000:300),key+' glass must be visible')
    }
    if(name==='fountain'){
      const layers=await page.evaluate(()=>{
        const mesh=__scene.getObjectsByProperty('name','water_flow_up02_1').find(o=>o.isMesh)
        return {materials:mesh.material.map(m=>m.name),alpha:mesh.geometry.attributes.color.itemSize,
          draws:mesh.geometry.groups.map(g=>[g.start,g.count]),shadow:mesh.castShadow}
      })
      assert.deepEqual(layers.materials,flows.find(r=>r.node.endsWith('/water_flow_up02_1')).slots)
      assert.equal(layers.alpha,4)
      assert.equal(layers.shadow,false)
      assert.equal(layers.draws.length,4)
      assert(layers.draws.every(([start,count])=>start===0&&count===layers.draws[0][1]))
      for(const key of new Set(flows.flatMap(r=>r.slots))){
        for(const ref of ['map','noisetex','masktex'].map(k=>materials[key][k]).filter(Boolean))
          assert(requests.has(ref.url),ref.name)
      }
      // Compare the water itself. HUD timing and one-level MSAA rounding
      // elsewhere on the canvas should not affect this measurement.
      const clock=()=>page.evaluate(()=>__scene.getObjectsByProperty('name','water_flow_up02_1')
        .find(o=>o.isMesh).material[0].uniforms.elapsed.value)
      const start=await clock()
      const image=PNG.sync.read(frame)
      const changes=async()=>{
        const other=PNG.sync.read(await page.screenshot())
        let count=0
        for(let y=175;y<290;y++)for(let x=955;x<1125;x++){
          const i=(y*image.width+x)*4+1
          if(Math.abs(image.data[i]-other.data[i])>3)count++
        }
        return count
      }
      const pausedPixels=await changes()
      assert.equal(await clock(),start)
      await page.evaluate(()=>document.querySelector('#pause').click())
      await page.waitForFunction(t=>__scene.userData.stageSeconds>=t+.4,start)
      const movingPixels=await changes()
      assert(await clock()>start)
      console.log({pausedPixels,movingPixels})
      assert(pausedPixels<20&&movingPixels>200,'fountain motion must follow the pause control')
      await page.evaluate(()=>document.querySelector('#pause').click())
    }
  }
  for(const url of [day.textures.WispTex,roof.snownoise.url,ground.terrainMap.url,ground.terrainNormal.url,
    layout.terrainMasks.chap01_grd_square_01_lod0.url])assert(requests.has(url),url)
  assert.equal(await page.textContent('#warning'),'')
  assert.deepEqual(errors,[])
  console.log('Square masks, UV1, sky, stage lights, fountain passes, animation and day/night switch passed')
}finally{await browser.close()}
