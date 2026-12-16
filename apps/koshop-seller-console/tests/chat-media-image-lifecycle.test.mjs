import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const { outputText } = ts.transpileModule(readFileSync(new URL('../src/utils/chatMedia.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})

function fixture(failure) {
  const allocations = []
  const revocations = []
  class Image extends EventTarget {
    naturalWidth = 640
    naturalHeight = 480
    set src(value) {
      assert.equal(value, 'blob:synthetic')
      queueMicrotask(() => this.dispatchEvent(new Event(failure === 'decode' ? 'error' : 'load')))
    }
  }
  const url = {
    createObjectURL(file) {
      if (failure === 'allocate') throw new Error('allocation failed')
      allocations.push(file)
      return 'blob:synthetic'
    },
    revokeObjectURL(value) { revocations.push(value) },
  }
  const document = {
    createElement() {
      return {
        getContext: () => failure === 'canvas' ? null : { drawImage() {} },
        toBlob: callback => callback(new Blob(['small image'], { type: 'image/jpeg' })),
      }
    },
  }
  const exports = {}
  new Function('exports', 'URL', 'Image', 'document', outputText)(exports, url, Image, document)
  const file = new File([new Uint8Array(600 * 1024)], 'fixture.jpg', { type: 'image/jpeg', lastModified: 12 })
  return { compress: () => exports.compressImage(file), file, allocations, revocations }
}

for (const failure of [null, 'decode', 'canvas', 'allocate']) {
  test('image object URL lifetime: ' + (failure ?? 'success'), async () => {
    const f = fixture(failure)
    const result = await f.compress()
    if (failure) assert.equal(result, f.file)
    else {
      assert.ok(result.size < f.file.size)
      assert.equal(result.name, f.file.name)
      assert.equal(result.lastModified, f.file.lastModified)
    }
    assert.deepEqual(f.allocations, failure === 'allocate' ? [] : [f.file])
    assert.deepEqual(f.revocations, failure === 'allocate' ? [] : ['blob:synthetic'])
  })
}
