import {createServer} from 'node:http'
import {createReadStream} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {pipeline} from 'node:stream/promises'
import {extname} from 'node:path'
import {configuration,indexDirectory,checkedPath,animationData} from './resources.mjs'
import {sceneIndex} from './scene-index.mjs'

const mime={'.js':'text/javascript','.html':'text/html; charset=utf-8','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'}
const pages=new Set(['index.html','main.js','loader.js','animation.js','pose.js','toon.js','movement.js','camera.js','character.json','porter.glb'])
pages.add('world.js')
pages.add('collision.js')
pages.add('gallery.js')
pages.add('atmosphere.js')
pages.add('post.js')
let catalog,world
export const server=createServer(async(req,res)=>{
  const host=req.headers.host
  if(!['127.0.0.1','localhost'].some(h=>host===h+':'+req.socket.localPort) ||
    (req.headers.origin && req.headers.origin!=='http://'+host) ||
    req.headers['sec-fetch-site']==='cross-site')return res.writeHead(403).end()
  if(req.method!=='GET')return res.writeHead(405).end()
  const path=req.url.split('?')[0].slice(1)||'index.html'
  res.setHeader('Cache-Control','no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Cross-Origin-Resource-Policy','same-origin')
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' data: blob:")
  const type=ext=>res.setHeader('Content-Type',mime[ext]||'application/octet-stream')
  try{
    if(path==='api/scene'){
      type('.json')
      world=await sceneIndex()
      return res.end(JSON.stringify(world?.manifest??null))
    }
    if(path.startsWith('map/')){
      const item=world?.files.get(path.slice(4))
      if(!item)return res.writeHead(404).end()
      const source=await checkedPath(item.base,item)
      type(item.ext)
      return await pipeline(createReadStream(source),res)
    }
    if(path==='bvh.js'){
      type('.js')
      return res.end(await readFile('node_modules/three-mesh-bvh/build/index.module.js'))
    }
    if(path==='api/character'){
      type('.json')
      const config=await configuration()
      catalog=config?await indexDirectory(config):null
      return res.end(JSON.stringify(catalog?.manifest??null))
    }
    if(path.startsWith('assets/')){
      const file=catalog?.files.get(path.slice(7))
      if(!file)return res.writeHead(404).end()
      const source=await checkedPath(catalog.base,file)
      if(file.ext==='.anim'){
        type('.json')
        return res.end(JSON.stringify(await animationData(source)))
      }
      type(file.ext)
      return await pipeline(createReadStream(source),res)
    }
    const lib=/^three\/(build|examples\/jsm)\/[\w/-]+(?:\.\w+)*\.js$/.test(path)
    if(!pages.has(path)&&!lib)return res.writeHead(404).end()
    type(extname(path))
    res.end(await readFile(lib?'node_modules/'+path:path))
  }catch(e){
    if(res.headersSent)return res.destroy()
    res.writeHead(e.code==='ENOENT'?404:400,{'Content-Type':'text/plain; charset=utf-8'})
    res.end(e.code?'本地资源不可读，请检查路径和访问权限 ('+e.code+')':e.message)
  }
}).listen(Number(process.env.PORT||5190),'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port))
