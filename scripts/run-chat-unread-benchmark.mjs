import { spawn } from 'node:child_process'

function arg(name, fallback) {
  const prefix = `--${name}=`
  const found = process.argv.find(value => value.startsWith(prefix))
  return found ? Number(found.slice(prefix.length)) : fallback
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]
}

function runWorker(worker, clients, iterations, chats) {
  return new Promise((resolve, reject) => {
    const child = spawn('php', ['scripts/benchmark-chat-unread.php', 'worker'], {
      env: {
        ...process.env,
        KOSHOP_BENCH_WORKER: String(worker),
        KOSHOP_BENCH_CHATS: String(chats),
        KOSHOP_BENCH_ITERATIONS: String(iterations),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('close', code => {
      if (code !== 0) return reject(new Error(`Worker ${worker} failed (${code}): ${stderr}`))
      try {
        resolve(JSON.parse(stdout.trim()))
      } catch {
        reject(new Error(`Worker ${worker} returned invalid JSON: ${stdout} ${stderr}`))
      }
    })
  })
}

const clients = Math.max(1, Math.min(32, arg('clients', 4)))
const iterations = Math.max(1, Math.min(100, arg('iterations', 10)))
const chats = Math.max(1000, Math.min(200000, arg('chats', 10000)))
const workers = await Promise.all(Array.from({ length: clients }, (_, index) => runWorker(index, clients, iterations, chats)))
const samples = workers.flatMap(worker => worker.samples_ms)
const totalRows = workers.reduce((sum, worker) => sum + worker.rows_checked, 0)
const totalUnread = workers.reduce((sum, worker) => sum + worker.unread_checked, 0)
if (totalRows !== clients * iterations * 500 || totalUnread !== totalRows) {
  throw new Error(`Unexpected aggregate counts: rows=${totalRows}, unread=${totalUnread}`)
}
const sum = samples.reduce((total, value) => total + value, 0)
const report = {
  dataset_chats: chats,
  dataset_messages: chats * 4,
  concurrent_clients: clients,
  iterations_per_client: iterations,
  queries_per_poll: 1,
  total_queries: samples.length,
  rows_checked: totalRows,
  unread_checked: totalUnread,
  schema: workers[0].schema,
  query_plan: workers[0].query_plan,
  average_ms: Number((sum / samples.length).toFixed(3)),
  p50_ms: Number(percentile(samples, 0.50).toFixed(3)),
  p95_ms: Number(percentile(samples, 0.95).toFixed(3)),
  p99_ms: Number(percentile(samples, 0.99).toFixed(3)),
  max_ms: Number(Math.max(...samples).toFixed(3)),
}
process.stdout.write(JSON.stringify(report, null, 2) + '\n')
