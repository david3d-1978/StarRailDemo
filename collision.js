import * as T from 'three'
import {MeshBVH} from 'three-mesh-bvh'

// Bake only positions in world space. Preserve the visual geometry's index and
// draw groups, including transforms on nested and instanced static meshes.
export function bakeCollision(root){
  root.updateWorldMatrix(true,true)
  const batches=[]
  let count=0
  root.traverseVisible(mesh=>{
    if(!mesh.isMesh||!mesh.geometry.attributes.position)return
    const {index,attributes:{position}}=mesh.geometry
    const n=index?.count??position.count
    const instances=mesh.isInstancedMesh?mesh.count:1
    for(let i=0;i<instances;i++){
      const matrix=new T.Matrix4()
      if(mesh.isInstancedMesh)mesh.getMatrixAt(i,matrix)
      matrix.premultiply(mesh.matrixWorld)
      batches.push({matrix,index,position,n})
      count+=n
    }
  })
  if(!count||count%3)throw Error('场景缺少有效碰撞三角形')
  const positions=new Float32Array(count*3)
  const vertex=new T.Vector3()
  let cursor=0
  for(const {matrix,index,position,n} of batches){
    for(let i=0;i<n;i++){
      vertex.fromBufferAttribute(position,index?index.getX(i):i).applyMatrix4(matrix)
      vertex.toArray(positions,cursor)
      cursor+=3
    }
  }
  const geometry=new T.BufferGeometry()
  geometry.setAttribute('position',new T.BufferAttribute(positions,3))
  geometry.computeBoundingBox()
  return new MeshBVH(geometry)
}

const slope=Math.cos(46*Math.PI/180)
const step=.22,drop=.38

export class CollisionWorld{
  constructor(stepHeight=step){
    this.stepHeight=stepHeight
    this.trees=new Set()
    this.walls=new Set()
    this.camera=new Set()
    this.radius=.285
    this.height=1.6
    this.ray=new T.Ray(new T.Vector3(),new T.Vector3(0,-1,0))
    this.segment=new T.Line3()
    this.box=new T.Box3()
    this.point=new T.Vector3()
    this.onAxis=new T.Vector3()
    this.normal=new T.Vector3()
  }
  cast(ray,far){
    for(const tree of [...this.trees,...this.camera]){
      if(tree.geometry.boundingBox&&!ray.intersectsBox(tree.geometry.boundingBox))continue
      const hit=tree.raycastFirst(ray,T.DoubleSide,0,far)
      if(hit)far=hit.distance
    }
    return far
  }
  ground(point,above=this.stepHeight,below=drop){
    const support=this.support?.(point)
    if(support!=null)return support>=point.y-below&&support<=point.y+above?support:-Infinity
    this.ray.origin.copy(point).y+=above
    let height=-Infinity
    for(const tree of this.trees){
      const aabb=tree.geometry.boundingBox
      if(aabb&&(point.x<aabb.min.x||point.x>aabb.max.x||point.z<aabb.min.z||point.z>aabb.max.z))continue
      const hit=tree.raycastFirst(this.ray,T.DoubleSide,0,above+below)
      if(hit&&Math.abs(hit.face.normal.y)>=slope)height=Math.max(height,hit.point.y)
      // A narrow bevel can be the first hit above an otherwise continuous
      // deck. Inspect lower hits only for that tree, within the same step limit.
      else if(hit)for(const h of tree.raycast(this.ray,T.DoubleSide,0,above+below))
        if(Math.abs(h.face.normal.y)>=slope)height=Math.max(height,h.point.y)
    }
    return height
  }
  // Resolve horizontal penetration separately from ground snapping so floor
  // triangle edges don't snag the capsule. Skip low risers under the tread.
  resolve(candidate){
    const {radius,segment,box,point,onAxis,normal}=this
    for(let pass=0;pass<4;pass++){
      let changed=false,blocked=false
      segment.start.copy(candidate).y+=this.stepHeight+radius
      segment.end.copy(candidate).y+=this.height-radius
      box.makeEmpty().expandByPoint(segment.start).expandByPoint(segment.end).expandByScalar(radius)
      for(const tree of [...this.trees,...this.walls]){
        if(tree.geometry.boundingBox&&!box.intersectsBox(tree.geometry.boundingBox))continue
        tree.shapecast({
        intersectsBounds:b=>b.intersectsBox(box),
        intersectsTriangle:triangle=>{
          const dist=triangle.closestPointToSegment(segment,point,onAxis)
          if(dist>=radius-1e-6)return false
          triangle.getNormal(normal)
          if(Math.abs(normal.y)>=slope&&point.y<=candidate.y+this.stepHeight+.0001)return false
          if(dist<1e-6){blocked=true;return true}
          normal.subVectors(onAxis,point)
          const horizontal=Math.hypot(normal.x,normal.z)
          if(horizontal<1e-6){blocked=true;return true}
          const push=(Math.sqrt(Math.max(0,radius**2-normal.y**2))-horizontal+.00001)/horizontal
          normal.y=0
          candidate.addScaledVector(normal,push)
          segment.start.addScaledVector(normal,push)
          segment.end.addScaledVector(normal,push)
          changed=true
          return false
        }
        })
      }
      if(blocked)return false
      if(!changed)return true
    }
    return false
  }
  place(point){
    const y=this.ground(point,this.stepHeight,4)
    if(!Number.isFinite(y))throw Error('出生点下方没有可行走地面，请检查坐标和模型比例')
    point.y=y
    const start=point.clone()
    if(!this.resolve(point)||start.distanceTo(point)>.3)throw Error('出生点与场景障碍重叠')
    return point
  }
  move(pos,delta){
    const steps=Math.max(1,Math.ceil(Math.hypot(delta.x,delta.z)/(this.radius*.32)))
    const part=delta.clone().multiplyScalar(1/steps)
    const candidate=new T.Vector3()
    for(let i=0;i<steps;i++){
      candidate.copy(pos).add(part)
      if(!this.resolve(candidate))break
      let ground=this.ground(candidate)
      // Narrow seams in slanted stair faces can miss a vertical ray. Require
      // support on BOTH sides of the foot, still within one legal step.
      if(!Number.isFinite(ground)&&this.stepHeight>step){
        const toe=part.clone().normalize().multiplyScalar(.115)
        const front=this.ground(candidate.clone().add(toe))
        const back=this.ground(candidate.clone().sub(toe))
        if(Math.abs(front-back)<=this.stepHeight+.01)ground=front
      }
      if(!Number.isFinite(ground))break
      candidate.y=ground
      // Reject a step into low headroom.
      if(!this.resolve(candidate))break
      pos.copy(candidate)
    }
  }
}
