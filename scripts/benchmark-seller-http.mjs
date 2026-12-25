#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { performance } from 'node:perf_hooks'
import { validateLiveConversationPage } from '../apps/koshop-seller-console/src/utils/conversation-list.mjs'

const cookiePrefix = 'koshop_seller_session='
const cookiePattern = /^koshop_seller_session=[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const endpoints = {
  unread: '/api/koshop-seller/messages/unread-count',
  conversations: '/api/koshop-seller/messages/conversations?page=1&pageSize=100&tab=reception&filter=online&poll=1',
}
const budgetMs = 5000
const sessionCount = 16
const maxConfigBytes = 64 * 1024
const maxBodyBytes = 2 * 1024 * 1024
const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)))
function invalid() { return new Error('Invalid private seller benchmark configuration') }
function intRange(value, fallback, min, max) {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < min || value > max) throw invalid()
  return value
}
export function validateSellerHttpConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid()
  let url
  try { url = new URL(raw.baseUrl) } catch { throw invalid() }
  const loopback = ['127.0.0.1','localhost','[::1]'].includes(url.hostname)
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash
      || !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))) throw invalid()
  if (typeof raw.sourceCommit !== 'string' || !/^[0-9a-f]{40}$/.test(raw.sourceCommit)) throw invalid()
  const cookies = raw.sessionCookies
  if (!Array.isArray(cookies) || cookies.length !== sessionCount || cookies.some(x=>typeof x!=='string'||!cookiePattern.test(x))
      || new Set(cookies).size !== sessionCount) throw invalid()
  if (raw.pairedPolls !== undefined && typeof raw.pairedPolls !== 'boolean') throw invalid()
  return {
    pairedPolls: raw.pairedPolls === true,
    origin: url.origin, operatorDeclaredSourceCommit: raw.sourceCommit,
    cookies: [...cookies],
    iterations: intRange(raw.iterations,4,2,12),
    intervalMs: intRange(raw.intervalMs,2500,2500,15000),
    timeoutMs: intRange(raw.timeoutMs,7000,1000,10000),
  }
}
export async function readPrivateSellerHttpConfig(file) {
  // Linux operator-only input: do not use a symlink, a shared file, or a file in the repo.
  if (typeof file !== 'string' || !file || process.platform === 'win32') throw invalid()
  const full = resolve(file)
  const rel = relative(repoRoot, full)
  if (!rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+sep))) throw invalid()
  const realDir = await fs.realpath(dirname(full))
  const realFile = resolve(realDir, full.split(sep).at(-1))
  const realRel = relative(repoRoot, realFile)
  if (!realRel || (!isAbsolute(realRel) && realRel !== '..' && !realRel.startsWith('..'+sep))) throw invalid()
  const handle = await fs.open(realFile, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size <= 0 || stat.size > maxConfigBytes || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()) throw invalid()
    const buffer = Buffer.alloc(maxConfigBytes + 1)
    let bytes=0
    while(bytes<buffer.length){
      const part=await handle.read(buffer,bytes,buffer.length-bytes,null)
      if(!part.bytesRead)break
      bytes+=part.bytesRead
    }
    if(bytes===0||bytes>maxConfigBytes)throw invalid()
    try { return validateSellerHttpConfig(JSON.parse(buffer.subarray(0,bytes).toString('utf8'))) }
    finally { buffer.fill(0) }
  } finally { await handle.close() }
}

async function responseJson(response, limit) {
  if (!response.body) throw new Error('invalid_response')
  const reader=response.body.getReader()
  const chunks=[]
  let count=0
  try {
    for (;;) {
      const {done,value}=await reader.read()
      if (done) break
      count += value.byteLength
      if(count>limit){await reader.cancel();throw new Error('response_too_large')}
      chunks.push(value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } finally { reader.releaseLock() }
}
function bindingFor(cookie) {
  return createHash('sha256').update('koshop-seller-view-v1:').update(cookie.slice(cookiePrefix.length)).digest('hex')
}
function validEnvelope(body,kind) {
  if (!body || typeof body!=='object'||Array.isArray(body)||body.ok!==true) return false
  if(kind==='auth')return typeof body.sessionBinding==='string'&&/^[0-9a-f]{64}$/.test(body.sessionBinding)
    && body.user&&typeof body.user==='object'&&!Array.isArray(body.user)&&typeof body.user.username==='string'&&Boolean(body.user.username.trim())
  if(kind==='unread')return Number.isSafeInteger(body.count)&&body.count>=0
  // A fast HTTP 200 that the actual client rejects is not a successful
  // conversation poll. Reuse its exact production snapshot/metadata gate
  // (including ID alias/duplicate checks and optional field types).
  return validateLiveConversationPage(body,{pageSize:100,poll:true})!==null
}
async function request(config,cookie,kind,fetcher,clock,verify) {
  const started=clock()
  const signal=AbortSignal.timeout(config.timeoutMs)
  const route=kind==='auth'?'/api/koshop-seller/auth/me':endpoints[kind]
  const headers={accept:'application/json',cookie}
  if(kind!=='auth')headers['x-koshop-seller-session-binding']=bindingFor(cookie)
  let error=null
  try {
    const response=await fetcher(new URL(route,config.origin),{method:'GET',headers,signal,redirect:'error'})
    if(!response.ok){
      await response.body?.cancel().catch(()=>{})
      error='http_'+response.status
    } else {
      const raw=await responseJson(response,kind==='auth'?32768:maxBodyBytes)
      if(!validEnvelope(raw,kind)||(kind==='auth'&&raw.sessionBinding!==bindingFor(cookie)))error='invalid_response'
      else if(kind!=='auth' && verify && verify({cookie,kind,body:raw})!==true)error='semantic_mismatch'
    }
  } catch (e) {
    error=signal.aborted?'timeout':e?.message==='response_too_large'?'response_too_large':
      e instanceof SyntaxError||e?.message==='invalid_response'?'invalid_response':'network_or_redirect'
  }
  return {elapsedMs: Math.max(0,clock()-started), error}
}
function stats(records) {
  const values=records.filter(x=>!x.error).map(x=>x.elapsedMs).sort((a,b)=>a-b)
  const percentile=p=>values.length?Math.round(values[Math.ceil(values.length*p)-1]*1000)/1000:null
  const errors={}
  for(const record of records)if(record.error)errors[record.error]=(errors[record.error]||0)+1
  return {attempted:records.length,succeeded:values.length,errors,p50Ms:percentile(.5),p95Ms:percentile(.95),p99Ms:percentile(.99)}
}
export async function runSellerHttpBenchmark(config,{fetcher=fetch, clock=()=>performance.now(), sleep=delay,verify}={}) {
  // No login, write, order, send or read-cursor mutation is performed. Existing
  // authenticated session TTL may refresh as in a normal read-only poll.
  const startedAt=new Date().toISOString()
  const preflight=await Promise.all(config.cookies.map(cookie=>request(config,cookie,'auth',fetcher,clock)))
  const report={
    schema:'koshop-seller-http-benchmark-v1',
    operatorDeclaredSourceCommit:config.operatorDeclaredSourceCommit,
    startedAt, sessions:sessionCount, iterations:config.iterations,
    pairedPolls:config.pairedPolls===true, intervalMs:config.intervalMs, timeoutMs:config.timeoutMs, p95BudgetMs:budgetMs,
    authPreflight:stats(preflight), scenarios:[], completed:false, passed:false,
    limitations:['HTTP timings only; separately collect server SQL counts, cache refreshes, lock waits and database/runtime evidence.','No conversation data, session identifiers or credentials are included.'],
  }
  if(preflight.some(x=>x.error))return report
  for(const clients of [8,16]){
    const records={unread:[],conversations:[]}
    const selected=config.cookies.slice(0,clients)
    let interrupted=false
    for(let round=0;round<config.iterations;round++){
      const started=clock()
      const groups=config.pairedPolls?[['unread','conversations']]:[['unread'],['conversations']]
      for(const kinds of groups){
        const batches=await Promise.all(kinds.map(kind=>Promise.all(selected.map(cookie=>request(config,cookie,kind,fetcher,clock,verify)))))
        for(let i=0;i<kinds.length;i++)records[kinds[i]].push(...batches[i])
        if(batches.some(batch=>batch.some(x=>x.error))){interrupted=true;break}
      }
      if(interrupted)break
      if(round+1<config.iterations)await sleep(Math.max(0,config.intervalMs-(clock()-started)))
    }
    const unread=stats(records.unread),conversations=stats(records.conversations)
    report.scenarios.push({clients,unread,conversations,completed:!interrupted,
      passed:!interrupted&&unread.p95Ms<=budgetMs&&conversations.p95Ms<=budgetMs})
    if(interrupted)return report
  }
  report.completed=true
  report.passed=report.scenarios.every(x=>x.passed)
  return report
}
async function main() {
  const args=process.argv.slice(2)
  if(args.length!==3||args[0]!=='--execute-authorized-test'||args[1]!=='--private-config') {
    console.error('Usage: node scripts/benchmark-seller-http.mjs --execute-authorized-test --private-config /private/test-config.json')
    process.exitCode=2; return
  }
  try {
    const config=await readPrivateSellerHttpConfig(args[2])
    const report=await runSellerHttpBenchmark(config)
    console.log(JSON.stringify(report,null,2))
    if(!report.passed)process.exitCode=1
  } catch {
    // Deliberately never print exception messages, paths, raw URLs or secrets.
    console.error('Seller HTTP benchmark could not start; check authorized private configuration and runtime.')
    process.exitCode=2
  }
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main()

