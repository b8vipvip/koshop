import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'

function fixture(){
 const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
 const start=source.indexOf('const pendingSessionRevocations=')
 const end=source.indexOf('const secure=req',start)
 const code=source.slice(start,end)
 let now=1000,fail=false
 const ids={expired:'12345678-1234-4234-9234-123456789abc',live:'22345678-1234-4234-9234-123456789abc',recent:'32345678-1234-4234-9234-123456789abc'}
 const rec=expiresAt=>({username:'synthetic',dujiaoToken:'fixture-token',expiresAt})
 const sessions=Object.assign(Object.create(null),{[ids.expired]:rec(1010),[ids.live]:rec(3000),[ids.recent]:rec(2010)})
 let stored=structuredClone(sessions)
 const sessionStore={write:async value=>{if(fail)throw Error('synthetic store failure');stored=structuredClone(value)}}
 const Date={now:()=>now*1000}
 const impl=new Function('sessionStore','sessionTtl','cookieName','sessions','Date',code+'\nreturn {saveSessions,currentSession,pending:()=>[...pendingSessionRevocations.keys()]}')(sessionStore,1000,'koshop_seller_session',sessions,Date)
 return {...impl,sessions,ids,stored:()=>stored,setNow:value=>now=value,setFail:value=>fail=value}
}

test('expired sessions abandoned by the browser are pruned on the next ordinary durable write',async()=>{
 const f=fixture()
 await f.saveSessions()
 assert.equal(Object.keys(f.stored()).length,3)
 f.setNow(1010)
 await f.saveSessions()
 assert.equal(Object.hasOwn(f.sessions,f.ids.expired),false)
 assert.equal(Object.hasOwn(f.stored(),f.ids.expired),false)
 assert.equal(Object.hasOwn(f.stored(),f.ids.live),true)
 assert.equal(Object.hasOwn(f.stored(),f.ids.recent),true)
 assert.deepEqual(f.pending(),[])
 // Even if the system clock later rolls back, an already pruned identity is
 // gone in the live process and after a successful reload.
 f.setNow(1000)
 assert.equal(await f.currentSession({headers:{cookie:'koshop_seller_session='+f.ids.expired}}),null)
})

test('failed pruning persistence retains pending revocation without restoring expired identities',async()=>{
 const f=fixture()
 f.setNow(1011);f.setFail(true)
 await assert.rejects(f.saveSessions(),e=>e.status===503)
 assert.equal(Object.hasOwn(f.sessions,f.ids.expired),false)
 assert.deepEqual(f.pending(),[f.ids.expired])
 assert.equal(Object.hasOwn(f.stored(),f.ids.expired),true)
 f.setFail(false)
 await f.saveSessions()
 assert.equal(Object.hasOwn(f.stored(),f.ids.expired),false)
 assert.deepEqual(f.pending(),[])
 assert.equal(Object.hasOwn(f.stored(),f.ids.live),true)
})
