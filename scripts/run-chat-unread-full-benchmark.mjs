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

function runWorker(worker, clients, iterations, datasetChats, scanChats, singleQuery, cached) {
  return new Promise((resolve, reject) => {
    const workerMode = cached ? 'cached-single-worker' : singleQuery ? 'single-worker' : 'full-worker'
    const child = spawn('php', ['scripts/benchmark-chat-unread.php', workerMode], {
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
      if (code !== 0) return reject(new Error(`Unread benchmark worker ${worker} failed (${code}): ${stderr}`))
      try {
        resolve(JSON.parse(stdout.trim()))
      } catch {
        reject(new Error(`Unread benchmark worker ${worker} returned invalid JSON: ${stdout} ${stderr}`))
      }
    })
  })
}

const clients = Math.max(1, Math.min(32, arg('clients', 1)))
const iterations = Math.max(1, Math.min(5, arg('iterations', 1)))
const datasetChats = Math.max(1000, Math.min(200000, arg('dataset-chats', 100000)))
const scanChats = Math.max(1000, Math.min(datasetChats, arg('chats', datasetChats)))
// Benchmark-only: the production unread endpoint remains unchanged until semantic parity and live-path acceptance pass.
const cached = process.argv.includes('--cached')
const singleQuery = cached || process.argv.includes('--single')
const workers = await Promise.all(Array.from(
  { length: clients },
  (_, index) => runWorker(index, clients, iterations, datasetChats, scanChats, singleQuery, cached),
))
const samples = workers.flatMap(worker => worker.samples)
const expectedBatches = Math.ceil(scanChats / 500)

for (const worker of workers) {
  if (worker.scanned_chats !== scanChats || worker.samples.length !== iterations) {
    throw new Error(`Worker ${worker.worker} did not complete the expected unread scan`)
  }
  for (const sample of worker.samples) {
    const validQueryCount = cached
      ? sample.batches === 1
        && sample.chat_queries === 0
        && (sample.message_queries === 0 || sample.message_queries === 1)
        && sample.cache_queries >= 1
        && sample.total_queries === sample.cache_queries + sample.message_queries
        && sample.cache_refresh_count <= 1
      : singleQuery
        ? sample.batches === 1 && sample.chat_queries === 0 && sample.message_queries === 1 && sample.total_queries === 1
        : sample.batches === expectedBatches && sample.chat_queries === expectedBatches + 1 && sample.message_queries === expectedBatches && sample.total_queries === expectedBatches * 2 + 1
    if (sample.chats_scanned !== scanChats || sample.unread_count !== scanChats || !validQueryCount) {
      throw new Error(`Worker ${worker.worker} produced an incomplete or incorrect unread scan: ${JSON.stringify(sample)}`)
    }
  }
}

if (cached) {
  const refreshCounts = samples.map(sample => sample.cache_refresh_count)
  const maxRefreshCount = Math.max(...refreshCounts)
  if (maxRefreshCount !== 1) {
    throw new Error(`Expected exactly one shared unread cache refresh, got ${maxRefreshCount}`)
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

const totalSqlQueries = samples.reduce((sum, sample) => sum + sample.total_queries, 0)
const totalUnreadQueries = samples.reduce((sum, sample) => sum + (sample.unread_queries ?? sample.message_queries), 0)
const totalCacheQueries = samples.reduce((sum, sample) => sum + (sample.cache_queries ?? 0), 0)
const report = {
  benchmark_scope: cached
    ? 'Single-flight shared unread cache with a 2-second TTL and MySQL named lock; includes cache/lock query latency, excludes HTTP/BFF and LHC ORM overhead.'
    : singleQuery
      ? 'Single set-based SQL unread aggregation with message-ID, timestamp, queued-chat and identifier-overrides; excludes HTTP/BFF and LHC ORM overhead.'
      : 'Full PHP unread-action query loop simulation; includes chat keyset pagination, chat_variables JSON decoding, identifier override and every batched unread SQL query; excludes HTTP/BFF and LHC ORM overhead.',
  query_mode: cached ? 'single-flight-shared-cache' : singleQuery ? 'single-set-based-sql' : 'full-php-loop',
  dataset_chats: datasetChats,
  scanned_chats_per_poll: scanChats,
  concurrent_clients: clients,
  iterations_per_client: iterations,
  samples: samples.length,
  batch_size: 500,
  batches_per_poll: singleQuery ? 1 : expectedBatches,
  chat_queries_per_poll: singleQuery ? 0 : expectedBatches + 1,
  message_queries_per_poll: singleQuery ? Number((totalUnreadQueries / samples.length).toFixed(3)) : expectedBatches,
  cache_queries_per_poll: cached ? Number((totalCacheQueries / samples.length).toFixed(3)) : 0,
  sql_queries_per_poll: Number((totalSqlQueries / samples.length).toFixed(3)),
  unread_sql_queries_total: totalUnreadQueries,
  cache_sql_queries_total: totalCacheQueries,
  shared_cache_refresh_count: cached ? Math.max(...samples.map(sample => sample.cache_refresh_count)) : 0,
  cache_hits: cached ? samples.filter(sample => sample.cache_hit).length : 0,
  unread_count_per_poll: scanChats,
  poll_budget_ms: 5000,
  total_elapsed: summarize('elapsed_ms'),
  database_time: summarize('database_ms'),
  json_decode_time: summarize('decode_ms'),
  php_overhead: summarize('php_overhead_ms'),
  p95_within_five_second_poll_budget: percentile(samples.map(sample => sample.elapsed_ms), 0.95) < 5000,
}

process.stdout.write(JSON.stringify(report, null, 2) + '\n')
