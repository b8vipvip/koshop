const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),ts=require('typescript')
const source=fs.readFileSync(path.join(__dirname,'../src/api/client.ts'),'utf8').replaceAll('import.meta.env.VITE_API_BASE_URL','""').replaceAll('import.meta.env.VITE_ADMIN_PATH','""')
const compiled=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
const settleWithin=async(p)=>{let id;try{return await Promise.race([p,new Promise((_,j)=>{id=setTimeout(()=>j(new Error('request never settled')),150)})])}finally{clearTimeout(id)}}
const stalled=signal=>new Promise((_,reject)=>{if(signal.aborted){reject(new Error('aborted'));return}signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true})})
const make=behavior=>{
 let calls=0,aborted=0,notifications=[],token='fixture-token',redirects=0
 const localStorage={getItem:()=>token,removeItem:()=>{token=null}}
 const fetch=async(url,opts)=>{
   calls++;const signal=opts.signal;signal.addEventListener('abort',()=>aborted++)
   const headers={get:()=>behavior==='blob'?'application/octet-stream':'application/json',forEach:()=>{}}
   if(behavior==='headers')return stalled(signal)
   if(behavior==='json')return {ok:true,status:200,headers,json:()=>stalled(signal)}
   if(behavior==='blob')return {ok:true,status:200,headers,blob:()=>stalled(signal)}
   if(behavior==='replace'){token='new-token';return {ok:false,status:401,headers,json:()=>stalled(signal)}}
   return {ok:true,status:200,headers,json:async()=>({status_code:0,data:{id:1}})}
 }
 const m={exports:{}}
 const requireStub=n=>n==='@/i18n'?{default:{global:{t:k=>k,locale:{value:'en'}}}}:n==='@/utils/notify'?{notifyError:x=>notifications.push(x)}:{}
 let deadlines=new Set()
 const fastSetTimeout=(fn,ms)=>{const id=setTimeout(fn,25);deadlines.add(id);return id}
 const fastClearTimeout=id=>{clearTimeout(id);deadlines.delete(id)}
 new Function('exports','module','require','localStorage','window','fetch','setTimeout','clearTimeout',compiled)(m.exports,m,requireStub,localStorage,{location:{set href(v){redirects++}}},fetch,fastSetTimeout,fastClearTimeout)
 return {api:m.exports.api,metrics:()=>({calls,aborted,notifications,token,redirects,timers:deadlines.size})}
}
;(async()=>{
 let fails=0
 for(const scenario of ['headers','json','blob']){
   try {
   const h=make(scenario)
   await assert.rejects(()=>settleWithin(h.api.get('/admin/orders/1',{blob:scenario==='blob',expectedAdminToken:'fixture-token'})),/networkError/)
   let m=h.metrics();assert.equal(m.calls,1);assert.equal(m.aborted,1);assert.equal(m.timers,0);assert.equal(m.notifications.length,1)
   console.log('PASS',scenario+' stall respects full deadline')
   } catch (err) { fails++; console.log('FAIL',scenario,err.message) }
 }
 const ok=make('success');let res=await settleWithin(ok.api.get('/admin/orders/1',{expectedAdminToken:'fixture-token'}));assert.equal(res.data.data.id,1);assert.equal(ok.metrics().timers,0)
 const stale=make('replace');await assert.rejects(()=>settleWithin(stale.api.get('/admin/orders/1',{expectedAdminToken:'fixture-token'})),/unauthorized|networkError/);assert.equal(stale.metrics().token,'new-token');assert.equal(stale.metrics().redirects,0);assert.equal(stale.metrics().notifications.length,0);assert.equal(stale.metrics().timers,0)
 console.log('PASS success cleanup and replacement login isolation')
 if(fails) process.exitCode=1
})().catch(e=>{console.error(e);process.exitCode=1})
