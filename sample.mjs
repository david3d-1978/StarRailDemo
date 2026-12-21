// A small articulated station robot. All geometry and texture pixels are generated locally.
import {BoxGeometry} from 'three'
import {mkdir,writeFile} from 'node:fs/promises'
import {deflateSync,crc32} from 'node:zlib'
const out='samples/robot/'
async function save(path,data){
  await mkdir(out+path.slice(0,path.lastIndexOf('/')+1),{recursive:true})
  await writeFile(out+path,data)
}
const uint=n=>{const buf=Buffer.alloc(4);buf.writeUInt32BE(n);return buf}
function chunk(type,bytes){
  const data=Buffer.concat([Buffer.from(type),bytes])
  return Buffer.concat([uint(bytes.length),data,uint(crc32(data))])
}
const pixels=[]
for(let y=0;y<64;y++){
  pixels.push(0)
  for(let x=0;x<64;x++){
    const eye=(Math.abs(x-19)<4||Math.abs(x-45)<4)&&y>=21&&y<=38
    pixels.push(...(eye?[128,255,232]:[11,30,54]))
  }
}
await save('textures/eyes.png',Buffer.concat([
  Buffer.from('89504e470d0a1a0a','hex'),
  chunk('IHDR',Buffer.concat([uint(64),uint(64),Buffer.from([8,2,0,0,0])])),
  chunk('IDAT',deflateSync(Buffer.from(pixels))),chunk('IEND',Buffer.alloc(0))
]))
let objects='',connections='',next=10
function link(id,parent){connections+='\tC: "OO",'+id+','+parent+'\n'}
function model(name,type,parent,pos){
  const id=next++
  objects+=`	Model: ${id}, "Model::${name}", "${type}" {
		Version: 232
		Properties70:  {
			P: "Lcl Translation", "Lcl Translation", "", "A",${pos}
		}
	}
`
  link(id,parent)
  return id
}
const mats={}
for(const [name,data] of Object.entries({
  Display:{map:'textures/eyes.png'}, Shell:{color:'#ff982c'}, Joint:{color:'#24446b'}, Trim:{color:'#e8fcff'}
})){
  mats[name]=next++
  objects+=`	Material: ${mats[name]}, "Material::${name}", "" {
		Version: 102
		ShadingModel: "lambert"
	}
`
  await save('materials/'+name+'.json',JSON.stringify({name,...data}))
}
function part(name,parent,pos,dimensions,mat){
  const id=model(name,'Mesh',parent,pos),gid=next++
  const box=new BoxGeometry(...dimensions).toNonIndexed()
  const attr=name=>Array.from(box.attributes[name].array,x=>+x.toFixed(4))
  const indices=Array.from({length:36},(_,i)=>i%3===2?-i-1:i)
  objects+=`	Geometry: ${gid}, "Geometry::${name}", "Mesh" {
		Vertices: *108 {
			a: ${attr('position')}
		}
		PolygonVertexIndex: *36 {
			a: ${indices}
		}
		LayerElementNormal: 0 {
			MappingInformationType: "ByPolygonVertex"
			ReferenceInformationType: "Direct"
			Normals: *108 {
				a: ${attr('normal')}
			}
		}
		LayerElementUV: 0 {
			MappingInformationType: "ByPolygonVertex"
			ReferenceInformationType: "Direct"
			UV: *72 {
				a: ${attr('uv')}
			}
		}
	}
`
  link(gid,id);link(mats[mat],id)
}
const root=model('Chassis','LimbNode',0,[0,0,0])
part('Body',root,[0,.81,0],[.72,.58,.5],'Shell')
part('Badge',root,[0,.84,.26],[.4,.1,.04],'Trim')
part('Neck',root,[0,1.14,0],[.4,.12,.4],'Joint')
const head=model('Head','LimbNode',root,[0,1.45,0])
part('Helmet',head,[0,0,0],[.96,.54,.6],'Trim')
part('Screen',head,[0,0,.31],[.83,.43,.05],'Display')
part('Antenna',head,[.24,.37,0],[.05,.2,.05],'Joint')
part('Light',head,[.24,.48,0],[.13,.13,.13],'Shell')
for(const s of [-1,1]){
  const name=s===1?'L':'R'
  const arm=model('Arm'+name,'LimbNode',root,[s*.49,1,0])
  const leg=model('Leg'+name,'LimbNode',root,[s*.19,.52,0])
  part('Wrist'+name,arm,[0,-.23,0],[.19,.5,.24],'Joint')
  part('Hand'+name,arm,[0,-.46,0],[.24,.18,.28],'Shell')
  part('Shin'+name,leg,[0,-.2,0],[.26,.41,.28],'Joint')
  part('Boot'+name,leg,[0,-.42,.07],[.31,.2,.46],'Trim')
}
await save('Robot.fbx',`; FBX 7.4.0 project file
FBXHeaderExtension:  {
	FBXVersion: 7400
}
Objects:  {
${objects}}
Connections:  {
${connections}}
`)
async function anim(name,curves){
  let text=`%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!74 &7400000
AnimationClip:
  m_Name: ${name}
  m_EulerCurves:
`
  for(const [bone,angles] of Object.entries(curves)){
    text+='  - curve:\n      m_Curve:\n'
    for(const [i,[x,y,z]] of angles.entries()){
      text+=`      - time: ${i*.5}
        value: {x: ${x}, y: ${y}, z: ${z}}
`
    }
    text+='    path: Chassis/'+bone+'\n'
  }
  await save('animation/'+name+'.anim',text)
}
await anim('Idle',{Head:[[0,-18,0],[0,0,0],[0,18,0],[0,0,0],[0,-18,0]]})
const a=[[25,0,0],[-25,0,0],[25,0,0]],b=a.map(([x])=>[-x,0,0])
await anim('Walk',{ArmL:a,ArmR:b,LegL:b,LegR:a})
await anim('Wave',{ArmL:[[0,0,-125],[0,0,-160],[0,0,-125]]})
