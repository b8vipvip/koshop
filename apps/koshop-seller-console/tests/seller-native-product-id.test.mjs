import assert from 'node:assert/strict'
import test from 'node:test'
import http from 'node:http'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {sellerCatalogId} from '../server/seller-product-card.mjs'

async function listen(server){server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port}

test('native product card ID is a canonical positive uint64',()=>{
  for(const invalid of ['0','00','01','-1','+1','1.0','1e3','1\n',' 1','..','abc','18446744073709551616',0,-1,1.1,Number.MAX_SAFE_INTEGER+1,null,true,[]]) assert.equal(sellerCatalogId(invalid),'',String(invalid))
  assert.equal(sellerCatalogId(7),'7')
  assert.equal(sellerCatalogId('18446744073709551615'),'18446744073709551615')
})

test('native Go product IDs are exact in seller picker and card lookup',{timeout:15000},async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-native-product-id-'))
 const sessionId=randomUUID(),sessionFile=path.join(dir,'sessions.json')
 await writeFile(sessionFile,JSON.stringify({[sessionId]:{username:'fixture',lhcOperatorId:1,dujiaoToken:'synthetic',expiresAt:Math.floor(Date.now()/1000)+604800}}))
 const id='18446744073709551615',adjacent='18446744073709551614'
 const queries=[],sent=[]
 const product=(id,title,active=true)=>'{"id":'+id+',"title":"'+title+'","is_active":'+active+',"price_amount":"5.00","slug":"fixture"}'
 const rows=[product(id,'MAX'),product(adjacent,'ADJACENT'),product('18446744073709551616','OVERFLOW'),product('9007199254740991.1','FRACTION'),product('7','SAFE'),product('8','INACTIVE',false)]
 const upstream=http.createServer(async(req,res)=>{
  if(req.url==='/api/v1/admin/session-authority'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({status_code:0,data:{admin_id:'1',username:'fixture'}}))}

   const u=new URL(req.url,'http://fixture.invalid')
   res.setHeader('content-type','application/json')
   if(u.pathname.includes('/(action)/cards/(id)/7')&&req.method==='POST'){
     let data='';for await(const chunk of req)data+=chunk
     sent.push(JSON.parse(data));res.end('{"ok":true}');return
   }
   queries.push(u.pathname)
   if(u.pathname==='/api/v1/admin/products'){
      res.end('{"status_code":0,"data":['+rows.join(',')+'],"pagination":{"page":1,"page_size":30,"total":'+rows.length+'}}');return
   }
   if(u.pathname==='/api/v1/admin/products/'+id||u.pathname==='/api/v1/admin/products/'+adjacent){
      res.end('{"status_code":0,"data":'+rows[0]+'}');return
   }
   res.writeHead(404);res.end('{}')
 })
 const upstreamPort=await listen(upstream)
 let port
 const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
   env:{HOST:'127.0.0.1',PORT:'0',DUJIAO_API_BASE:'http://127.0.0.1:'+upstreamPort,LHC_API_BASE:'http://127.0.0.1:'+upstreamPort,KOSHOP_SELLER_OPERATOR_MAP:'{"fixture":1}',SELLER_SESSION_FILE:sessionFile,QUICK_REPLIES_FILE:path.join(dir,'replies.json'),NO_PROXY:'127.0.0.1'},stdio:['ignore','pipe','pipe']})
 const closed=once(child,'close')
 let stderr='',timer
 child.stderr.setEncoding('utf8').on('data',s=>stderr+=s)
 let prefix;const cookie='koshop_seller_session='+sessionId
 const get=async p=>{const r=await fetch(prefix+p,{headers:{cookie}});return {status:r.status,data:await r.json()}}
 const send=async productId=>fetch(prefix+'/messages/conversations/7/cards',{
    method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({koshopType:'product_card',productId})
 })
 try{
   await Promise.race([
     new Promise(resolve=>{let stdout='';child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s;const bound=stdout.match(/Koshop seller BFF listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/);if(bound&&Number(bound[1])>0&&Number(bound[1])<=65535){port=Number(bound[1]);prefix='http://127.0.0.1:'+port+'/api/koshop-seller';resolve()}})}),
     once(child,'exit').then(()=>{throw Error('Fixture exited: '+stderr)}),
     new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Fixture startup timeout')),5000)})
   ])
   clearTimeout(timer)
   const result=await get('/messages/conversations/7/products?page=1')
   assert.equal(result.status,200,JSON.stringify(result.data))
   assert.deepEqual(result.data.items.map(v=>v.id),[id,adjacent,'7'])
   assert.equal(result.data.nextPage,null)
   const detail=await get('/products/'+id)
   assert.equal(detail.status,200)
   assert.equal(String(detail.data.data.id),id)
   const calls=queries.length
   for(const invalid of ['..','01','1e3','18446744073709551616',-1,1.5])assert.equal((await send(invalid)).status,422)
   assert.equal(queries.length,calls)
   assert.equal(sent.length,0)
   assert.equal((await send(id)).status,200)
   assert.equal(sent[0].productId,id)
   assert.equal((await send(adjacent)).status,404)
   assert.equal(sent.length,1)
 }finally{
   clearTimeout(timer);child.kill();await closed;upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));await rm(dir,{recursive:true,force:true})
 }
})
