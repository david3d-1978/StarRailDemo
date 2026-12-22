// Local integration test against the supplied StageData, SrData and Node gateway.
import assert from 'node:assert/strict'
import {mkdir,readdir,readFile} from 'node:fs/promises'
import {chromium} from 'playwright'

const base='http://127.0.0.1:'+(process.env.PORT||5190)
const ids=['machinehouse','hotel_lobby','hotel_corridor','hotel_room']
await mkdir('data/checks',{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
const page=await browser.newPage({viewport:{width:1280,height:800}})
page.setDefaultTimeout(60000)
const errors=[],requests=new Set()
page.on('pageerror',e=>errors.push(e.message))
page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,300))})
page.on('response',r=>r.ok()?requests.add(new URL(r.url()).pathname):errors.push(r.url()+' '+r.status()))
const pos=async()=> (await page.getAttribute('#stats','data-position')).split(',').map(Number)
const shot=async(id,tag)=>page.screenshot({path:'data/checks/'+id+'-'+tag+'.jpg',quality:94})
try{
  for(const id of ids){
    const dir='data/layout/'+id+'/blocks/'
    const files=(await readdir(dir)).filter(f=>f.endsWith('_BlockData.json')&&!f.includes('_BAT_'))
    const blocks=await Promise.all(files.map(async f=>JSON.parse(await readFile(dir+f,'utf8'))))
    const placements=blocks.flatMap(b=>b.StagePrefabInfoList).filter(p=>p.Active!==0&&p.AssetPath)
    const manifest=await (await fetch(base+'/api/scene?scene='+id)).json()
    const {layout,lighting,materials}=manifest
    assert.equal(layout.layoutSource,'blocks')
    assert.equal(layout.instances.length,placements.length)
    assert.equal(layout.stats.skipped,0)
    assert.deepEqual(layout.stats.bindingErrors,{})
    assert.equal(layout.stats.convertErrors,0)
    assert.equal(lighting.profiles[0].id,id)
    assert.equal(layout.stats.resolvedPrefabs+layout.stats.colliderReferences,layout.stats.uniqueAssets)
    const expected=placements.map(p=>p.AssetPath.split('/').pop().replace(/\.prefab$/i,'').toLowerCase()).sort()
    assert.deepEqual(layout.instances.map(p=>p.a).sort(),expected)
    requests.clear()
    if(id==='hotel_corridor'||id==='hotel_room'){
      await Promise.all([page.waitForURL('**/?scene='+id),page.selectOption('#area',id)])
    }else await page.goto(base+'/?scene='+id)
    await page.locator('#stats[data-ready=true]').waitFor()
    const state=await page.evaluate(()=>{
      const scene=window.__scene,layout=scene.getObjectByName('srd_layout')
      const drawn=[]
      for(const p of layout.children){
        const key=p.userData.layoutAsset
        if(key.includes('collider'))continue
        const meshes=[]
        p.traverseVisible(m=>{
          if(m.isMesh)meshes.push({node:m.name,slots:[m.material].flat().map(t=>({
            name:t.name,visible:t.visible,texture:!!t.map,glass:t.transparent
          }))})
        })
        drawn.push({key,meshes})
      }
      return {drawn,count:layout.children.length,lighting:!!scene.userData.characterLight,
        camera:window.__collision.camera.size,floors:window.__collision.trees.size}
    })
    assert.equal(state.count,placements.length)
    assert(state.floors&&state.camera&&state.lighting)
    assert.equal(await page.textContent('#warning'),'')
    for(const asset of Object.values(layout.assets))assert(requests.has(asset.mesh),asset.mesh)
    let rendererCount=0
    for(const {key,meshes} of state.drawn){
      const binding=layout.bindingEvidence[key]
      assert.equal(binding.materialSource,'renderer')
      assert.equal(binding.requested,binding.resolved)
      assert.equal(meshes.length,binding.renderers.length,key)
      for(const {node,slots} of meshes){
        rendererCount++
        const ref=binding.renderers.find(r=>r.node.split('/').at(-1)===node)
        assert(ref,key+' '+node)
        for(const [i,s] of slots.entries()){
          assert.equal(s.name,ref.slots[ref.slots.length===1?0:i])
          assert(s.visible)
          const material=materials[s.name]
          if(material.map)assert(s.texture&&requests.has(material.map.url),s.name)
          else assert(s.glass&&material.floats._RefractionMode,s.name)
          if(material.normal)assert(requests.has(material.normal.url),s.name)
        }
      }
    }
    const start=await pos()
    assert(start.every(Number.isFinite)&&Math.abs(start[1]-(await page.evaluate(()=>window.__travel?.landing?.anchor.point[1]??0)))<.3,id+' floor '+start)
    await page.keyboard.press('h')
    await page.waitForTimeout(350)
    await shot(id,'spawn')
    await page.keyboard.down('w')
    try{
      await page.waitForFunction(p=>{
        const [x,,z]=document.querySelector('#stats').dataset.position.split(',').map(Number)
        return Math.hypot(x-p[0],z-p[2])>1.65
      },start,{timeout:9000})
    }finally{await page.keyboard.up('w')}
    const finish=await pos()
    const rise=finish[1]-start[1]
    // At the authored hotel entrance W immediately ascends the main stairs.
    if(id==='hotel_lobby'&&start[1]<-6)assert(rise>0&&rise<1.6,'lobby stairs '+rise)
    else assert(Math.abs(rise)<.32,id+' ground step')
    console.log(id,state.count,'placements',rendererCount,'renderers',start,'->',finish)
    await page.waitForTimeout(400)
    await shot(id,'walk')
    await page.keyboard.press('h')
    await page.locator('#reset').click()
    await page.waitForTimeout(400)
    assert.deepEqual(await pos(),start)
    assert.deepEqual(errors,[])
  }
}finally{await browser.close()}
