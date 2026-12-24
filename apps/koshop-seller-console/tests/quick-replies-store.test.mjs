import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createQuickRepliesStore } from '../server/quick-replies-store.mjs'

async function fixture() {
  const root = await fs.mkdtemp(join(tmpdir(), 'koshop-quick-replies-'))
  return { root, file: join(root, 'private', 'quick-replies.json'), store: createQuickRepliesStore(join(root, 'private', 'quick-replies.json')) }
}

test('initializes defaults and supports search, create, update, and delete', async () => {
  const f = await fixture()
  try {
    const initial = await f.store.list()
    assert.equal(initial.length, 1)
    const created = await f.store.create('退款政策说明')
    assert.equal((await f.store.list('退款')).length, 1)
    assert.equal((await f.store.list('物流')).length, 0)

    const updated = await f.store.update(created.id, '新的退款说明')
    assert.equal(updated.content, '新的退款说明')
    assert.equal((await f.store.list('新的')).length, 1)

    await f.store.remove(created.id)
    assert.equal((await f.store.list('新的')).length, 0)
    assert.equal((await f.store.list()).length, 1)
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
  }
})

test('imports atomically, rejects invalid data, and supports export round-trip', async () => {
  const f = await fixture()
  try {
    const before = await f.store.list()
    assert.throws(() => f.store.replace([{ content: 'valid' }, { content: '   ' }]), /不能为空/)
    assert.deepEqual(await f.store.list(), before)

    const imported = await f.store.replace(['第一条', { id: 'stable-id', content: '第二条' }])
    assert.equal(imported.length, 2)
    assert.deepEqual(await f.store.list(), imported)
    assert.throws(() => f.store.replace(Array.from({ length: 501 }, (_, i) => `条目 ${i}`)), /最多允许/)
    assert.deepEqual(await f.store.list(), imported)
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
  }
})

test('serializes concurrent creates and does not hide corrupted storage', async () => {
  const f = await fixture()
  try {
    await f.store.list()
    await Promise.all(Array.from({ length: 20 }, (_, i) => f.store.create(`并发短语 ${i}`)))
    assert.equal((await f.store.list()).length, 21)

    await fs.writeFile(f.file, '{invalid-json')
    await assert.rejects(f.store.list(), SyntaxError)
    assert.equal(await fs.readFile(f.file, 'utf8'), '{invalid-json')
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
  }
})

test('rejects unaddressable dot-segment import IDs without replacing existing phrases',async()=>{
 const f=await fixture()
 try{
  const before=await f.store.list()
  for(const id of ['.','..',' .. ']){
   await assert.rejects(async()=>f.store.replace([{id,content:'fixture'}]),/ID 无效/)
   assert.deepEqual(await f.store.list(),before)
  }
  const result=await f.store.replace([{id:'a/b?c#d',content:'route encoded by UI'}])
  assert.deepEqual(await f.store.update(result[0].id,'updated'),{id:'a/b?c#d',content:'updated'})
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})
