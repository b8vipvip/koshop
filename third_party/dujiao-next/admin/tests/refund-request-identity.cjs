const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),ts=require('typescript'),{webcrypto}=require('node:crypto')
const code=fs.readFileSync(path.join(__dirname,'../src/utils/refundRequestIdentity.ts'),'utf8')
const compiled=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
const mod={exports:{}};new Function('exports','module',compiled)(mod.exports,mod)
const {readPendingRefund,reserveRefundIdentity,completeRefundIdentity}=mod.exports
const map=new Map(),storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)}
const locks={pending:Promise.resolve(),request(name,fn){const result=this.pending.then(fn);this.pending=result.catch(()=>{});return result}}
;(async()=>{
 const first=await reserveRefundIdentity(storage,locks,webcrypto,11,100,101,'wallet','10.00','synthetic remark')
 const retries=await Promise.all(Array.from({length:16},()=>reserveRefundIdentity(storage,locks,webcrypto,11,100,101,'wallet','10.00','synthetic remark')))
 assert.ok(retries.every(x=>x.requestId===first.requestId))
 assert.equal(readPendingRefund(storage,11,100).requestId,first.requestId)
 assert.ok(![...map.values()].join('').includes('synthetic remark'))
 await assert.rejects(()=>reserveRefundIdentity(storage,locks,webcrypto,11,100,101,'wallet','11.00','synthetic remark'),/refund_identity_pending/)
 await assert.rejects(()=>reserveRefundIdentity(storage,locks,webcrypto,11,100,102,'manual','10.00','synthetic remark'),/refund_identity_pending/)
 const other=await reserveRefundIdentity(storage,locks,webcrypto,12,100,101,'wallet','10.00','synthetic remark')
 assert.notEqual(other.requestId,first.requestId)
 await completeRefundIdentity(storage,locks,11,100,other.requestId)
 assert.equal(readPendingRefund(storage,11,100).requestId,first.requestId)
 await completeRefundIdentity(storage,locks,11,100,first.requestId)
 assert.equal(readPendingRefund(storage,11,100),null)
 const next=await reserveRefundIdentity(storage,locks,webcrypto,11,100,101,'wallet','10.00','synthetic remark')
 assert.notEqual(next.requestId,first.requestId)
 await assert.rejects(()=>reserveRefundIdentity({...storage,setItem(){throw new Error('blocked')}},locks,webcrypto,11,200,201,'wallet','1.00'),/blocked/)
 await assert.rejects(()=>reserveRefundIdentity(storage,{},webcrypto,11,300,301,'wallet','1.00'),/refund_identity_unavailable/)
 console.log('PASS: same intent 16 concurrent reservations share one ID; cross-scope/mode/amount isolation; exact completion; storage/lock unavailable fail closed')
})().catch(e=>{console.error(e);process.exitCode=1})
