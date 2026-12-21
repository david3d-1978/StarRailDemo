import * as T from 'three'
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js'
import {writeFileSync} from 'node:fs'
globalThis.FileReader=class {
 async readAsArrayBuffer(blob){this.result=await blob.arrayBuffer();this.onloadend()}
}
const scene=new T.Scene(), root=new T.Bone()
root.name='Armature'
scene.add(root)
const tracks=[]
function part(parent,color,x,y,z,w,h,d,box=false){
 const mesh=new T.Mesh(box?new T.BoxGeometry(w,h,d):new T.SphereGeometry(1,24,16).scale(w/2,h/2,d/2),new T.MeshStandardMaterial({color}))
 mesh.position.set(x,y,z)
 parent.add(mesh)
 return mesh
}
const blue=0x19335a, gold=0xffae39, skin=0xffdbbd, hair=0x453551
const coat=new T.CylinderGeometry(.195,.265,.56,24).translate(0,.92,0)
const count=coat.attributes.position.count
coat.setAttribute('skinIndex',new T.Uint16BufferAttribute(new Uint16Array(count*4),4))
coat.setAttribute('skinWeight',new T.Float32BufferAttribute(Array.from({length:count*4},(_,i)=>+(i%4===0)),4))
const body=new T.SkinnedMesh(coat,new T.MeshStandardMaterial({color:blue}))
scene.add(body)
body.bind(new T.Skeleton([root]))
part(root,skin,0,1.51,.04,.66,.65,.62)
part(root,hair,0,1.58,-.09,.77,.78,.65)
part(root,0x39c6bb,0,1.23,0,.57,.16,.56)
part(root,gold,0,1.87,0,.8,.29,.75)
part(root,gold,0,1.81,.23,.78,.075,.52)
part(root,0x39c6bb,0,1.99,0,.16,.16,.16)
part(root,gold,0,.97,.23,.035,.48,.026,true)
part(root,0xa46142,0,.98,-.27,.39,.44,.18,true)
part(root,gold,0,1.06,-.37,.35,.07,.03,true)
for(const s of [-1,1]){
 part(root,hair,s*.31,1.51,.1,.15,.49,.27)
 part(root,blue,s*.13,1.49,.332,.06,.108,.035)
 part(root,0xffffff,s*.13,1.515,.348,.024,.025,.01)
 part(root,0xff958c,s*.192,1.42,.286,.076,.035,.04)
 for(const arm of [true,false]){
  const joint=new T.Bone()
  joint.name=(arm?'Arm':'Leg')+(s>0?'L':'R')
  root.add(joint)
  joint.position.set(s*(arm?.276:.123),arm?1.14:.68,0)
  part(joint,arm?gold:blue,0,-.209,0,.176,.55,.19)
  part(joint,arm?skin:hair,0,arm?-.478:-.547,arm?0:.044,.18,arm?.195:.265,arm?.18:.32)
  const a=s*(arm?.48:-.56)
  tracks.push(new T.QuaternionKeyframeTrack(joint.name+'.quaternion',[0,.4,.8],[a,-a,a].flatMap(v=>new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),v).toArray())))
 }
}
body.bind(new T.Skeleton([root,...root.children.filter(m=>m.isBone)]))
const animations=[new T.AnimationClip('Idle',2,[new T.VectorKeyframeTrack('Armature.scale',[0,1,2],[1,1,1,1,1.018,1,1,1,1])]),new T.AnimationClip('Walk',.8,tracks)]
writeFileSync('porter.glb',Buffer.from(await new GLTFExporter().parseAsync(scene,{binary:true,animations})))
