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
pages.add('srd.js')
pages.add('srd-loader.js')
pages.add('srd-scene.js')
pages.add('test-srd.html')
let catalog,world
export let animCache=new Map()
const server=createServer(async(req,res)=>{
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
  const sceneConfiguration=async()=>{
    try{return JSON.parse((await readFile(process.env.SCENE_CONFIG||'scene.local.json','utf8')).replace(/^﻿/,''))}
    catch(e){if(e.code==='ENOENT')return null;throw e}
  }
  try{
    if(path==='api/scene'){
      type('.json')
      const config=await sceneConfiguration()
      if(config?.source==='service'){
        const sceneId=new URL(req.url,'http://x').searchParams.get('scene')||config.sceneId||'museum'
        const upstream=await fetch('http://127.0.0.1:5290/srd/scene/'+sceneId,{signal:AbortSignal.timeout(300000)}).catch(()=>null)
        if(!upstream)return res.writeHead(502).end('数据服务未启动')
        const manifest=await upstream.json()
        if(manifest && sceneId){
          const lay=await fetch('http://127.0.0.1:5290/srd/layout/'+sceneId,{signal:AbortSignal.timeout(300000)}).catch(()=>null)
          if(lay&&lay.ok){
            manifest.layout=await lay.json()
            // layout materials merge into the scene material dict so stem matching finds them
            if(manifest.layout.materials)manifest.materials={...manifest.layout.materials,...(manifest.materials||{})}
          }
        }
        if(manifest && config.environmentRoot){
          const {environmentProfiles}=await import('./env-profile.mjs')
          manifest.lighting=await environmentProfiles(config.environmentRoot).catch(()=>null)
          manifest.icon=config.icon
          manifest.yaw=config.yaw??0
        }
        return res.end(JSON.stringify(manifest))
      }
      catalog=config?await indexDirectory(config):null
      return res.end(JSON.stringify(catalog?.manifest??null))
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
    if(path.startsWith('anim/')){
      // exported .anim YAML clips (animation is static art data, reused in service mode)
      const {resolve:nresolve}=await import('node:path')
      const base=nresolve('data')
      const file=nresolve(base,decodeURIComponent(path.slice(5)))
      if(!file.startsWith(base)||!file.endsWith('.anim'))return res.writeHead(403).end()
      try{
        type('.json')
        animCache??=new Map()
        let out=animCache.get(file)
        if(!out){out=JSON.stringify(await animationData(file));animCache.set(file,out)}
        return res.end(out)
      }catch(e){return res.writeHead(404).end()}
    }
    if(path.startsWith('art/')){
      // exhibit paintings + projector photos served from the museum export (static art assets)
      const {resolve:nresolve}=await import('node:path')
      const base=nresolve('data/scene')
      const file=nresolve(base,path.slice(4))
      if(!file.startsWith(base))return res.writeHead(403).end()
      try{
        type('.png')
        return await pipeline(createReadStream(file),res)
      }catch(e){return res.writeHead(404).end()}
    }
    if(path==='api/character'){
      type('.json')
      const config=await configuration()
      if(config?.source==='service'){
        const upstream=await fetch('http://127.0.0.1:5290/srd/character/'+(config.characterId||'mar_7th_00'),{signal:AbortSignal.timeout(180000)}).catch(()=>null)
        if(!upstream)return res.writeHead(502).end('数据服务未启动 (127.0.0.1:5290)')
        const manifest=await upstream.json()
        // animation clips reuse the exported YAML pipeline (static art assets):
        // animRoot points into data/ so /anim/<root>/<clip>.anim resolves
        if(manifest&&!manifest.animRoot)manifest.animRoot=config.animRoot||'avatar_00/animation'
        if(manifest&&config.displayName)manifest.displayName=config.displayName
        return res.end(JSON.stringify(manifest))
      }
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
    if(path.startsWith('srd/')){
      const upstream=await fetch('http://127.0.0.1:5290/'+path,{signal:AbortSignal.timeout(180000)}).catch(()=>null)
      if(!upstream){res.writeHead(502,{'Content-Type':'text/plain; charset=utf-8'});return res.end('数据服务未启动 (127.0.0.1:5290)')}
      const {Readable}=await import('node:stream')
      res.writeHead(upstream.status,{'Content-Type':upstream.headers.get('content-type')||'application/octet-stream'})
      return await pipeline(Readable.fromWeb(upstream.body),res)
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
