// The exported static architecture already shares a Y-up metre coordinate system.
// Each numbered OBJ group needs a slot: the dump has no MTL or Renderer bindings.
const prefix='Chap01_INT_Museum_01_'
const obj=name=>'model/'+prefix+name+'.obj'
const part=(name,slots)=>({model:obj(name+'_Lod0'),slots:slots.split(' ')})
const room=(key,center,radius,pieces,grounds,hasCamera=true)=>({
  key,center,radius,
  parts:pieces.map(([name,slots])=>part(key+name,slots)),
  walls:[obj(key+'_Lod0_AirWall_Collider')],
  floors:grounds.map(g=>obj(key+'_Lod0_Ground'+g+'_Collider')),
  camera:hasCamera?[obj(key+'_Lod0_Camera_Collider')]:[]
})

export function museumProfile(){
  const surfaces={}
  for(const [id,name,normal] of [
    ['wood','Floor_01',true],['trim','Lobby_02b',true],['stone','Marble_01',true],
    ['ceiling','Roof_01',true],['roof','Roof_02'],['cool','Wall_01'],['warm','Wall_02'],['panels','Wall_03',true]
  ]){
    const path='texture/'+prefix+name
    surfaces[id]={map:path+'_PackAlbedoMetal.png',normal:normal?path+'_PackNormalSmooth.png':null,
      params:'material/M_'+prefix+name+'.json'}
  }
  const paintings=['01_1','01_2','01_3','02_1','02_2','02_3','03_1','03_2','03_3','04_1']
  paintings.forEach((s,i)=>surfaces['art'+i]={map:'texture/effecttextures/Museum_projector_photo'+s+'.png'})
  surfaces.sign={map:'texture/Chap01_Prop_Museum_Advertise_01_PackAlbedoMetal.png',
    normal:'texture/Chap01_Prop_Museum_Advertise_01_PackNormalSmooth.png',
    params:'material/M_Chap01_Prop_Museum_Advertise_01.json'}
  const chunks=[
    room('Lobby_02',[0,17],41,[
      ['_Floor','bronze roof ceiling stone wood'],
      ['_Floor_02','wood'],['_Glass_01','glass'],
      ['a','panels cool warm roof trim cool'],
      ['b','trim trim warm cool roof gold'],
      ['c','roof glass gold panels panels'],
      ['d','trim roof cool roof ceiling'],
      ['_Railing','gold bronze trim trim']
    ],['_Marble','_Carpet']),
    room('Lobby_01',[2,-32],43,[
      ['_Floor','bronze wood ceiling roof stone stone'],['_Roof','ceiling'],
      ['a','trim trim cool gold warm panels'],['b','panels cool ceiling roof trim ceiling'],
      ['c','roof glass gold panels panels'],['_Railing','gold bronze']
    ],['_Marble','_Concrete','_Carpet']),
    room('BackRoom',[0,56],42,[
      ['_01a','panels cool warm ceiling roof cool'],['_01b','trim trim roof gold glass'],
      ['_Floor','stone ceiling roof bronze'],['_Glass','glass'],['_Railing','gold bronze']
    ],['_Marble','_Carpet']),
    room('ShowRoom',[-28,19],25,[['','trim warm cool wood'],['_Roof','roof ceiling']],['_Wood','_Carpet']),
    room('StorageRoom',[-16,-21],12,[['','trim warm cool roof wood'],['_Glass','glass']],['_Wood']),
    room('RepairRoom',[23,7],10,[['','warm trim cool roof stone wood']],['_Marble','_Wood']),
    room('Corridor',[-36,48],20,[['','wood panels trim bronze']],[''],false)
  ]
  for(const x of [-5.34,5.49]){
    chunks[1].parts.push({model:'model/Chap01_Prop_MuseumDoor_01_Lod0.obj',
      slots:['trim','roof','gold'],position:[x,.15,-52.9]})
  }
  for(const [position,angle] of [[[-2.7,.67,-.9],1.16],[[2,.67,15.8],1.23]]){
    chunks[0].parts.push({model:'model/Chap01_Prop_Museum_Advertise_01a_Lod0.obj',
      slots:['sign','sign'],position,angle})
  }
  return {chunks,surfaces}
}
