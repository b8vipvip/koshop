import { constants, promises as fs } from 'node:fs'
import { dirname, resolve, relative, sep } from 'node:path'
import { randomUUID } from 'node:crypto'

export function createJsonFileStore(file, { fileMode = 0o600, directoryMode = 0o700, io = fs, maxBytes } = {}) {
  if(maxBytes!==undefined&&(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>=Number.MAX_SAFE_INTEGER))
    throw new RangeError('JSON store size limit must be a positive safe integer')
  let writeQueue = Promise.resolve()

  async function readBounded(){
    // Inspect the opened file and enforce actual bytes as well: a file can
    // grow after stat, so a pre-check alone is not a memory bound.
    const handle=await io.open(file,constants.O_RDONLY|(constants.O_NONBLOCK??0))
    try{
      const stat=await handle.stat()
      if(!stat.isFile())throw new TypeError('JSON store must be a regular file')
      if(stat.size>maxBytes)throw new RangeError('JSON store file exceeds configured size limit')
      const buffer=Buffer.allocUnsafe(Math.min(64*1024,maxBytes+1))
      const chunks=[]
      let total=0
      while(true){
        const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,maxBytes-total+1),null)
        if(!bytesRead)break
        total+=bytesRead
        if(total>maxBytes)throw new RangeError('JSON store file exceeds configured size limit')
        chunks.push(Buffer.from(buffer.subarray(0,bytesRead)))
      }
      return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks,total))
    }finally{await handle.close()}
  }

  async function read(fallback) {
    let raw
    try {
      raw = maxBytes===undefined?await io.readFile(file, 'utf8'):await readBounded()
    } catch (error) {
      if (error?.code === 'ENOENT') return fallback
      throw error
    }

    const value = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new TypeError('JSON store must contain an object')
    }
    return value
  }

  function write(value, { beforeCommit, beforeCommitAsync } = {}) {
    const snapshot = JSON.stringify(value)
    if (snapshot === undefined) throw new TypeError('JSON store value is not serializable')
    // A successful write must produce the same top-level object contract as read().
    // Validate the serialized output, not merely the input: toJSON can change it.
    if (!snapshot.startsWith('{')) throw new TypeError('JSON store must contain an object')
    if(maxBytes!==undefined&&Buffer.byteLength(snapshot,'utf8')>maxBytes)
      throw new RangeError('JSON store snapshot exceeds configured size limit')

    const task = writeQueue.then(async () => {
      const directory = resolve(dirname(file))
      const firstCreated = await io.mkdir(directory, { recursive: true, mode: directoryMode })
      // Fail before replacement if the private directory cannot be protected.
      await io.chmod(directory, directoryMode)
      const temporary = `${file}.${randomUUID()}.tmp`
      try {
        const handle = await io.open(temporary, 'wx', fileMode)
        try {
          await handle.writeFile(snapshot, { encoding: 'utf8' })
          await handle.chmod(fileMode)
          // A rename is atomic but does not itself flush the new file data.
          await handle.sync()
        } finally {
          await handle.close()
        }
        // Optional synchronous owner check at the last reversible boundary.
        // A rejected authorization leaves the previous file intact and the
        // temporary file is removed by the existing finally block.
        if(beforeCommitAsync) await beforeCommitAsync()
        // The await above can race with local logout: the final sync
        // guard must be evaluated in this continuation before dispatch.
        beforeCommit?.()
        await io.rename(temporary, file)
        // The Linux deployment requires the replacement directory entry to
        // be flushed. When mkdir created a chain, also flush the parent
        // entries up to the first newly created directory's existing parent.
        // Windows does not expose directory fsync through this API.
        if (process.platform !== 'win32') {
          const created = typeof firstCreated === 'string' ? resolve(firstCreated) : directory
          const rel = relative(created, directory)
          const validAncestor = rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !rel.startsWith(sep))
          const boundary = typeof firstCreated === 'string' && validAncestor ? dirname(created) : directory
          let current = directory
          while (true) {
            const directoryHandle = await io.open(current, 'r')
            try { await directoryHandle.sync() } finally { await directoryHandle.close() }
            if (current === boundary || dirname(current) === current) break
            current = dirname(current)
          }
        }
      } finally {
        await io.rm(temporary, { force: true }).catch(() => {})
      }
    })

    writeQueue = task.catch(() => {})
    return task
  }

  return { read, write, flush: () => writeQueue }
}
