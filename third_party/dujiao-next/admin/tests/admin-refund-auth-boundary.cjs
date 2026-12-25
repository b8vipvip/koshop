const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),ts=require('typescript')
const root=path.join(__dirname,'../src')
const source=name=>fs.readFileSync(path.join(root,name),'utf8')
const transpile=s=>ts.transpileModule(s,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}}
const flush=()=>new Promise(r=>setImmediate(r))
;(async()=>{
  let token='old-token',redirects=0,requests=0,notifications=0
  const localStorage={getItem:k=>k==='admin_token'?token:null,removeItem:k=>{token=null},setItem:(k,v)=>{if(k==='admin_token')token=v}}
  const location={set href(v){redirects++}}
  const headers={get:()=> 'application/json',forEach:()=>{}}
  let next=deferred()
  const fetch=async()=>{requests++;return {ok:false,status:401,headers,json:()=>next.promise}}
  let clientSrc=source('api/client.ts').replaceAll('import.meta.env.VITE_API_BASE_URL','""').replaceAll('import.meta.env.VITE_ADMIN_PATH','""')
  const m={exports:{}}
  const requireStub=name=>name==='@/i18n'?{default:{global:{t:k=>k,locale:{value:'en'}}}}:name==='@/utils/notify'?{notifyError:()=>notifications++}:{}
  new Function('exports','module','require','localStorage','window','fetch',transpile(clientSrc))(m.exports,m,requireStub,localStorage,{location},fetch)
  const api=m.exports.api
  await assert.rejects(()=>api.post('/admin/orders/1/refund-to-wallet',{}, {expectedAdminToken:'other-token'}))
  assert.equal(requests,0)
  const request=api.get('/admin/orders/1',{params:{refund_request_id:'fixture'},expectedAdminToken:'old-token'}).catch(e=>e)
  await flush();assert.equal(requests,1)
  token='replacement-token'
  next.resolve({status_code:401,msg:'old session'})
  await request
  assert.equal(token,'replacement-token');assert.equal(redirects,0)
  token='valid-token';next=deferred();const current=api.get('/admin/orders/1',{expectedAdminToken:'valid-token'}).catch(e=>e)
  await flush();next.resolve({status_code:401,msg:'expired current session'});await current
  assert.equal(token,null);assert.equal(redirects,1)
  // Source auth-store action: the new token must not inherit a previous
  // administrator ID during delayed /authz/me.
  token='old-token'
  const wait=deferred()
  const adminAPI={login:async()=>({data:{data:{token:'new-token'}}}),getAuthzMe:()=>wait.promise}
  const authM={exports:{}}
  const req=name=>name==='pinia'?{defineStore:(n,config)=>()=>{let state=config.state();for (const [k,v] of Object.entries(config.actions))state[k]=v.bind(state);return state}}:name==='@/api/admin'?{adminAPI}:{}
  const storage={...localStorage,getItem:k=>k==='admin_token'?token:null}
  new Function('exports','module','require','localStorage',transpile(source('stores/auth.ts')))(authM.exports,authM,req,storage)
  const auth=authM.exports.useAdminAuthStore()
  auth.adminId=11
  const login=auth.login({username:'fixture',password:'fixture'})
  await flush();assert.equal(auth.token,'new-token');assert.equal(auth.adminId,0)
  wait.resolve({data:{data:{admin_id:12,roles:[],policies:[]}}});await login
  assert.equal(auth.adminId,12)
  console.log('PASS: token mismatch prevents dispatch, delayed old 401 preserves replacement, current 401 redirects, new login clears old admin ID before authz')
})().catch(e=>{console.error(e);process.exitCode=1})
