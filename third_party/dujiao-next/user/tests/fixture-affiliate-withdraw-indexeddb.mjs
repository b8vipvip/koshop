import assert from 'node:assert/strict'

// Deterministic isolated transaction model for cancellation and storage
// failure cases. Native multi-document IndexedDB is also tested in hosted Chrome.
export function fixtureAffiliateWithdrawIndexedDB(){
 let tail=Promise.resolve(),transactions=0
 const data=new Map()
 return {
  get transactions(){return transactions},
  snapshot(){return structuredClone([...data])},
  hold(){const previous=tail;let release;const done=new Promise(resolve=>release=resolve);tail=previous.then(()=>done);return release},
  open(){
   const opening={}
   queueMicrotask(()=>{
    opening.result={close(){},transaction(name,mode,options){
     assert.equal(name,'state');assert.equal(mode,'readwrite');assert.equal(options.durability,'strict')
     transactions++
     let aborted=false,release,write
     const previous=tail,done=new Promise(resolve=>release=resolve)
     tail=previous.then(()=>done)
     const tx={abort(){aborted=true;release();queueMicrotask(()=>tx.onabort?.())},objectStore(){
       return {
        get(key){const req={};previous.then(()=>{
         if(aborted)return
         req.result=data.has(key)?structuredClone(data.get(key)):undefined
         req.onsuccess?.()
         if(!aborted){if(write)data.set(write.key,structuredClone(write.value));tx.oncomplete?.();release()}
        });return req},
        put(value,key){write={value,key};return {}}
       }
      }}
     return tx
    }}
    opening.onsuccess?.()
   })
   return opening
  }
 }
}
