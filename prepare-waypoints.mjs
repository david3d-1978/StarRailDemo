// Read local exports or already cached blobs in the supplied partial checkout.
// No network, no checkout writes. Only the derived index goes under ignored data/.
import {execFileSync} from 'node:child_process'
import {readFileSync,existsSync,mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {chapterGraph} from './chapter-graph.mjs'

const root=process.argv[2]||'data/tbg-sparse'
const parse=s=>JSON.parse(s.replace(/^\uFEFF/,''))
const load=file=>parse(readFileSync(file,'utf8'))
const cache=new Map()
function read(file){
  if(!/^(Config|ExcelOutput)\/[\w/.-]+\.json$/.test(file)||file.includes('..'))throw Error('Invalid reference '+file)
  if(!cache.has(file)){
    const path=join(root,file)
    const data=existsSync(path)?load(path):parse(execFileSync('git',
      ['-C',root,'--no-lazy-fetch','show','HEAD:'+file],{encoding:'utf8',maxBuffer:12e6}))
    cache.set(file,data)
  }
  return cache.get(file)
}
const topology=load('data/layout/_meta/chapter01_topology.json')
const graph=chapterGraph(topology)
const maps=new Map(read('ExcelOutput/MapEntrance.json').map(r=>[r.ID,r]))
const levels=new Map(),groups=new Map()
const additional={m201:20121001,m202:20122001,m305:20136001}
const sceneIds=new Map()
for(const node of [...graph.nodes,{id:'m202'}]){
  const floor=node.floor||additional[node.id]
  const pf='P'+Math.floor(floor/1000)+'_F'+floor
  const level=read('Config/LevelOutput/RuntimeFloor/'+pf+'.json')
  if(level.FloorID!==floor||additional[node.id]&&!level.StageData.toLowerCase().includes('_'+node.id+'_'))
    throw Error('Unexpected stage '+node.id)
  levels.set(node.id,level)
  sceneIds.set(floor,node.id)
}
function group(id,g){
  const ref=levels.get(id).GroupInstanceList.find(r=>r.ID===g&&r.GroupPath.endsWith('_G'+g+'.json'))
  if(!ref)throw Error('Missing group '+id+'/'+g)
  const data=read(ref.GroupPath)
  groups.set(id+'/'+g,{id,g,data})
  return data
}
function xyz(a){return [-(a.PosX??0),a.PosY??0,a.PosZ??0]}
function anchor(id,entrance){
  const level=levels.get(id)
  const g=entrance?.StartGroupID??level.GroupInstanceList[level.StartGroupIndex??0].ID
  const number=entrance?.StartAnchorID??level.StartAnchorID
  const a=group(id,g).AnchorList.find(a=>a.ID===number)
  if(!a)throw Error('Missing anchor '+id+'/'+g+'/'+number)
  return {group:g,anchor:number,point:xyz(a),yaw:-(a.RotY??0)}
}
const defaults=Object.fromEntries([...levels.keys()].map(id=>[id,anchor(id)]))
const original=graph.edges.filter(e=>!e.connector)
for(const e of original)group(e.from,e.group)
// The cross-plane exits and the independent second museum/lobby doors
// are not all listed in MazeFloorConnectivity.
for(const [id,g] of [['square',167],['undercity',133],['m202',114],['m305',4]])group(id,g)
function npcEntrance(npc){
  const path=npc.Dialog?.LevelGraph
  if(!path)return
  const find=(data,key)=>{
    if(!data||typeof data!=='object')return
    if(data[key]!==undefined)return data[key]
    for(const v of Object.values(data)){
      const hit=find(v,key)
      if(hit!==undefined)return hit
    }
  }
  const dialogue=read(path),performance=find(dialogue,'PerformanceID')
  const action=performance?read('Config/Level/Mission/'+Math.floor(performance/100)+'/Act/Act'+performance+'.json'):dialogue
  return find(action,'EntranceID')?.FixedValue?.Value
}
function trigger(a){
  const point=xyz(a),t=a.Trigger||{},offset=t.Offset||{}
  const angle=(a.RotY??0)*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle)
  const {X=0,Y=0,Z=0}=offset
  point[0]-=X*c+Z*s
  point[1]+=Y
  point[2]+=Z*c-X*s
  const box=t.Shape==='Box'?[t.DimX,t.DimY,t.DimZ]:undefined
  return {point,yaw:-(a.RotY??0),radius:t.Radius??1.7,box}
}
const links=[]
for(const {id,g,data} of groups.values()){
  const npcs=data.NPCList.filter(a=>original.some(e=>e.from===id&&e.group===g&&e.entity===a.ID)||
    data.GroupName==='Exit'&&a.Dialog)
  for(const a of [...data.PropList,...npcs]){
    const entrance=a.NPCID?npcEntrance(a):a.ValueSource?.Values?.find(v=>v.Key==='EnterMapEntranceID')?.Value
    const dest=maps.get(entrance),to=sceneIds.get(dest?.FloorID)
    if(!to||to===id||!a.Trigger&&!a.NPCID)continue
    // Keep the normal topology door. G108 also has an overlapping quest volume.
    if(id==='square'&&to==='qlipoth'&&a.Trigger.DimZ>10)continue
    links.push({from:id,to,group:g,entity:a.ID,entrance,trigger:trigger(a),arrival:anchor(to,dest),
      source:a.NPCID?'dialogue':'prop'})
  }
}
// Station approach points are the two stair heads and the station platform.
// They guide walking only. The destination still comes from the actual door.
const train=links.find(e=>e.from==='square'&&e.to==='undercity')
if(train)train.approach=[6,7,11].map(StartAnchorID=>anchor('square',{StartGroupID:3,StartAnchorID}))
const indirect=original.filter(e=>!links.some(l=>l.from===e.from&&l.to===e.to&&l.group===e.group&&l.entity===e.entity))
for(const e of indirect)if(!links.some(l=>l.from===e.from&&l.group===e.group&&l.entity===e.entity))
  throw Error('Unresolved waypoint '+JSON.stringify(e))
const routes={version:1,additional,defaults,links,indirect}
mkdirSync('data/chapter01',{recursive:true})
writeFileSync('data/chapter01/routes.json',JSON.stringify(routes))
console.log('floors',levels.size,'doors',links.length,'indirect',indirect.map(e=>e.from+'->'+e.to))
for(const l of links)console.log(l.from,l.to,l.group,l.entity,l.entrance)
