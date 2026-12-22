// Local integration + same-camera comparison. Run after starting both
// services. --compare disables only batching/LOD in a separate browser page.
import assert from 'node:assert/strict'
import {mkdir,writeFile} from 'node:fs/promises'
import {chromium} from 'playwright'

const base='http://127.0.0.1:'+(process.env.PORT||5190)
const output='data/checks/'
await mkdir(output,{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
const results=[]
try{
  for(const id of ['m201','undercity']){
    const manifest=await (await fetch(base+'/api/scene?scene='+id)).json()
    const {layout,lighting}=manifest
    assert.equal(layout.stats.placements,layout.instances.length)
    assert.deepEqual(layout.stats.bindingErrors,{})
    assert.equal(layout.stats.convertErrors,0)
    assert.deepEqual(lighting.profiles.map(p=>p.id),['day','night'])
    assert(layout.stats.distantModels>0)
    const shots=process.argv.includes('--compare')?[false,true]:[true]
    for(const optimized of shots){
      const page=await browser.newPage({viewport:{width:1152,height:720}})
      page.setDefaultTimeout(90000)
      const errors=[],requested=new Set()
      page.on('pageerror',e=>errors.push(e.message))
      page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,300))})
      page.on('response',r=>r.ok()?requested.add(new URL(r.url()).pathname):errors.push(r.url()+' '+r.status()))
      // Aggregate shadow, scene and post-processing passes over each real frame.
      await page.route('**/main.js',async route=>{
        const r=await route.fetch()
        const body=(await r.text())
          .replace('document.body.append(r.domElement)','window.samples=[];r.info.autoReset=false;document.body.append(r.domElement)')
          .replace('const dt=Math.min(.05','r.info.reset();const begin=performance.now();const dt=Math.min(.05')
          .replaceAll('else r.render(scene,cam)','else r.render(scene,cam);samples.push([performance.now(),r.info.render.calls,r.info.render.triangles,performance.now()-begin])')
        await route.fulfill({response:r,body})
      })
      if(!optimized)await page.route('**/srd-scene.js',async route=>{
        const r=await route.fetch()
        const body=(await r.text()).replace('config.large?batchScenery','false?batchScenery')
        assert(body.includes('false?batchScenery'))
        await route.fulfill({response:r,body})
      })
      const pos=async()=> (await page.getAttribute('#stats','data-position')).split(',').map(Number)
      const shot=async tag=>page.screenshot({path:output+id+'-'+tag+'.jpg',quality:94})
      await page.goto(base+'/?scene='+id+'&entry=auto')
      await page.locator('#stats[data-ready=true]').waitFor()
      const ready=await page.evaluate(()=>Math.round(performance.now()))
      assert.equal(await page.innerText('#warning'),'')
      assert.equal(await page.inputValue('#timeOfDay'),'day')
      const checkOutdoor=async phase=>{
        const expected=layout.environmentLights.filter(l=>l.phase===phase)
        assert(expected.length>0)
        const actual=await page.evaluate(phase=>{
          const u=__scene.userData.roomUniforms
          return {outdoor:u.outdoor.value,weight:u.nightWeight.value,
            bound:u.lightCells?.value===__scene.userData.lightGrids?.get(phase)?.texture&&u.cellBounds.value.z>0,
            proxies:__scene.children.filter(o=>o.isPointLight&&o.visible).length}
        },phase)
        assert.deepEqual(actual,{outdoor:1,weight:lighting.profiles.find(p=>p.id===phase).f.EmissionWeight,
          bound:true,proxies:0})
      }
      await checkOutdoor('day')
      const state=await page.evaluate(()=>{
        const root=window.__scene.getObjectByName('srd_layout')
        const batches=window.__scene.getObjectByName('srd_batches')
        const names=new Set(),missing=new Set()
        let shadowOnly=0
        for(const prop of root.children){
          if(/collider/.test(prop.userData.layoutAsset))continue
          prop.traverse(o=>{
            if(!o.isMesh)return
            for(const mat of [o.material].flat()){
              if(!mat.colorWrite){shadowOnly++;continue}
              names.add(mat.name)
              if(!mat.map&&!mat.transparent)missing.add(mat.name)
            }
          })
        }
        return {placed:root.children.length,missing:[...missing],materials:names.size,
          batches:batches?.userData.stats,shadowOnly,trees:window.__collision.trees.size}
      })
      assert.equal(state.placed,layout.instances.length)
      assert.equal(state.shadowOnly,layout.stats.shadowOnly)
      assert.deepEqual(state.missing,[])
      assert(state.trees>0)
      if(optimized)assert(state.batches.distant>0&&state.batches.culled>0)
      for(const asset of Object.values(layout.assets)){
        assert(requested.has(asset.mesh),asset.mesh)
        if(asset.lod)assert(requested.has(asset.lod.mesh),asset.lod.mesh)
      }
      const start=await pos()
      await page.keyboard.press('h')
      await page.waitForTimeout(800)
      const metrics=await page.evaluate(async()=>{
        samples.length=0
        const start=performance.now()
        while(samples.length<85){
          if(performance.now()-start>30000)throw Error('Frame timing samples unavailable')
          await new Promise(requestAnimationFrame)
        }
        const frames=samples.slice(5)
        const latency=frames.slice(1).map((f,i)=>f[0]-frames[i][0]).sort((a,b)=>a-b)
        const mean=a=>a.reduce((s,v)=>s+v,0)/a.length
        return {fps:+(1000/mean(latency)).toFixed(1),p95:+latency[Math.floor(latency.length*.95)].toFixed(1),
          calls:Math.round(mean(frames.map(f=>f[1]))),triangles:Math.round(mean(frames.map(f=>f[2]))),
          frameWorkMs:+mean(frames.map(f=>f[3])).toFixed(2)}
      })
      results.push({id,optimized,start,ready,...metrics})
      console.log(id,optimized?'batched':'baseline',ready,metrics)
      await shot(optimized?'day':'baseline')
      if(optimized){
        if(shots.length===2){
          const before=results.at(-2)
          assert.deepEqual(start,before.start)
          assert(metrics.calls<before.calls)
        }
        await page.keyboard.press('h')
        await page.selectOption('#timeOfDay','night')
        await page.keyboard.press('h')
        await page.waitForTimeout(550)
        await checkOutdoor('night')
        await shot('night')
        const move=async(key,from,metres)=>{
          await page.keyboard.down(key)
          try{
            await page.waitForFunction(({from,metres})=>{
              const p=document.querySelector('#stats').dataset.position.split(',').map(Number)
              return Math.hypot(from[0]-p[0],from[2]-p[2])>=metres
            },{from,metres},{timeout:15000})
          }finally{await page.keyboard.up(key)}
          await page.waitForTimeout(700)
          return pos()
        }
        const end=await move('w',start,9)
        await shot('road')
        assert(Math.abs(end[1]-start[1])<4)
        const back=await move('s',end,9)
        console.log('route',start,end,back,'drawn',state.batches)
        assert(Math.hypot(back[0]-start[0],back[2]-start[2])<2)
        await page.keyboard.press('h')
        await page.locator('#reset').click()
        await page.waitForTimeout(400)
        assert.deepEqual(await pos(),start)
      }
      assert.deepEqual(errors,[])
      await page.close()
    }
  }
  await writeFile(output+'large-performance.json',JSON.stringify(results,null,2))
}finally{await browser.close()}
