// Local integration test. Requires the running Node gateway and SrData service.
import {chromium} from 'playwright'
import {PNG} from 'playwright-core/lib/utilsBundle'
import assert from 'node:assert/strict'
import {mkdir,readdir,readFile} from 'node:fs/promises'

const base='http://127.0.0.1:'+(process.env.PORT||5190)
// MSAA resolves can round a channel one level differently after a pass change.
function sameFrame(first,second){
  const a=PNG.sync.read(first),b=PNG.sync.read(second)
  if(a.width!==b.width||a.height!==b.height)return false
  return a.data.every((v,i)=>Math.abs(v-b.data[i])<=1)
}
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
    // The cabinet walk starts at the service spawn, not the chapter gate.
    await page.goto(base+'/?scene='+id+(id==='museum'?'&entry=layout':''))
    await page.locator('#stats[data-ready=true]').waitFor()
    // Observe real Chromium events after handlers on the game document.
    await page.evaluate(()=>{
      window.inputCheck=[]
      for(const type of ['contextmenu','keydown'])window.addEventListener(type,e=>{
        if(type==='keydown'&&e.code!=='KeyA')return
        window.inputCheck.push([type,e.defaultPrevented])
      })
    })
    await page.keyboard.press('Control+a')
    await page.mouse.click(44,64,{button:'right'})
    await page.mouse.click(704,420,{button:'right'})
    assert.deepEqual(await page.evaluate(()=>window.inputCheck),[
      ['keydown',true],['contextmenu',true],['contextmenu',true]
    ])
    assert.equal(await page.evaluate(()=>getSelection().toString()),'')
    assert.equal(await page.locator('aside').evaluate(el=>getComputedStyle(el).userSelect),'none')
    const prefabKeys=Object.keys(raw.assets).filter(k=>raw.assets[k].source)
    const info=await page.evaluate(async keys=>{
      const T=await import('three')
      const scene=window.__scene,layout=scene.getObjectByName('srd_layout')
      const body=window.__charModel.getObjectsByProperty('name','Body').find(o=>o.isMesh)
      const cases=layout.children.filter(p=>p.userData.layoutAsset.endsWith('cabinet_03b'))
      const invisible=new Set(),fallbacks=new Set(),arenaFallbacks=new Set()
      const centres=[],mineSlots=[],prefabs=[]
      for(const asset of layout.children){
        const id=asset.userData.layoutAsset
        if(/(?:minebox_0[13]|carton_01|underironplate_02|under_poster_18|understeelframe_01|bd_under_furnacedome)_lod0$/.test(id)){
          centres.push([id,asset.position.toArray(),-T.MathUtils.radToDeg(asset.rotation.y),
            new T.Box3().setFromObject(asset).getCenter(new T.Vector3()).toArray()])
        }
        if(/collider/i.test(id))continue
        if(keys.includes(id)){
          const box=new T.Box3().setFromObject(asset)
          const meshes=[]
          asset.traverseVisible(m=>{
            if(m.isMesh)meshes.push({node:m.name,path:m.userData.path,slots:[m.material].flat().map(mat=>
              mat.visible&&!mat.userData.arenaFallback&&(mat.map||!mat.userData.def?.map)?mat.name:null)})
          })
          prefabs.push({id,yaw:-T.MathUtils.radToDeg(asset.rotation.y),position:asset.position.toArray(),centre:box.getCenter(new T.Vector3()).toArray(),
            size:box.getSize(new T.Vector3()).toArray(),meshes})
        }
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
        shared:layout.children.filter(c=>c.userData.sharedCollision).map(c=>c.userData.sharedCollision),
        prefabs,height:window.__charModel.userData.visibleHeight,
        toon:[body.material].flat().filter(m=>m.visible).every(m=>m.isShaderMaterial)}
    },prefabKeys)
    console.log(id,info.count,'instances',info.walls,'wall meshes',errors.slice(0,2))
    console.log('Hidden non-collider assets',info.invisible.length,'with local finishes',info.fallbacks.length+info.arenaFallbacks.length)
    assert.equal(info.count,raw.instances.length)
    for(const {mesh} of Object.values(raw.assets))assert(requests.has(mesh),mesh)
    assert(info.toon&&info.height>1.5)
    assert.equal(info.reflection,false,'no legacy planar mirror on a layout')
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
      assert.deepEqual(info.invisible,[])
      assert.equal(raw.stats.skipped,0)
      assert.equal(raw.stats.convertErrors,0)
      assert.deepEqual(raw.stats.bindingErrors,{})
      assert.deepEqual(raw.stats.unresolvedReasons,{})
      assert.deepEqual(raw.stats.projectionErrors,{})
      assert.equal(raw.stats.placements,1058)
      assert.equal(raw.stats.resolvedPrefabs,230)
      assert.equal(raw.stats.colliderReferences,32)
      assert.equal(info.prefabs.length,1026)
      let renderers=0
      for(const {id,meshes} of info.prefabs){
        const evidence=raw.bindingEvidence[id]
        assert.equal(evidence.requested,evidence.resolved,id)
        assert.equal(evidence.materialSource,'renderer',id)
        assert.equal(meshes.length,evidence.renderers.length,id)
        for(const {path,slots} of meshes){
          const ref=evidence.renderers.find(r=>r.node===path)
          assert(ref,id+' '+path)
          assert(slots.length>=ref.slots.length&&ref.slots.length>0,id)
          assert.deepEqual(slots,slots.map((_,i)=>ref.slots[Math.min(i,ref.slots.length-1)]),path)
          for(const slot of slots){
            const def=raw.materials[slot]
            assert(def,slot)
            if(!def.map)assert(def.floats._RefractionMode,slot)
            for(const tex of [def.map,def.normal,def.specialmap]){
              if(tex)assert(requests.has(tex.url),slot+' '+tex.name)
            }
          }
          renderers++
        }
      }
      assert.equal(renderers,1062)
      console.log('Verified museum renderer slots',renderers)
      assert.deepEqual(start,[4.3,.67,-6.5])
      assert(info.walls>0)
      assert.deepEqual(info.cases,raw.instances.filter(i=>i.a.endsWith('cabinet_03b')).map(i=>-i.pos[0]))
      assert.equal(await page.inputValue('#timeOfDay'),'museum')
      assert.equal(info.fallbacks.length,0)
      assert(![...requests].some(url=>url.startsWith('/art/')))
      assert(!requests.has('/srd/scene/museum'),'no extra fetch for guessed architecture slots')
      const surfaces=await page.evaluate(()=>{
        const scene=window.__scene
        const materials=pattern=>scene.getObjectByName('srd_layout')
          .getObjectsByProperty('isMesh',true).find(m=>pattern.test(m.name)).material
        const pane=materials(/prop_cabinet_03b$/i)[1]
        return {
          glass:pane.transparent&&!pane.depthWrite&&pane.userData.def.floats._RefractionMode,
          shadow:scene.children.some(o=>o.isDirectionalLight&&o.castShadow),
          floor:materials(/lobby_01_floor_lod0/i)[5].userData.def.floats._EnableSSR,
          legacy:!!(scene.getObjectByName('MuseumLighting')||scene.getObjectByName('MuseumProjectors'))
        }
      })
      assert.deepEqual(surfaces,{glass:1,shadow:true,floor:1,legacy:false})
      const setLighting=value=>page.locator('#timeOfDay').evaluate((select,value)=>{
        select.value=value
        select.dispatchEvent(new Event('change'))
      },value)
      await setLighting('squareNight')
      assert(!sameFrame(baseline,await frame('museum-night')),'stage lighting switch')
      await setLighting('museum')
      assert(sameFrame(baseline,await frame('museum-return')),'lighting round trip')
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
      const blocks=await Promise.all((await readdir(dir)).filter(n=>n.endsWith('_BlockData.json')&&!n.includes('_BAT_')).map(async file=>
        JSON.parse(await readFile(dir+file,'utf8')).StagePrefabInfoList))
      const placements=blocks.flat().filter(b=>b.Active!==0)
      assert.equal(raw.stats.placements,raw.instances.length+raw.stats.skipped)
      assert.equal(raw.stats.skipped,0)
      assert.deepEqual(raw.stats.unresolvedList,[])
      assert.deepEqual(raw.stats.bindingErrors,{})
      const ground='chap01_grd_m305_pb_ground_concrete_collider'
      assert.deepEqual(info.shared,[ground])
      assert.equal(raw.assets.chap01_grd_m305_pb_ground_concrete_01_collider.mesh,raw.assets[ground].mesh)
      assert.equal(info.prefabs.length,1089)
      assert.deepEqual(info.arenaFallbacks,[])
      const expectedSlots={
        bd_under_10:7,bd_under_12:7,bds_walllamp_10:1,prop_minebox_01:2,
        arch_m305_wall_01:3,prop_understeelframe_01:1,arch_wire_04:2
      }
      const checked=new Set()
      let restored=0
      for(const [name,n] of Object.entries(expectedSlots)){
        const id='chap01_'+name+'_lod0',ev=raw.bindingEvidence[id]
        checked.add(id)
        assert(ev.fromBundle&&ev.resolved.endsWith('/'+id+'.prefab'))
        const slots=ev.renderers.flatMap(r=>r.slots)
        assert.equal(slots.length,n,id)
        for(const k of slots){
          const mat=raw.materials[k]
          assert(requests.has(mat.map.url)&&requests.has(mat.normal.url),k)
        }
        assert(!info.arenaFallbacks.includes(id))
        restored+=info.prefabs.filter(p=>p.id===id).length
      }
      assert.equal(restored,20)
      assert.equal(raw.bindingEvidence.chap01_arch_under_rock_19_lod0.slots[0],'Chap01_Arch_Under_Rock_06')
      let maxError=0,renderers=0
      for(const {id,yaw,position:[x,y,z],centre,size,meshes} of info.prefabs){
        if(checked.has(id)||/rock_19|bridgewhistle|dynamicmonitor|secondaryscreen|schwarodatacenter_display_02|streetlamp_02b/.test(id)){
          const src=placements.find(p=>p.AssetPath.toLowerCase().endsWith('/'+id+'.prefab')&&
            Math.abs((p.RotY||0)-yaw)<.001&&Math.hypot((p.PosX||0)+x,(p.PosY||0)-y,(p.PosZ||0)-z)<.001)
          const {Center:c,Size:d}=src.Bound
          const error=Math.max(Math.hypot(centre[0]+c.X,centre[1]-c.Y,centre[2]-c.Z),
            Math.hypot(size[0]-d.X,size[1]-d.Y,size[2]-d.Z))
          // BD_Under_10 differs from the authored bounds by about one centimetre.
          assert(error<(id==='chap01_bd_under_10_lod0' ? .011:.001),id+' world bounds '+error)
          maxError=Math.max(maxError,error)
        }
        const e=raw.bindingEvidence[id]
        assert.equal(e.source,'prefab')
        assert.equal(e.materialSource,'renderer')
        assert.equal(e.requested,e.resolved)
        if(id.includes('secondaryscreen'))assert.equal(meshes.length,12)
        assert.equal(meshes.length,e.renderers.length)
        for(const {node,slots} of meshes){
          renderers++
          const ref=e.renderers.find(r=>r.node.split('/').at(-1)===node)
          assert.match(ref.meshPathId,/^-?[0-9]+$/)
          assert(slots.length>0)
          assert.deepEqual(slots,ref.slots.length===1?slots.map(()=>ref.slots[0]):ref.slots)
          for(const slot of slots){
            const mat=raw.materials[slot]
            assert(requests.has((mat.secondtex||mat.map).url),slot)
            if(mat.thirdtex)assert(requests.has(mat.thirdtex.url))
          }
        }
      }
      assert.equal(renderers,1125)
      console.log('Prefab placements',info.prefabs.length,'renderers',renderers,'max targeted bounds error (m)',maxError)
      for(const [id,[x,y,z],yaw,centre] of info.centres){
        const {X,Y,Z}=placements.find(p=>p.AssetPath.toLowerCase().endsWith('/'+id+'.prefab')&&
          Math.abs((p.RotY||0)-yaw)<.005&&Math.hypot(p.PosX+x,p.PosY-y,p.PosZ-z)<.005).Bound.Center
        assert(Math.hypot(centre[0]+X,centre[1]-Y,centre[2]-Z)<.01,id+' bounds')
      }
      console.log('Checked layout centres',info.centres.length,'two-slot mine boxes',info.mineSlots.length)
      assert.equal(info.fallbacks.length,0)
      assert.deepEqual(info.invisible,[])
      assert.equal(manifest.lighting.profiles[0].id,'m305')
      // The smaller, night-only stage uses the same lighting as batched layouts.
      assert(await page.evaluate(()=>__scene.userData.roomUniforms.outdoor.value===1&&
        __scene.userData.roomUniforms.lightCells.value===__scene.userData.lightGrids.get('night').texture))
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
