import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createJsonFileStore } from '../server/json-file-store.mjs'

async function fixture() {
  const root = await fs.mkdtemp(join(tmpdir(), 'koshop-session-store-'))
  const file = join(root, 'private', 'sessions.json')
  return { root, file, store: createJsonFileStore(file) }
}

test('creates a private store and atomically persists the complete session snapshot', async () => {
  const f = await fixture()
  try {
    assert.deepEqual(await f.store.read({}), {})
    const sessions = {}
    await Promise.all(Array.from({ length: 24 }, async (_, index) => {
      sessions[`session-${index}`] = { username: `seller-${index}`, expiresAt: 9999999999 }
      await f.store.write(sessions)
    }))

    const saved = await f.store.read({})
    assert.equal(Object.keys(saved).length, 24)
    assert.equal((await fs.stat(f.file)).mode & 0o777, 0o600)
    assert.equal((await fs.stat(join(f.root, 'private'))).mode & 0o777, 0o700)
    assert.deepEqual(await fs.readdir(join(f.root, 'private')), ['sessions.json'])
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
  }
})

test('does not silently replace a corrupted session file with an empty store', async () => {
  const f = await fixture()
  try {
    await fs.mkdir(join(f.root, 'private'), { recursive: true })
    await fs.writeFile(f.file, '{invalid-json')
    await assert.rejects(f.store.read({}), SyntaxError)
    assert.equal(await fs.readFile(f.file, 'utf8'), '{invalid-json')
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
  }
})

function traceFileSystem(events, { failTempSync = false, failDirectorySync = false, failPermissions = false } = {}) {
  return {
    ...fs,
    mkdir: async (...args) => { events.push('mkdir'); return fs.mkdir(...args) },
    chmod: async (...args) => {
      events.push('directory-chmod')
      if (failPermissions) throw new Error('synthetic directory permission failure')
      return fs.chmod(...args)
    },
    open: async (path, flags, mode) => {
      const kind=flags==='wx'?'temp':'directory'
      const handle=await fs.open(path,flags,mode)
      events.push(kind+'-open')
      return {
        writeFile: async (...args)=>{events.push(kind+'-write');return handle.writeFile(...args)},
        chmod: async (...args)=>{events.push(kind+'-chmod');return handle.chmod(...args)},
        sync: async ()=>{
          events.push(kind+'-sync')
          if(kind==='temp'&&failTempSync){failTempSync=false;throw new Error('synthetic file sync failure')}
          if(kind==='directory'&&failDirectorySync){failDirectorySync=false;throw new Error('synthetic directory sync failure')}
          return handle.sync()
        },
        close: async ()=>{events.push(kind+'-close');return handle.close()},
      }
    },
    rename: async (...args)=>{events.push('rename');return fs.rename(...args)},
    rm: async (...args)=>{events.push('cleanup');return fs.rm(...args)},
  }
}

test('private snapshot flushes data and permissions before rename, then the Linux directory entry', {skip: process.platform==='win32'}, async () => {
  const f=await fixture(),events=[]
  try {
    const store=createJsonFileStore(f.file,{io:traceFileSystem(events)})
    await store.write({fixture:'durable'})
    assert.deepEqual(await store.read(null),{fixture:'durable'})
    for(const stage of ['directory-chmod','temp-write','temp-chmod','temp-sync','temp-close','rename','directory-sync','cleanup'])assert.ok(events.includes(stage), stage)
    assert.ok(events.indexOf('directory-chmod')<events.indexOf('temp-open'))
    assert.ok(events.indexOf('temp-sync')<events.indexOf('rename'))
    assert.ok(events.indexOf('temp-chmod')<events.indexOf('rename'))
    assert.ok(events.indexOf('rename')<events.indexOf('directory-sync'))
    assert.equal(events.filter(x=>x==='directory-sync').length,2,'New private directory and its existing parent must both be flushed')
  } finally {await fs.rm(f.root,{recursive:true,force:true})}
})

test('file sync or directory permission failure preserves the prior snapshot and leaves no temp files', async () => {
  const f=await fixture()
  try {
    await f.store.write({revision:1})
    for(const [option,message] of [[{failTempSync:true},/file sync failure/],[{failPermissions:true},/directory permission failure/]]){
      const events=[]
      const store=createJsonFileStore(f.file,{io:traceFileSystem(events,option)})
      await assert.rejects(store.write({revision:2}),message)
      assert.deepEqual(await f.store.read(null),{revision:1})
      assert.ok(!events.includes('rename'),'Failure before commit must not replace the prior snapshot')
      assert.deepEqual(await fs.readdir(join(f.root,'private')),['sessions.json'])
    }
  } finally {await fs.rm(f.root,{recursive:true,force:true})}
})

test('post-rename directory sync failure is not reported as durable success and the queue recovers', {skip: process.platform==='win32'}, async () => {
  const f=await fixture(),events=[]
  try {
    await f.store.write({revision:1})
    const store=createJsonFileStore(f.file,{io:traceFileSystem(events,{failDirectorySync:true})})
    await assert.rejects(store.write({revision:2}),/directory sync failure/)
    assert.ok(events.includes('rename'))
    assert.deepEqual(await store.read(null),{revision:2},'Rename may have completed; do not manufacture a rollback')
    await store.write({revision:3})
    assert.deepEqual(await store.read(null),{revision:3})
    assert.deepEqual(await fs.readdir(join(f.root,'private')),['sessions.json'])
  } finally {await fs.rm(f.root,{recursive:true,force:true})}
})

test('invalid serialized root never replaces a readable snapshot or poisons queued writes', async()=>{
  const f=await fixture()
  try{
    const before={revision:1,items:[{id:'fixture'}]}
    await f.store.write(before)
    const bytes=await fs.readFile(f.file,'utf8')
    for(const value of [null,[],[1],false,0,'text',undefined,{toJSON:()=>[]},{toJSON:()=>null},{toJSON:()=> 'text'}]){
      await assert.rejects(async()=>f.store.write(value),TypeError)
      assert.equal(await fs.readFile(f.file,'utf8'),bytes)
      assert.deepEqual(await f.store.read(null),before)
    }
    await f.store.write({revision:2})
    assert.deepEqual(await f.store.read(null),{revision:2})
  }finally{await fs.rm(f.root,{recursive:true,force:true})}
})

test('optional JSON-store byte budget rejects oversized read and write without replacing the file',async()=>{
 const f=await fixture()
 try{
  const store=createJsonFileStore(f.file,{maxBytes:128})
  await store.write({valid:'before'})
  await assert.rejects(async()=>store.write({padding:'x'.repeat(129)}),/size|large/i)
  assert.deepEqual(await store.read(null),{valid:'before'})
  const oversized=JSON.stringify({padding:'x'.repeat(129)})
  await fs.writeFile(f.file,oversized)
  await assert.rejects(store.read(null),/size|large/i)
  assert.equal(await fs.readFile(f.file,'utf8'),oversized)
  assert.deepEqual(await f.store.read(null),{padding:'x'.repeat(129)},'Uncapped existing stores retain their contract')
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})

test('bounded file reads enforce actual bytes even if the opened file grows after its size check',async()=>{
 const f=await fixture()
 let bytesRead=0
 try{
  await f.store.write({padding:'x'.repeat(4096)})
  const io={...fs,open:async(path,flags,...rest)=>{
   const handle=await fs.open(path,flags,...rest)
   if(path!==f.file)return handle
   return {
    stat:async()=>({size:8,isFile:()=>true}),
    read:async(...args)=>{const result=await handle.read(...args);bytesRead+=result.bytesRead;return result},
    close:()=>handle.close(),
   }
  }}
  const store=createJsonFileStore(f.file,{io,maxBytes:128})
  await assert.rejects(store.read(null),/size|large/i)
  assert.equal(bytesRead,129)
  assert.ok((await fs.stat(f.file)).size>128)
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})
