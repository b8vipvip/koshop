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

async function listen(server){server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port}

test('native Go uint order and owner IDs remain exact through actual seller BFF',{timeout:15000},async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-native-order-id-'))
 const sessionId=randomUUID(),sessionFile=path.join(dir,'sessions.json')
 await writeFile(sessionFile,JSON.stringify({[sessionId]:{username:'fixture',lhcOperatorId:1,dujiaoToken:'synthetic',expiresAt:Math.floor(Date.now()/1000)+604800}}))
 const own='9007199254740993',foreign='9007199254740992',order='18446744073709551615'
 const queries=[],sent=[]
 const card=(id,uid,no)=>'{"id":'+id+',"user_id":'+uid+',"order_no":"'+no+'","items":[{"title":"fixture"}],"status":"paid","total_amount":"5.00"}'
 const rows=[card(order,own,'OWN'),card('18446744073709551614',foreign,'FOREIGN'),card('9007199254740994',own+'.1','FRACTION'),card('18446744073709551616',own,'OVERFLOW'),card('7',own,'SAFE')]
 const upstream=http.createServer(async(req,res)=>{
  if(req.url==='/api/v1/admin/session-authority'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({status_code:0,data:{admin_id:'1',username:'fixture'}}))}

   const u=new URL(req.url,'http://fixture.invalid')
   res.setHeader('content-type','application/json')
   if(u.pathname.includes('/(action)/conversation/(id)/7')){
      res.end(JSON.stringify({ok:true,conversation:{id:7,context:{koshop_user_id:own,koshop_identity_verified:1}}}));return
   }
   if(u.pathname.includes('/(action)/cards/(id)/7')&&req.method==='POST'){
      let data='';for await(const chunk of req)data+=chunk
      sent.push(JSON.parse(data));res.end('{"ok":true}');return
   }
   if(u.pathname==='/api/v1/admin/orders'){
      queries.push(u.searchParams.get('user_id'))
      res.end('{"status_code":0,"data":['+rows.join(',')+'],"pagination":{"page":1,"page_size":30,"total":'+rows.length+'}}');return
   }
   if(u.pathname==='/api/v1/admin/orders/'+order){
      res.end('{"status_code":0,"data":'+rows[0]+'}');return
   }
   if(u.pathname==='/api/v1/admin/orders/18446744073709551614'){
      res.end('{"status_code":0,"data":'+rows[0]+'}');return
   }
   if(u.pathname==='/api/v1/admin/orders/8'){
      res.end('{"status_code":0,"data":'+card('8',foreign,'FOREIGN')+'}');return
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
 try{
   await Promise.race([
     new Promise(resolve=>{let stdout='';child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s;const bound=stdout.match(/Koshop seller BFF listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/);if(bound&&Number(bound[1])>0&&Number(bound[1])<=65535){port=Number(bound[1]);prefix='http://127.0.0.1:'+port+'/api/koshop-seller';resolve()}})}),
     once(child,'exit').then(()=>{throw Error('Fixture exited: '+stderr)}),
     new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Fixture startup timeout')),5000)})
   ])
   clearTimeout(timer)
   const result=await get('/messages/conversations/7/orders?page=1')
   assert.equal(result.status,200,JSON.stringify(result.data))
   assert.deepEqual(queries,[own])
   assert.deepEqual(result.data.items.map(v=>v.id),[order,'7'])
   assert.equal(result.data.nextPage,null)
   const detail=await get('/orders/'+order)
   assert.equal(detail.status,200)
   assert.equal(detail.data.data.id,order)
   // Adjacent uint64 order IDs must not become interchangeable.
   const mismatch=await get('/orders/18446744073709551614')
   assert.equal(mismatch.status,502)
   const send=async orderId=>fetch(prefix+'/messages/conversations/7/cards',{
      method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({koshopType:'order_card',orderId})
   })
   assert.equal((await send(order)).status,200)
   assert.equal(sent.length,1)
   assert.equal(sent[0].orderId,order)
   assert.deepEqual(sent[0].koshopOrderAuthorization,{kind:'registered',userId:own})
   assert.equal((await send('8')).status,403)
   assert.equal((await send('18446744073709551614')).status,502)
   assert.equal(sent.length,1)
 }finally{
   clearTimeout(timer);child.kill();await closed;upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));await rm(dir,{recursive:true,force:true})
 }
})
