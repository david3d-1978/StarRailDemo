import {readFile} from 'node:fs/promises'

// Only the building and room names are presentation data. Connectivity and
// shared waypoint groups come from the user's local chapter topology.
const names={
  square:'行政区广场',qlipoth:'克里珀堡',florist:'长夏花店',machinehouse:'机械屋',
  hotel_corridor:'宾馆走廊',hotel_lobby:'宾馆大堂',hotel_room:'宾馆客房',
  museum:'历史文化博物馆',city_battlefield:'城市战场',undercity:'磐岩镇',
  cheap_room:'廉价客房',clinic:'娜塔莎的诊所',boxing_club:'搏击俱乐部',
  m201:'大矿区',m202:'铆钉镇',m305:'搏击竞技场'
}
const extras=[
  ['square','undercity','上下层接驳'],
  ['square','city_battlefield','战场入口'],
  ['undercity','m201','矿区接驳'],
  ['boxing_club','m305','竞技场入口']
]

export function chapterGraph(source){
  const floors=new Map()
  const nodes=[]
  for(const [key,value] of Object.entries(source.floor_scene_mapping)){
    const floor=Number(key)
    // The local indoor BoxingClub stage corresponds to floor 10102004.
    // Keep the separately playable M305 arena on its own route.
    const id=floor===10102004&&value.scene==='m305'?'boxing_club':value.scene
    if(!Object.hasOwn(names,id)||floors.has(floor)||nodes.some(n=>n.id===id))throw Error('楼层映射冲突 '+key)
    const plane=Object.keys(source.planes).find(p=>source.planes[p].floors.includes(floor))
    if(!plane)throw Error('楼层缺少区域 '+key)
    floors.set(floor,id)
    nodes.push({id,name:names[id],floor,plane:Number(plane)})
  }
  const edges=source.edges_belobog.map(e=>{
    const from=floors.get(e.from),to=floors.get(e.to)
    if(!from||!to)throw Error('找不到出口对应的楼层')
    return {from,to,group:e.waypoint.group,entity:e.waypoint.entity}
  })
  for(const id of ['m201','m305'])if(!nodes.some(n=>n.id===id))
    nodes.push({id,name:names[id],plane:10102,extra:true})
  for(const [a,b,label] of extras){
    if(![a,b].every(id=>nodes.some(n=>n.id===id)))continue
    for(const [from,to] of [[a,b],[b,a]]){
      if(!edges.some(e=>e.from===from&&e.to===to))edges.push({from,to,connector:label})
    }
  }
  return {nodes,edges}
}

export function withWaypoints(graph,index){
  if(index.version!==1)throw Error('请重新生成第一章入口索引')
  const nodes=graph.nodes.filter(n=>!n.extra)
  for(const [id,floor] of Object.entries(index.additional)){
    nodes.push({id,floor,name:id==='m305'?'旧武器试验场':names[id],plane:Math.floor(floor/1000)})
  }
  const edges=[]
  for(const link of index.links){
    const edge=edges.find(e=>e.from===link.from&&e.to===link.to)
    if(edge)edge.doors.push(link)
    else edges.push({from:link.from,to:link.to,doors:[link]})
  }
  // The battle-only floor has no exploration entrance. Keep a map preview.
  for(const e of graph.edges.filter(e=>e.connector&&[e.from,e.to].includes('city_battlefield')))
    edges.push({...e,preview:true})
  return {nodes,edges,defaults:index.defaults,indirect:index.indirect}
}

export async function chapterFor(scene){
  const current=({hotel:'hotel_lobby','hotel-room':'hotel_room','hotel-corridor':'hotel_corridor'})[scene]||scene
  if(!Object.hasOwn(names,current))return null
  let text
  try{text=await readFile('data/layout/_meta/chapter01_topology.json','utf8')}
  catch(e){if(e.code==='ENOENT')return null;throw e}
  let graph=chapterGraph(JSON.parse(text.replace(/^\uFEFF/,'')))
  try{
    graph=withWaypoints(graph,JSON.parse(await readFile('data/chapter01/routes.json','utf8')))
  }catch(e){if(e.code!=='ENOENT')throw e}
  return graph.nodes.some(n=>n.id===current)?{current,...graph}:null
}
