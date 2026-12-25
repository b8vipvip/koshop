#!/usr/bin/env node
import http from 'node:http'
import {randomUUID} from 'node:crypto'
import {spawn,execFile} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {validateSellerHttpConfig,runSellerHttpBenchmark} from './benchmark-seller-http.mjs'

const exec=promisify(execFile)
const serverPathDefault=fileURLToPath(new URL('../apps/koshop-seller-console/server/server.mjs',import.meta.url))
const phpPath=fileURLToPath(new URL('./benchmark-seller-bff-http.php',import.meta.url))
const fixtureDsn='mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4'
const unreadPath='/index.php/site_admin/koshopchat/api/(action)/unread'
const listPath='/index.php/site_admin/koshopchat/api/(action)/conversations'
const json=(res,status,body)=>{if(!res.destroyed){res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body))}}
const p95=values=>values.length?Number([...values].sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1].toFixed(3)):null
function validOperators(operators) {
  if(!operators||Object.keys(operators).length!==16)throw Error('Invalid synthetic expected data')
  for(let i=1;i<=16;i++){
    const e=operators[i]
    if(!e||!Number.isSafeInteger(e.count)||e.count<0||!Array.isArray(e.ids)||e.ids.length>100||new Set(e.ids).size!==e.ids.length||
        e.ids.some(x=>!Number.isSafeInteger(x)||x<=0))throw Error('Invalid synthetic expected data')
  }
}

export async function runSellerBffSqlHttpFixture({expected,worker,serverPath=serverPathDefault,sleep,intervalMs=2500,iterations=2,sourceCommit='0'.repeat(40)}) {
  validOperators(expected.operators)
  const dir=await mkdtemp(join(tmpdir(),'koshop-bff-paired-'))
  const ids=Array.from({length:16},()=>randomUUID())
  const tokens=Array.from({length:16},()=>randomUUID())
  const names=ids.map((_,i)=>'fixture-seller-'+(i+1))
  const cookies=ids.map(id=>'koshop_seller_session='+id)
  const counts={authority:0,unread:0,conversations:0,invalid:0}
  const samples={unread:[],conversations:[]}
  let active=0,maxActive=0,child,childClosed,upstream
  const now=Math.floor(Date.now()/1000)
  const sessions=Object.fromEntries(ids.map((id,i)=>[id,{username:names[i],dujiaoToken:tokens[i],lhcOperatorId:i+1,createdAt:now,updatedAt:now,expiresAt:now+604800}]))
  const lhcToken=randomUUID()
  try {
    const sessionFile=join(dir,'sessions.json')
    await writeFile(sessionFile,JSON.stringify(sessions),{mode:0o600})
    upstream=http.createServer(async(req,res)=>{
      try{
        const path=new URL(req.url,'http://127.0.0.1')
        if(req.method!=='GET')throw Error('Unexpected method')
        if(path.pathname==='/api/v1/admin/session-authority'){
          const index=tokens.findIndex(t=>req.headers.authorization==='Bearer '+t)
          if(index<0||path.search)throw Error('Unexpected authority request')
          counts.authority++
          return json(res,200,{status_code:0,data:{username:names[index],admin_id:String(index+1)}})
        }
        const kind=path.pathname===unreadPath?'unread':path.pathname===listPath?'conversations':null
        const operator=Number(req.headers['x-koshop-operator-id'])
        if(!kind||!Number.isSafeInteger(operator)||operator<1||operator>16||
            String(operator)!==req.headers['x-koshop-operator-id']||req.headers.authorization!=='Bearer '+lhcToken)
          throw Error('Unexpected LHC request')
        if(kind==='conversations'&&path.search!=='?page=1&pageSize=100&tab=reception&filter=online&poll=1'||kind==='unread'&&path.search)
          throw Error('Unexpected poll query')
        counts[kind]++;active++;maxActive=Math.max(maxActive,active)
        try {
          const result=await worker(kind,operator)
          if(!result||!Number.isFinite(result.sqlMs)||result.sqlMs<0)throw Error('Invalid worker measurement')
          samples[kind].push(result.sqlMs);return json(res,200,result.body)
        } finally {active--}
      } catch {counts.invalid++;return json(res,502,{ok:false})}
    })
    upstream.listen(0,'127.0.0.1');await once(upstream,'listening')
    const origin='http://127.0.0.1:'+upstream.address().port
    child=spawn(process.execPath,[serverPath],{env:{
      HOST:'127.0.0.1',PORT:'0',DUJIAO_API_BASE:origin,LHC_API_BASE:origin,LHC_API_TOKEN:lhcToken,
      SELLER_SESSION_FILE:sessionFile,KOSHOP_SELLER_OPERATOR_MAP:JSON.stringify(Object.fromEntries(names.map((name,i)=>[name,i+1]))),
    },stdio:['ignore','pipe','pipe']})
    // Collect only bounded startup status; never echo child logs or fixture identifiers.
    childClosed=new Promise(resolve=>child.once('close',resolve))
    const port=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>finish(Error('BFF startup timeout')),10000)
      let output=''
      function finish(error,value){
        clearTimeout(timer);child.stdout.off('data',read);child.off('error',onError);child.off('close',onClose)
        if(error)reject(error);else resolve(value)
      }
      function read(chunk){
        output+=chunk
        const match=output.match(/Koshop seller BFF listening on http:\/\/127\.0\.0\.1:(\d+)/)
        if(match)finish(null,Number(match[1]))
        else if(output.length>32768)finish(Error('BFF startup output limit'))
      }
      const onError=()=>finish(Error('BFF spawn failed')),onClose=()=>finish(Error('BFF startup exited'))
      child.stdout.on('data',read);child.once('error',onError);child.once('close',onClose)
      child.stderr.resume()
    })
    child.stdout.resume()
    const config=validateSellerHttpConfig({baseUrl:'http://127.0.0.1:'+port,sourceCommit,
      sessionCookies:cookies,iterations,intervalMs,timeoutMs:7000,pairedPolls:true})
    const report=await runSellerHttpBenchmark(config,{...(sleep?{sleep}:{}),verify({cookie,kind,body}){
      const match=expected.operators[cookies.indexOf(cookie)+1]
      if(!match)return false
      return kind==='unread'?body.count===match.count:
        body.items.length===match.ids.length&&body.items.every((item,i)=>String(item.id)===String(match.ids[i]))
    }})
    const requested=(8+16)*iterations
    const parity=report.completed&&counts.authority===requested*4&&counts.unread===requested&&counts.conversations===requested&&counts.invalid===0&&
      samples.unread.length===requested&&samples.conversations.length===requested
    return {scope:'isolated actual Node BFF / HTTP + synthetic identity and LHC adapter; no production acceptance',
      datasetChats:expected.datasetChats,report,counts,maxActive,sqlP95Ms:{unread:p95(samples.unread),conversations:p95(samples.conversations)},
      passed:report.passed&&parity}
  } finally {
    if(child){child.kill();await childClosed}
    if(upstream){upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve))}
    await rm(dir,{recursive:true,force:true})
  }
}
async function phpWorker(args){
  const {stdout}=await exec('php',[phpPath,...args],{env:{
    PATH:process.env.PATH,KOSHOP_BENCH_HTTP_FIXTURE:'1',KOSHOP_BENCH_DSN:fixtureDsn,
    KOSHOP_BENCH_USER:process.env.KOSHOP_BENCH_USER,KOSHOP_BENCH_PASSWORD:process.env.KOSHOP_BENCH_PASSWORD,
  },timeout:args[0]==='prepare'?120000:15000,maxBuffer:256*1024})
  return JSON.parse(stdout)
}
async function main(){
  if(process.argv.length!==3||process.argv[2]!=='--isolated-ci-fixture'||process.env.KOSHOP_BENCH_DSN!==fixtureDsn||process.env.KOSHOP_BENCH_HTTP_FIXTURE!=='1'){
    console.error('Only the explicitly enabled disposable CI fixture is supported');process.exitCode=2;return
  }
  try{
    const expected=await phpWorker(['prepare'])
    const result=await runSellerBffSqlHttpFixture({expected,worker:(kind,id)=>phpWorker([kind,String(id)]),sourceCommit:process.env.GITHUB_SHA})
    console.log(JSON.stringify(result,null,2));if(!result.passed)process.exitCode=1
  }catch{console.error('Isolated BFF SQL fixture failed (no request data logged)');process.exitCode=1}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main()
