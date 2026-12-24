import { spawn } from 'node:child_process'

const arg = (name, fallback) => {
  const value = process.argv.find(x => x.startsWith('--'+name+'='))
  return value ? Number(value.slice(name.length+3)) : fallback
}
const clients = Math.max(1, Math.min(16, arg('clients', 16)))
const iterations = Math.max(1, Math.min(5, arg('iterations', 2)))
const datasetChats = Math.max(1000, Math.min(200000, arg('dataset-chats',100000)))
function worker(index) {
  return new Promise((resolve,reject)=>{
    const child=spawn('php',['scripts/benchmark-chat-unread.php','scoped-worker'],{env:{...process.env,
      KOSHOP_BENCH_WORKER:String(index), KOSHOP_BENCH_CHATS:String(datasetChats), KOSHOP_BENCH_ITERATIONS:String(iterations)},stdio:['ignore','pipe','pipe']})
    let stdout='',stderr=''
    child.stdout.setEncoding('utf8').on('data',chunk=>stdout+=chunk)
    child.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk)
    child.on('error',reject)
    child.on('close',code=>{
      if(code!==0)return reject(new Error('Scoped unread worker '+index+' failed: '+stderr))
      try{resolve(JSON.parse(stdout.trim()))}catch{reject(new Error('Invalid scoped unread worker output: '+stdout))}
    })
  })
}
const workers=await Promise.all(Array.from({length:clients},(_,index)=>worker(index)))
for(const result of workers){
  if(result.dataset_chats!==datasetChats||result.samples.length!==iterations||result.samples.some(x=>x.unread_count!==result.expected))
    throw new Error('Scoped unread count mismatch: '+JSON.stringify(result))
}
const times=workers.flatMap(x=>x.samples.map(s=>s.elapsed_ms)).sort((a,b)=>a-b)
const p95=times[Math.ceil(times.length*.95)-1]
console.log(JSON.stringify({benchmark_scope:'Production scoped grouped SQL plus canonical PHP tuple permission check; synthetic permission tuples; excludes HTTP/BFF, ORM and shared cache.',
  dataset_chats:datasetChats, distinct_operators:clients, iterations_per_client:iterations, samples:times.length,
  p50_ms:times[Math.ceil(times.length*.5)-1],p95_ms:p95,max_ms:times.at(-1),
  p95_within_five_second_poll_budget:p95<5000,semantic_parity:true},null,2))
