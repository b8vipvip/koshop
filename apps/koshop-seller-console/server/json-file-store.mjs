import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

export function createJsonFileStore(file, { fileMode = 0o600, directoryMode = 0o700 } = {}) {
  let writeQueue = Promise.resolve()

  async function read(fallback) {
    let raw
    try {
      raw = await fs.readFile(file, 'utf8')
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

  function write(value) {
    const snapshot = JSON.stringify(value)
    if (snapshot === undefined) throw new TypeError('JSON store value is not serializable')

    const task = writeQueue.then(async () => {
      const directory = dirname(file)
      await fs.mkdir(directory, { recursive: true, mode: directoryMode })
      const temporary = `${file}.${randomUUID()}.tmp`
      try {
        await fs.writeFile(temporary, snapshot, { encoding: 'utf8', flag: 'wx', mode: fileMode })
        await fs.rename(temporary, file)
        await fs.chmod(file, fileMode)
        await fs.chmod(directory, directoryMode)
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {})
      }
    })

    writeQueue = task.catch(() => {})
    return task
  }

  return { read, write, flush: () => writeQueue }
}
