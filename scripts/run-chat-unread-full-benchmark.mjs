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

function runWorker(worker, clients, iterations, datasetChats, scanChats) {
  return new Promise((resolve, reject) => {
    const child = spawn('php', ['scripts/benchmark-chat-unread.php', 'full-worker'], {
      env: {
        ...process.env,
        KOSHOP_BENCH_WORKER: String(worker),
        KOSHOP_BENCH_CHATS: String(datasetChats),
        KOSHOP_BENCH_FULL_CHATS: String(scanChats),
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
      if (code !== 0) return reject(new Error(`Full-scan worker ${worker} failed (${code}): ${stderr}`))
      try {
        resolve(JSON.parse(stdout.trim()))
      } catch {
        reject(new Error(`Full-scan worker ${worker} returned invalid JSON: ${stdout} ${stderr}`))
      }
    })
  })
}

const clients = Math.max(1, Math.min(32, arg('clients', 1)))
const iterations = Math.max(1, Math.min(5, arg('iterations', 1)))
const datasetChats = Math.max(1000, Math.min(200000, arg('dataset-chats', 100000)))
const scanChats = Math.max(1000, Math.min(datasetChats, arg('chats', datasetChats)))
const workers = await Promise.all(Array.from(
  { length: clients },
  (_, index) => runWorker(index, clients, iterations, datasetChats, scanChats),
))
const samples = workers.flatMap(worker => worker.samples)
const expectedBatches = Math.ceil(scanChats / 500)
for (const worker of workers) {
  if (worker.scanned_chats !== scanChats || worker.samples.length !== iterations) {
    throw new Error(`Worker ${worker.worker} did not complete the expected full scan`)
  }
  for (const sample of worker.samples) {
    if (sample.chats_scanned !== scanChats || sample.unread_count !== scanChats
      || sample.batches !== expectedBatches || sample.chat_queries !== expectedBatches + 1 || sample.message_queries !== expectedBatches || sample.total_queries !== expectedBatches * 2 + 1) {
      throw new Error(`Worker ${worker.worker} produced an incomplete or incorrect unread scan: ${JSON.stringify(sample)}`)
    }
  }
}

function summarize(key) {
  const values = samples.map(sample => sample[key])
  return {
    average_ms: Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(3)),
    p50_ms: Number(percentile(values, 0.50).toFixed(3)),
    p95_ms: Number(percentile(values, 0.95).toFixed(3)),
    p99_ms: Number(percentile(values, 0.99).toFixed(3)),
    max_ms: Number(Math.max(...values).toFixed(3)),
  }
}

const report = {
  benchmark_scope: 'Full PHP unread-action query loop simulation; includes chat keyset pagination, chat_variables JSON decoding, and every batched unread SQL query; excludes HTTP/BFF and LHC ORM overhead.',
  dataset_chats: datasetChats,
  scanned_chats_per_poll: scanChats,
  concurrent_clients: clients,
  iterations_per_client: iterations,
  samples: samples.length,
  batch_size: 500,
  batches_per_poll: expectedBatches,
  chat_queries_per_poll: expectedBatches + 1,
  message_queries_per_poll: expectedBatches,
  sql_queries_per_poll: expectedBatches * 2 + 1,
  unread_count_per_poll: scanChats,
  poll_budget_ms: 5000,
  total_elapsed: summarize('elapsed_ms'),
  database_time: summarize('database_ms'),
  json_decode_time: summarize('decode_ms'),
  php_overhead: summarize('php_overhead_ms'),
  p95_within_five_second_poll_budget: percentile(samples.map(sample => sample.elapsed_ms), 0.95) < 5000,
}
process.stdout.write(JSON.stringify(report, null, 2) + '\n')
