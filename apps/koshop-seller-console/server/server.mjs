import http from 'node:http';
import { URL } from 'node:url';
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID, timingSafeEqual, createHash } from 'node:crypto';
import { createJsonFileStore } from './json-file-store.mjs';
import { createLoginRateLimiter, resolveLoginClientIp } from './login-rate-limit.mjs';
import { createQuickRepliesStore } from './quick-replies-store.mjs';
import { QUICK_REPLIES_IMPORT_MAX_BYTES } from './quick-replies-contract.mjs';
import { createRequestBufferBudget, readBodyWithBudget, readJsonLimited } from './request-body.mjs';
import { fetchWithTimeout, readJsonWithTimeout, readTextWithTimeout, nativeDujiaoIdReviver } from './upstream-request.mjs';
import { findOwnedOrder, filterOwnedOrders, verifiedOrderScope, sameVerifiedOrderScope } from './chat-card-policy.mjs';
import { buildVerifiedSellerCatalogCard, sellerCatalogId, sellerProductPickerItem } from './seller-product-card.mjs';
import { buildVerifiedSellerOrderCard, sellerOrderLookupId, sellerOrderPickerItem } from './seller-order-card.mjs';
import { checkLhcApiToken } from './lhc-health.mjs';
import { createLhcOperatorMap, resolveLhcOperatorId } from './lhc-operator-map.mjs';
import { mapDujiaoResponseStatus, mapUpstreamHttpStatus, safeUpstreamErrorMessage } from './upstream-status.mjs';
import { normalizeDashboard,normalizeProduct,normalizeOrder,normalizeFinanceItem,summarizeFinancePage,normalizeVerifiedSellerPage,verifiedSellerDetail,listOf,unwrap,safeSettings } from './dujiao-adapter.mjs';
const env=process.env,host=env.HOST||'127.0.0.1',port=Number(env.PORT||18100),base=env.DUJIAO_API_BASE||'',lhc={base:env.LHC_API_BASE,token:env.LHC_API_TOKEN},healthToken=String(env.SELLER_BFF_HEALTH_TOKEN||''),lhcOperatorMap=createLhcOperatorMap(env.KOSHOP_SELLER_OPERATOR_MAP||''),seller={name:env.SELLER_DISPLAY_NAME||'admin',avatar:env.SELLER_AVATAR_URL||''};
const boundedNumber=(value,fallback,min,max)=>{
  const clamp=n=>Math.min(max,Math.max(min,n))
  // Deployment intentionally writes blank optional environment entries.
  // Blank is absent, not numeric zero; invalid/fractional values use the
  // documented default, itself clamped to the current dependent bounds.
  const supplied=typeof value==='number'||typeof value==='string'&&/^[+-]?\d+$/.test(value.trim())
  const n=supplied?Number(value):NaN
  return clamp(Number.isSafeInteger(n)?n:fallback)
};
const lhcRequestTimeoutMs=boundedNumber(env.LHC_REQUEST_TIMEOUT_MS,15000,1000,300000),lhcUploadTimeoutMs=boundedNumber(env.LHC_UPLOAD_TIMEOUT_MS,65000,lhcRequestTimeoutMs,300000),lhcUploadMaxBytes=boundedNumber(env.LHC_UPLOAD_MAX_BYTES,54*1024*1024,1024,256*1024*1024),jsonBodyMaxBytes=boundedNumber(env.BFF_JSON_MAX_BYTES,1048576,1024,16*1024*1024);
const uploadBufferBudget=createRequestBufferBudget(boundedNumber(env.BFF_UPLOAD_BUFFER_BUDGET_BYTES,Math.min(512*1024*1024,lhcUploadMaxBytes*6),lhcUploadMaxBytes*2,1024*1024*1024));
const quickRepliesImportMaxBytes=boundedNumber(env.BFF_QUICK_REPLIES_IMPORT_MAX_BYTES,QUICK_REPLIES_IMPORT_MAX_BYTES,1024,QUICK_REPLIES_IMPORT_MAX_BYTES);
// Bound receipt of the entire client request separately from upstream I/O.
const bffInboundRequestTimeoutMs=boundedNumber(env.BFF_INBOUND_REQUEST_TIMEOUT_MS,120000,1000,300000);
const bffInboundHeadersTimeoutMs=boundedNumber(env.BFF_INBOUND_HEADERS_TIMEOUT_MS,15000,1000,bffInboundRequestTimeoutMs);
const bffInboundHttpOptions={requestTimeout:bffInboundRequestTimeoutMs,headersTimeout:bffInboundHeadersTimeoutMs,connectionsCheckingInterval:1000};
const upstreamResponseMaxBytes=Math.trunc(boundedNumber(env.SELLER_UPSTREAM_RESPONSE_MAX_BYTES,32*1024*1024,1024,128*1024*1024));
const sessionFile=env.SELLER_SESSION_FILE||'/var/lib/koshop-seller-bff/sessions.json',sessionTtl=boundedNumber(env.SELLER_SESSION_TTL_SECONDS,604800,60,2592000),cookieName='koshop_seller_session',sessionStore=createJsonFileStore(sessionFile,{fileMode:0o600,directoryMode:0o700}),loginRateLimitStore=createJsonFileStore(env.SELLER_LOGIN_RATE_LIMIT_FILE||`${dirname(sessionFile)}/login-attempts.json`,{fileMode:0o600,directoryMode:0o700}),loginRateLimiter=createLoginRateLimiter({store:loginRateLimitStore,maxAttempts:boundedNumber(env.SELLER_LOGIN_MAX_ATTEMPTS,8,3,20),windowSeconds:boundedNumber(env.SELLER_LOGIN_WINDOW_SECONDS,900,60,3600),blockSeconds:boundedNumber(env.SELLER_LOGIN_BLOCK_SECONDS,900,60,86400)});let sessions=Object.create(null);
const paths={login:'/api/v1/admin/login',sessionAuthority:'/api/v1/admin/session-authority',dashboard:env.DUJIAO_DASHBOARD_PATH||'/api/v1/admin/dashboard/overview',products:env.DUJIAO_PRODUCTS_PATH||'/api/v1/admin/products',productDetail:env.DUJIAO_PRODUCT_DETAIL_PATH||'/api/v1/admin/products/:id',orders:env.DUJIAO_ORDERS_PATH||'/api/v1/admin/orders',orderDetail:env.DUJIAO_ORDER_DETAIL_PATH||'/api/v1/admin/orders/:id',finance:env.DUJIAO_FINANCE_PATH||'/api/v1/admin/payments',settings:env.DUJIAO_SETTINGS_PATH||'/api/v1/admin/settings'};
const json=(r,s,b,h={})=>{if(r.destroyed||r.writableEnded)return;r.writeHead(s,{'content-type':'application/json; charset=utf-8','cache-control':'no-store',...h});r.end(JSON.stringify(b))},body=async(q,limit=jsonBodyMaxBytes)=>readJsonLimited(q,limit,Number(q.headers['content-length']||0));
// A failed durable write must not make a revoked in-memory session look
// successfully logged out on retry while the old record remains on disk.
const pendingSessionRevocations=new Map();
const pendingSessionRefreshes=new Map();
// An expired cookie normally never reaches the server again. Prune abandoned
// records on every existing durable write (no background timer or extra I/O).
// Use the same revocation acknowledgement path; a failed write must not
// resurrect a pruned identity in the running process or claim durability.
function pruneExpiredSellerSessions(now){
  for(const [id,s] of Object.entries(sessions)){
    if(!validSellerSession(s,now)){
      delete sessions[id];
      pendingSessionRevocations.set(id,Symbol());
    }
  }
}
async function saveSessions(){
  pruneExpiredSellerSessions(Math.floor(Date.now()/1000));
  const revocations=[...pendingSessionRevocations];
  try{await sessionStore.write(sessions)}
  catch(error){throw Object.assign(Error('会话状态保存失败，请稍后重试'),{status:503,cause:error})}
  // Only acknowledge revocations included in this successfully saved snapshot.
  for(const [id,marker] of revocations){
    if(pendingSessionRevocations.get(id)===marker&&!Object.hasOwn(sessions,id))pendingSessionRevocations.delete(id)
  }
}
async function revokeSession(id,expected){
  if(!id)return;
  if(Object.hasOwn(sessions,id)){
    if(expected!==undefined&&sessions[id]!==expected)return;
    delete sessions[id];
    pendingSessionRevocations.set(id,Symbol());
  }
  if(pendingSessionRevocations.has(id))await saveSessions();
}
// Session IDs are issued by randomUUID(). Never treat inherited object
// properties or malformed persisted records as authenticated sessions.
const validSellerSessionId=id=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id);
const validSellerToken=token=>typeof token==='string'&&token.length>0&&!/\s/.test(token);
function validSellerSession(s,now){
  return s!==null&&typeof s==='object'&&!Array.isArray(s)&&typeof s.username==='string'&&s.username.trim()!==''&&validSellerToken(s.dujiaoToken)&&Number.isFinite(Number(s.expiresAt))&&Number(s.expiresAt)>now;
}
async function loadSessions(){
  const stored=await sessionStore.read({});
  const now=Math.floor(Date.now()/1000);
  sessions=Object.create(null);
  if(stored&&typeof stored==='object'&&!Array.isArray(stored)){
    for(const [id,s] of Object.entries(stored))if(validSellerSessionId(id)&&validSellerSession(s,now))sessions[id]=s;
  }
  await saveSessions();
}
function sellerSessionCookie(req){
  const raw=req.headers.cookie;
  if(typeof raw!=='string')return null;
  let id=null,seen=false;
  for(const part of raw.split(';')){
    const separator=part.indexOf('=');
    if(separator<0||part.slice(0,separator).trim()!==cookieName)continue;
    if(seen)return null;
    seen=true;
    try{id=decodeURIComponent(part.slice(separator+1).trim())}catch{return null}
  }
  return validSellerSessionId(id)?id:null;
}
// A non-credential identifier of the cookie session the caller's view was
// verified against. The cookie remains the sole authentication credential.
function sellerSessionBinding(id){
  return createHash('sha256').update('koshop-seller-view-v1:').update(id).digest('hex')
}
function assertSellerSessionBinding(req,id){
  const supplied=req.headers?.['x-koshop-seller-session-binding'];
  if(supplied===undefined)return; // existing clients can migrate without breaking
  if(!validSellerSessionId(id)||typeof supplied!=='string'||supplied!==sellerSessionBinding(id)){
    throw Object.assign(Error('卖家会话已变更，请重新验证'),{status:409,code:'SELLER_SESSION_CHANGED'})
  }
}
function isCurrentSellerSession(found){
  return Boolean(found&&Object.hasOwn(sessions,found.id)&&sessions[found.id]===found.session&&validSellerSession(found.session,Math.floor(Date.now()/1000)));
}
async function refreshSellerSessionIfNeeded(id,s,now){
  const pending=pendingSessionRefreshes.get(id);
  if(pending?.session===s){await pending.promise;return}
  const refreshWindow=Math.min(60,Math.max(1,Math.floor(sessionTtl/10)));
  if(Number(s.expiresAt)-now>=sessionTtl-refreshWindow)return;
  const oldUpdated=s.updatedAt,oldExpiry=s.expiresAt;
  const marker={session:s,promise:null};
  pendingSessionRefreshes.set(id,marker);
  marker.promise=(async()=>{
    s.updatedAt=now;s.expiresAt=now+sessionTtl;
    try{await saveSessions()}
    catch(error){
      // A failed write may have replaced the file before failing to flush it.
      // Restore the previous in-memory expiry and best-effort persist that
      // correction. Never recreate a concurrently revoked/replaced session.
      if(Object.hasOwn(sessions,id)&&sessions[id]===s){
        s.updatedAt=oldUpdated;s.expiresAt=oldExpiry;
        try{await saveSessions()}catch{/* Subsequent refresh still needs durable success. */}
      }
      throw error;
    }finally{
      if(pendingSessionRefreshes.get(id)===marker)pendingSessionRefreshes.delete(id);
    }
  })();
  await marker.promise;
}
async function currentSession(req){
  const id=sellerSessionCookie(req),now=Math.floor(Date.now()/1000);
  if(!id||!Object.hasOwn(sessions,id))return null;
  const s=sessions[id];
  if(!validSellerSession(s,now)){await revokeSession(id,s);return null}
  await refreshSellerSessionIfNeeded(id,s,now);
  const found={id,session:s};
  // The persistence await above can race with logout. Never return a
  // session removed/replaced in memory while its refresh was being saved.
  return isCurrentSellerSession(found)?found:null;
}
const secure=req=>req.headers['x-forwarded-proto']==='https'||req.socket.encrypted;
// SameSite=Lax does not protect a seller from another origin on the same site.
// The deployed proxy preserves Host and forwards the public TLS scheme.
function sellerMutationOriginAllowed(req){
  if(['GET','HEAD','OPTIONS'].includes(req.method))return true;
  const site=req.headers['sec-fetch-site'];
  if(site!==undefined&&!['same-origin','none'].includes(site))return false;
  const origin=req.headers.origin;
  // Preserve explicitly authenticated non-browser API clients which send no Origin.
  if(origin===undefined)return true;
  if(typeof origin!=='string'||origin==='null'||typeof req.headers.host!=='string')return false;
  try{
    const expected=new URL(`${secure(req)?'https':'http'}://${req.headers.host}`);
    if(expected.username||expected.password||expected.pathname!=='/'||expected.search||expected.hash)return false;
    return origin===expected.origin;
  }catch{return false}
}
const setCookie=(req,id,maxAge=sessionTtl)=>`${cookieName}=${encodeURIComponent(id)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure(req)?'; Secure':''}`;
const tokenFrom=data=>data?.data?.token||data?.data?.access_token||data?.token||data?.access_token;
const hasTotp=data=>Boolean(data?.requires_totp||data?.data?.requires_totp||data?.captcha_required||data?.data?.captcha_required||data?.requires_captcha||data?.data?.requires_captcha);
function mappedLhcOperatorId(username){return resolveLhcOperatorId(lhcOperatorMap,username)}
function boundSellerLhcOperatorId(session){
  // A config change must not grant an existing session a different operator.
  const bound=session?.lhcOperatorId;
  return Number.isSafeInteger(bound)&&bound>0&&bound===mappedLhcOperatorId(session.username)?bound:null
}
async function adminLogin(username,password){
  if(!base)throw Object.assign(Error('Dujiao API 地址未配置'),{status:503});
  const r=await fetchWithTimeout(fetch,new URL(paths.login,base),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username,password})},10000);
  if(r.status===401||r.status===403){
    try{void r.body?.cancel().catch(()=>{})}catch{}
    throw Object.assign(Error('用户名或密码错误'),{status:401})
  }
  const data=await readJsonWithTimeout(r,null,upstreamResponseMaxBytes);
  if(!r.ok){const status=mapUpstreamHttpStatus(r.status);throw Object.assign(Error(safeUpstreamErrorMessage(status,data,'Dujiao Admin 登录服务暂不可用')),{status})}
  if(!data||typeof data!=='object'||Array.isArray(data)||!Object.hasOwn(data,'status_code'))throw Object.assign(Error('Dujiao Admin 登录响应格式无效'),{status:502});
  if(hasTotp(data))throw Object.assign(Error('当前 Dujiao Admin 登录需要二次验证，暂不支持自动登录'),{status:422});
  const value=data.status_code;
  const valid=(typeof value==='number'&&Number.isSafeInteger(value))||(typeof value==='string'&&/^(0|[1-9][0-9]*)$/.test(value)&&Number.isSafeInteger(Number(value)));
  if(!valid)throw Object.assign(Error('Dujiao Admin 登录响应格式无效'),{status:502});
  const code=Number(value);
  if(code!==0){const status=mapDujiaoResponseStatus(r.status,code);throw Object.assign(Error(safeUpstreamErrorMessage(status,data,'Dujiao Admin 登录失败')),{status})}
  // The supported Go login success contract places the token under data.
  const payload=data.data;
  const t=payload&&typeof payload==='object'&&!Array.isArray(payload)?tokenFrom({data:payload}):null;
  if(!validSellerToken(t))throw Object.assign(Error('Dujiao Admin 登录响应缺少有效令牌'),{status:502});
  if(Object.hasOwn(payload,'user')){
    const authenticated=payload.user;
    if(!authenticated||typeof authenticated!=='object'||Array.isArray(authenticated)||authenticated.username!==username)throw Object.assign(Error('Dujiao Admin 登录账户身份不一致'),{status:502})
  }
  return t
}
async function auth(req){if(req.headers?.['x-koshop-seller-session-binding']!==undefined)assertSellerSessionBinding(req,sellerSessionCookie(req));const found=await currentSession(req);if(isCurrentSellerSession(found))return{...found,token:found.session.dujiaoToken};throw Object.assign(Error('请先登录卖家后台'),{status:401})}
async function expire(req){
  const id=sellerSessionCookie(req);
  if(req.headers?.['x-koshop-seller-session-binding']!==undefined)assertSellerSessionBinding(req,id);
  await revokeSession(id)
}
async function dujiao(req,path,{method='GET',query,body:payload,preserveNativeIds=false,timeoutMs=10000}={}){
  if(!base)throw Object.assign(Error('Dujiao API 地址未配置'),{status:503});
  // Use the session already bound to a conversation request, when present.
  const a=req.koshopSellerSession||await auth(req),u=new URL(path,base.endsWith('/')?base:`${base}/`);
  query?.forEach((v,k)=>{if(v!=='')u.searchParams.set(k,v)});
  if(!isCurrentSellerSession(a))throw Object.assign(Error('登录已过期，请重新登录'),{status:401});
  // Only reads initiated by an HTTP GET can be cancelled when the browser leaves.
  // Card/product mutations may perform preparatory GETs; preserve their lifecycle.
  const readSignal=method==='GET'&&req.method==='GET'?req.koshopReadAbort:undefined;
  const r=await fetchWithTimeout(fetch,u,{method,...(readSignal?{signal:readSignal}:{}),headers:{accept:'application/json',authorization:`Bearer ${a.token}`,...(payload?{'content-type':'application/json'}:{})},body:payload?JSON.stringify(payload):undefined},timeoutMs);
  // An explicit upstream HTTP 401 already proves credential rejection.
  // Revoking the exact captured session must not depend on decoding a
  // potentially stalled/oversized error body. Business-only 401 below
  // still requires the verified envelope.
  if(r.status===401){
    try{void r.body?.cancel().catch(()=>{})}catch{}
    await revokeSession(a.id,a.session);
    throw Object.assign(Error('登录已过期，请重新登录'),{status:401})
  }
  if(method==='GET'&&req.method==='GET'&&[403,404].includes(r.status)){
    try{void r.body?.cancel().catch(()=>{})}catch{}
    if(!isCurrentSellerSession(a))throw Object.assign(Error('登录已过期，请重新登录'),{status:401});
    const status=mapUpstreamHttpStatus(r.status);
    throw Object.assign(Error(safeUpstreamErrorMessage(status,null,'Dujiao Admin 接口暂不可用')),{status})
  }
  const data=await readJsonWithTimeout(r,null,upstreamResponseMaxBytes,preserveNativeIds?nativeDujiaoIdReviver:undefined);
  const value=data?.status_code;
  const validStatus=(typeof value==='number'&&Number.isSafeInteger(value))||(typeof value==='string'&&/^(0|[1-9][0-9]*)$/.test(value)&&Number.isSafeInteger(Number(value)));
  const validEnvelope=Boolean(data&&typeof data==='object'&&!Array.isArray(data)&&Object.hasOwn(data,'status_code')&&validStatus);
  const business=validEnvelope?Number(value):null;
  if(business===401){
    // Invalidate only the exact session that authorized this request.
    await revokeSession(a.id,a.session)
    throw Object.assign(Error('登录已过期，请重新登录'),{status:401})
  }
  // Reads must not expose data after logout or expiry. An already-dispatched
  // mutation must retain its actual upstream outcome to avoid false retries.
  if(method==='GET'&&!isCurrentSellerSession(a))throw Object.assign(Error('登录已过期，请重新登录'),{status:401});
  if(!r.ok){const status=mapUpstreamHttpStatus(r.status);throw Object.assign(Error(safeUpstreamErrorMessage(status,data,'Dujiao Admin 接口暂不可用')),{status})}
  // Dujiao's Go response contract always includes a business status. HTTP
  // 200 alone cannot confirm a write succeeded (or even a valid API reply).
  if(!validEnvelope||(business===0&&!Object.hasOwn(data,'data')))throw Object.assign(Error('Dujiao Admin 响应格式无效'),{status:502});
  if(business!==0){const status=mapDujiaoResponseStatus(r.status,business);throw Object.assign(Error(safeUpstreamErrorMessage(status,data,'Dujiao Admin 接口暂不可用')),{status})}
  return data
}
const fail=(r,e)=>json(r,e.status||502,{ok:false,message:e.message||'Dujiao Admin 接口暂不可用'},{...(e.closeConnection===true?{'connection':'close'}:{}),...(e.code==='SELLER_SESSION_CHANGED'?{'x-koshop-seller-session-changed':'1'}:{}),...(e.code==='SELLER_PENDING_SCOPE_CHANGED'?{'x-koshop-seller-pending-scope-changed':'1'}:{})}),query=u=>{const q=new URLSearchParams(u.search);for(const[a,b]of[['pageSize','page_size'],['keyword','search'],['dateStart','start_date'],['dateEnd','end_date']])if(q.has(a)){q.set(b,q.get(a));q.delete(a)}return q};
async function sellerApi(req,res,u){const p=u.pathname;try{if(req.method==='POST'&&p==='/api/koshop-seller/auth/login'){const b=await body(req);if(typeof b.username!=='string'||!b.username.trim()||typeof b.password!=='string'||!b.password)return json(res,422,{ok:false,message:'请输入用户名和密码'});const username=b.username.trim(),ip=resolveLoginClientIp(req.headers,req.socket.remoteAddress,env.SELLER_LOGIN_TRUSTED_PROXY_IPS),limit=await loginRateLimiter.consume(ip,username);if(!limit.allowed)return json(res,429,{ok:false,message:'登录尝试次数过多，请稍后再试'},{'retry-after':String(limit.retryAfter)});let t;try{t=await adminLogin(username,b.password)}catch(e){if(e?.status===401||e?.status===403)return json(res,401,{ok:false,message:'用户名或密码错误'});throw e}await loginRateLimiter.clearAccount(username);const id=randomUUID(),now=Math.floor(Date.now()/1000);const issuedSession={username,dujiaoToken:t,lhcOperatorId:mappedLhcOperatorId(username),createdAt:now,updatedAt:now,expiresAt:now+sessionTtl};sessions[id]=issuedSession;try{await saveSessions()}catch(error){/* No cookie was issued; discard the unreachable session, including any uncertain on-disk write. */try{await revokeSession(id,issuedSession)}catch{/* Retain the pending revocation until a later durable write. */}throw error}return json(res,200,{ok:true,user:{username},sessionBinding:sellerSessionBinding(id)},{'set-cookie':setCookie(req,id)})}if(req.method==='GET'&&p==='/api/koshop-seller/auth/me'){const a=await currentSession(req);return isCurrentSellerSession(a)?json(res,200,{ok:true,user:{username:a.session.username},sessionBinding:sellerSessionBinding(a.id)}):json(res,401,{ok:false,message:'未登录'})}if(req.method==='POST'&&p==='/api/koshop-seller/auth/logout'){await expire(req);return json(res,200,{ok:true},req.headers['x-koshop-seller-session-binding']===undefined?{'set-cookie':setCookie(req,'',0)}:{})}if(req.method==='GET'&&p==='/api/koshop-seller/health'){if(u.searchParams.get('deep')!=='1')return json(res,200,{ok:true,service:'koshop-seller-bff',integrations:{dujiao:{configured:Boolean(base)},lhc:{configured:Boolean(lhc.base)}}});const supplied=Buffer.from(String(req.headers['x-koshop-health-token']||'')),expected=Buffer.from(healthToken);if(!expected.length||supplied.length!==expected.length||!timingSafeEqual(supplied,expected))return json(res,401,{ok:false,message:'深度健康检查未授权'});let stateWritable=false;const probe=`${dirname(sessionFile)}/.seller-bff-health-${randomUUID()}`;try{await fs.writeFile(probe,'ok',{flag:'wx',mode:0o600});await fs.unlink(probe);stateWritable=true}catch(e){try{await fs.unlink(probe)}catch{}stateWritable=false}let dujiaoCheck={configured:Boolean(base),reachable:false,status:503};if(base){try{const response=await fetchWithTimeout(fetch,new URL('/health',base),{headers:{accept:'application/json'}},5000);const data=await readJsonWithTimeout(response,null,upstreamResponseMaxBytes);dujiaoCheck={configured:true,reachable:Boolean(response.ok&&data?.status==='ok'),status:response.status}}catch(e){dujiaoCheck={configured:true,reachable:false,status:Number(e?.status)||502}}}const lhcCheck=await checkLhcApiToken(fetch,lhc.base,lhc.token,5000,upstreamResponseMaxBytes);const ok=stateWritable&&dujiaoCheck.reachable&&lhcCheck.authenticated;const status=ok?200:(lhcCheck.status===504||dujiaoCheck.status===504?504:503);return json(res,status,{ok,service:'koshop-seller-bff',stateWritable,integrations:{dujiao:dujiaoCheck,lhc:lhcCheck},message:ok?'BFF state、Dujiao API 与 LHC API 均已就绪':'一个或多个后端依赖未就绪'})}if(req.method==='GET'&&p==='/api/koshop-seller/dashboard')return json(res,200,{ok:true,data:normalizeDashboard(await dujiao(req,paths.dashboard))});for(const type of['products','orders']){const m=p.match(new RegExp(`^/api/koshop-seller/${type}/([^/]+)$`));if(req.method==='GET'&&m){const requested=decodeURIComponent(m[1]);const raw=await dujiao(req,paths[type==='products'?'productDetail':'orderDetail'].replace(':id',encodeURIComponent(requested)),{preserveNativeIds:true});const detail=verifiedSellerDetail(raw,requested);return json(res,200,{ok:true,data:type==='products'?normalizeProduct(detail):normalizeOrder(detail)})}if(req.method==='GET'&&p===`/api/koshop-seller/${type}`){const raw=await dujiao(req,paths[type],{query:query(u),preserveNativeIds:true}),rows=listOf(raw);return json(res,200,{ok:true,items:rows.map(type==='products'?normalizeProduct:normalizeOrder),pagination:normalizeVerifiedSellerPage(raw,rows.length)})}}const sm=p.match(/^\/api\/koshop-seller\/products\/([^/]+)\/status$/);if(req.method==='POST'&&sm){const b=await body(req);if(!['on_sale','off_sale'].includes(b.status))return json(res,422,{ok:false,message:'状态无效'});await dujiao(req,paths.productDetail.replace(':id',encodeURIComponent(sm[1])),{method:'PATCH',body:{is_active:b.status==='on_sale'}});return json(res,200,{ok:true})}if(req.method==='GET'&&p==='/api/koshop-seller/finance'){const raw=await dujiao(req,paths.finance,{query:query(u)}),items=listOf(raw).map(normalizeFinanceItem);return json(res,200,{ok:true,summary:summarizeFinancePage(items),items,pagination:normalizeVerifiedSellerPage(raw,items.length)})}if(req.method==='GET'&&p==='/api/koshop-seller/settings')return json(res,200,{ok:true,data:{...safeSettings(await dujiao(req,paths.settings)),integrations:{dujiao:true,lhc:Boolean(lhc.base)}}});if(req.method==='POST'&&p==='/api/koshop-seller/settings')return json(res,405,{ok:false,message:'卖家后台暂不开放设置写入，避免暴露或覆盖敏感配置'});return false}catch(e){return fail(res,e)}}
// An authoritative read denial is available in HTTP headers. Waiting for
// an irrelevant, stalled upstream body can turn a 403/404 into a 504 and
// leave previously authorized conversation details visible in the UI.
function isDefinitiveLhcReadDenial(req,response,method='GET'){
  return req.method==='GET'&&method==='GET'&&!response.ok&&[401,403,404].includes(response.status)
}
function discardLhcDenialBody(response){void response.body?.cancel().catch(()=>{})}
const quickFile=env.QUICK_REPLIES_FILE||'/var/lib/koshop-seller-bff/quick-replies.json',quickReplies=createQuickRepliesStore(quickFile);async function getChatContext(req,id,projection='internal'){
  const expected=canonicalSellerChatId(id)
  if(!expected)throw Object.assign(Error('会话编号无效'),{status:422});
  if(req.koshopSellerSession&&!isCurrentSellerSession(req.koshopSellerSession))throw Object.assign(Error('登录已过期，请重新登录'),{status:401});
  if(!lhc.base)throw Object.assign(Error('尚未配置 LHC 服务端地址'),{status:503});
  const contextUrl=new URL(`/index.php/site_admin/koshopchat/api/(action)/conversation/(id)/${encodeURIComponent(id)}`,lhc.base);
  await verifyLiveSellerAuthority(req);
  if(!isCurrentSellerSession(req.koshopSellerSession))throw Object.assign(Error('登录已过期，请重新登录'),{status:401});
  const contextSignal=req.method==='GET'?req.koshopReadAbort:undefined;
  const response=await fetchWithTimeout(fetch,contextUrl,{...(contextSignal?{signal:contextSignal}:{}),headers:{...(lhc.token?{authorization:`Bearer ${lhc.token}`}:{}),'x-koshop-operator-id':String(req.koshopLhcOperatorId||'')}},lhcRequestTimeoutMs);
  if(isDefinitiveLhcReadDenial(req,response)){
    discardLhcDenialBody(response);
    if(req.koshopSellerSession&&!isCurrentSellerSession(req.koshopSellerSession))throw Object.assign(Error('登录已过期，请重新登录'),{status:401});
    const status=mapUpstreamHttpStatus(response.status);
    throw Object.assign(Error(safeUpstreamErrorMessage(status,null,'上游客服服务暂时不可用')),{status});
  }
  const data=await readJsonWithTimeout(response,null,upstreamResponseMaxBytes);
  if(!response.ok){
    const status=mapUpstreamHttpStatus(response.status);
    throw Object.assign(Error(safeUpstreamErrorMessage(status,data,'上游客服服务暂时不可用')),{status});
  }
  if(req.koshopSellerSession&&!isCurrentSellerSession(req.koshopSellerSession))throw Object.assign(Error('登录已过期，请重新登录'),{status:401});
  const conversation=data?.conversation,context=conversation?.context;
  if(data?.ok!==true||canonicalSellerChatId(conversation?.id)!==expected||!context||typeof context!=='object'||Array.isArray(context)&&context.length!==0){
    throw Object.assign(Error('上游客服会话响应与请求不匹配'),{status:502});
  }
  // The caller may have lost upstream authority while LHC was preparing
  // a sensitive read. Recheck before any context can leave the BFF.
  if(req.method==='GET'){
    await verifyLiveSellerAuthority(req);
    if(!isCurrentSellerSession(req.koshopSellerSession))throw Object.assign(Error('登录已过期，请重新登录'),{status:401})
  }
  if(projection==='internal')return context;
  const safeContext=publicSellerContext(context,conversation.buyerId);
  if(projection==='public')return safeContext;
  const result={id:Number(expected),buyerId:`chat:${expected}`,context:safeContext};
  // Even while PHP is on the previous version, do not relay its raw buyer ID,
  // arbitrary conversation fields, or internal order authorization material.
  for(const key of ['buyerName','buyerAvatar','avatar','status','orderStatus','source']){
    const value=conversation[key];if(typeof value==='string'&&value.length<=4096&&value!==conversation.buyerId)result[key]=value
  }
  return result;
}
// Local BFF cookies can outlive the upstream Admin JWT. Query the
// authoritative current principal at the LHC dispatch boundary, with no
// cached grant, and never confuse a dependency outage with revocation.
async function verifyLiveSellerAuthority(req,{pendingScopeConflict=false}={}){
  const found=req.koshopSellerSession;
  if(!isCurrentSellerSession(found))throw Object.assign(Error('登录已过期，请重新登录'),{status:401});
  let raw;
  try{raw=await dujiao(req,paths.sessionAuthority,{timeoutMs:3000})}
  catch(e){
    if(e?.status===404)throw Object.assign(Error('卖家身份校验服务尚未就绪，请稍后重试'),{status:502});
    throw e
  }
  const identity=raw?.data;
  if(!identity||typeof identity!=='object'||Array.isArray(identity)||typeof identity.username!=='string'||!identity.username||typeof identity.admin_id!=='string'||!/^[1-9][0-9]{0,19}$/.test(identity.admin_id)||(identity.admin_id.length===20&&identity.admin_id>'18446744073709551615'))throw Object.assign(Error('Dujiao Admin 身份响应格式无效'),{status:502});
  // A name is not an immutable principal. The live preflight and receipt
  // recheck in one request must agree on the Dujiao admin ID, including
  // unscoped conversation reads and multi-stage order/card lookups.
  if(identity.username!==found.session.username){
    await revokeSession(found.id,found.session);
    throw Object.assign(Error('卖家账户已变更，请重新登录'),{status:401})
  }
  if(!isCurrentSellerSession(found))throw Object.assign(Error('登录已过期，请重新登录'),{status:401})
  if(req.koshopLiveAdminId!==undefined&&req.koshopLiveAdminId!==identity.admin_id){
    // Scoped send/receipt clients already have a dedicated conflict contract;
    // do not turn that conflict into a logout or discard their pending IDs.
    if(pendingScopeConflict)throw Object.assign(Error('卖家发送身份已变更，请重新打开会话；未重发。'),{status:409,code:'SELLER_PENDING_SCOPE_CHANGED'});
    await revokeSession(found.id,found.session);
    throw Object.assign(Error('卖家账户已变更，请重新登录'),{status:401})
  }
  req.koshopLiveAdminId=identity.admin_id;
  return identity.admin_id
}
function canonicalSellerChatId(value){
  if(typeof value!=='string'&&!(Number.isSafeInteger(value)&&value>0))return '';
  const id=String(value);return /^[1-9]\d*$/.test(id)&&Number.isSafeInteger(Number(id))?id:''
}
function publicSellerContext(context,privateId){
  const result={};
  for(const key of ['koshop_buyer_name','koshop_buyer_avatar','koshop_source','koshop_last_product_id','koshop_last_product_title','koshop_last_product_price','koshop_last_product_cover','koshop_last_product_url','koshop_order_count']){
    const value=context[key];if(typeof value==='string'&&value.length<=4096&&value!==privateId||typeof value==='number'&&Number.isFinite(value))result[key]=value
  }
  const userId=context.koshop_user_id;
  if((typeof userId==='string'||Number.isSafeInteger(userId))&&/^[1-9]\d*$/.test(String(userId))&&String(userId)!==privateId&&(context.koshop_identity_verified===1||context.koshop_identity_verified==='1')){
    result.koshop_user_id=String(userId);result.koshop_identity_verified=1
  }
  return result;
}
function sellerDispatchAllowed(req){return isCurrentSellerSession(req.koshopSellerSession)}
const revokedSellerResponse=res=>json(res,401,{ok:false,message:'登录已过期，请重新登录'});
// Non-credential stable pending-send namespace. Both the authoritative
// Dujiao admin ID and session-bound native operator matter: a reused display
// name or reassigned operator must not inherit the old sender's client IDs.
function sellerPendingScope(req,adminId){
 const operator=req.koshopLhcOperatorId;
 if(typeof adminId!=='string'||!/^[1-9][0-9]{0,19}$/.test(adminId)||(adminId.length===20&&adminId>'18446744073709551615')||!Number.isSafeInteger(operator)||operator<1)
  throw Object.assign(Error('卖家发送身份暂不可确认'),{status:503});
 return createHash('sha256').update('koshop-seller-pending-scope-v1:'+adminId+':'+operator).digest('hex');
}
function sellerPendingScopeBound(req,path,method){
 return req.headers?.['x-koshop-seller-pending-scope']!==undefined&&(
    method==='GET'&&/\/\(action\)\/(?:send-status|messages)(?:\/|$)/.test(path)||
    method==='POST'&&/\/\(action\)\/(?:messages|cards|upload)(?:\/|$)/.test(path));
}
function assertSellerPendingScope(req,path,method,adminId){
 const supplied=req.headers?.['x-koshop-seller-pending-scope'];
 // older clients remain compatible during rollout
 if(sellerPendingScopeBound(req,path,method)&&(typeof supplied!=='string'||!/^[a-f0-9]{64}$/.test(supplied)||supplied!==sellerPendingScope(req,adminId)))
  throw Object.assign(Error('卖家发送身份已变更，请重新打开会话；未重发。'),{status:409,code:'SELLER_PENDING_SCOPE_CHANGED'});
}
async function sellerPendingScopeApi(req,res){
 if(req.method!=='GET')return json(res,405,{ok:false,message:'请求方法不支持'},{allow:'GET'});
 if(!req.koshopLhcOperatorId)return json(res,503,{ok:false,message:'当前 Dujiao 管理员尚未绑定 Live Helper Chat 操作员'});
 try{
  const adminId=await verifyLiveSellerAuthority(req);
  if(!sellerDispatchAllowed(req))return revokedSellerResponse(res);
  return json(res,200,{ok:true,scope:sellerPendingScope(req,adminId)});
 }catch(e){return fail(res,e)}
}

async function lrequest(req,res,path,u,method='GET',payload,headers={},timeoutMs=lhcRequestTimeoutMs){if(!sellerDispatchAllowed(req))return revokedSellerResponse(res);if(!lhc.base)return json(res,503,{ok:false,message:'尚未配置 LHC 服务端地址'});try{const adminId=await verifyLiveSellerAuthority(req,{pendingScopeConflict:sellerPendingScopeBound(req,path,method)});assertSellerPendingScope(req,path,method,adminId)}catch(e){return fail(res,e)}if(!sellerDispatchAllowed(req))return revokedSellerResponse(res);const x=new URL(path,lhc.base);u.searchParams.forEach((v,k)=>x.searchParams.append(k,v));if(lhc.token)headers.authorization=`Bearer ${lhc.token}`;headers['x-koshop-operator-id']=String(req.koshopLhcOperatorId||'');if(payload&&!headers['content-type'])headers['content-type']='application/json';try{const readSignal=req.method==='GET'&&method==='GET'&&/\/\(action\)\/(?:unread|conversations|messages|send-status)(?:\/|$)/.test(path)?req.koshopReadAbort:undefined;const r=await fetchWithTimeout(fetch,x,{method,...(readSignal?{signal:readSignal}:{}),headers,body:Buffer.isBuffer(payload)?payload:payload?JSON.stringify(payload):undefined},timeoutMs);if(isDefinitiveLhcReadDenial(req,r,method)){discardLhcDenialBody(r);if(!sellerDispatchAllowed(req))return revokedSellerResponse(res);const status=mapUpstreamHttpStatus(r.status);return json(res,status,{ok:false,message:safeUpstreamErrorMessage(status,null,'上游客服服务暂时不可用')})}const raw=await readTextWithTimeout(r,upstreamResponseMaxBytes);if(method==='GET'&&!sellerDispatchAllowed(req))return revokedSellerResponse(res);let j;try{j=JSON.parse(raw)}catch{return json(res,502,{ok:false,message:'上游客服服务返回了无效响应'})}const responseHeaders={};if(r.status===429&&r.headers.get('retry-after'))responseHeaders['retry-after']=r.headers.get('retry-after');if(r.ok){if(method==='GET'){try{const adminId=await verifyLiveSellerAuthority(req,{pendingScopeConflict:sellerPendingScopeBound(req,path,method)});assertSellerPendingScope(req,path,method,adminId)}catch(e){return fail(res,e)}if(!sellerDispatchAllowed(req))return revokedSellerResponse(res)}return json(res,200,j,responseHeaders)}const status=mapUpstreamHttpStatus(r.status);return json(res,status,{ok:false,message:safeUpstreamErrorMessage(status,j,'上游客服服务暂时不可用')},responseHeaders)}catch(e){const timedOut=e?.status===504||e?.code==='UPSTREAM_TIMEOUT'||e?.name==='TimeoutError'||e?.name==='AbortError';return json(res,timedOut?504:502,{ok:false,message:timedOut?'上游客服服务响应超时':e?.code==='UPSTREAM_RESPONSE_TOO_LARGE'?'上游服务响应过大，请缩小查询范围':'上游服务暂时不可用'})}}
async function quickRepliesApi(req,res,u){
 const root='/api/koshop-seller/quick-replies',p=u.pathname;
 if(p!==root&&!p.startsWith(root+'/'))return false;
 if(!sellerDispatchAllowed(req))return revokedSellerResponse(res);
 const requireCurrentSession=()=>{if(!sellerDispatchAllowed(req))throw Object.assign(Error('登录已过期，请重新登录'),{status:401})};
 const verifyAuthority=()=>verifyLiveSellerAuthority(req);
 const readAuthorized=async(...args)=>{
  await verifyAuthority();
  requireCurrentSession();
  const items=await quickReplies.list(...args);
  // A queued read may outlive the authoritative Dujiao account.
  await verifyAuthority();
  requireCurrentSession();
  return items
 };
 const withRevision=item=>({...item,revision:quickReplies.revision(item)});
 try{
  if(p===root){
   if(req.method==='GET'){const limits=u.searchParams.getAll('limit');if(limits.length>1)return json(res,422,{ok:false,message:'快捷短语返回数量无效'});const items=await readAuthorized(u.searchParams.get('keyword')||'',limits[0]??null);if(!sellerDispatchAllowed(req))return revokedSellerResponse(res);return json(res,200,{ok:true,items:items.map(withRevision)})}
   if(req.method==='POST'){const b=await body(req);if(!sellerDispatchAllowed(req))return revokedSellerResponse(res);const item=await quickReplies.create(b?.content,requireCurrentSession,b?.requestId,verifyAuthority);return json(res,201,{ok:true,item:withRevision(item)})}
   return json(res,405,{ok:false,message:'请求方法不支持'});
  }
  if(p===root+'/export'&&req.method==='GET'){
   const items=await readAuthorized();
   if(!sellerDispatchAllowed(req))return revokedSellerResponse(res);
   return json(res,200,{version:1,items},{'content-disposition':'attachment; filename="koshop-quick-replies.json"'});
  }
  if(p===root+'/import-preview'&&req.method==='GET'){
   const items=await readAuthorized();
   if(!sellerDispatchAllowed(req))return revokedSellerResponse(res);
   return json(res,200,{ok:true,count:items.length,revision:quickReplies.libraryRevision(items)},{'cache-control':'no-store'});
  }
  if(p===root+'/import'&&req.method==='POST'){
   const b=await body(req,quickRepliesImportMaxBytes);if(!sellerDispatchAllowed(req))return revokedSellerResponse(res);if(b&&Object.hasOwn(b,'version')&&b.version!==1)return json(res,422,{ok:false,message:'快捷短语导入版本无效'});const items=await quickReplies.replace(Array.isArray(b)?b:b?.items,requireCurrentSession,req.headers?.['if-match'],verifyAuthority);
   return json(res,200,{ok:true,items:items.map(withRevision)});
  }
  const m=p.match(/^\/api\/koshop-seller\/quick-replies\/([^/]+)$/);
  if(m){
   let id;try{id=decodeURIComponent(m[1])}catch{return json(res,400,{ok:false,message:'快捷短语 ID 编码无效'})}
   if(!id||id.length>128||id==='.'||id==='..')return json(res,400,{ok:false,message:'快捷短语 ID 无效'});
   if(req.method==='PUT'){const b=await body(req);if(!sellerDispatchAllowed(req))return revokedSellerResponse(res);const item=await quickReplies.update(id,b?.content,requireCurrentSession,req.headers?.['if-match'],verifyAuthority);return json(res,200,{ok:true,item:withRevision(item)})}
   if(req.method==='DELETE'){await quickReplies.remove(id,requireCurrentSession,req.headers?.['if-match'],verifyAuthority);return json(res,200,{ok:true,deletedId:id})}
   return json(res,405,{ok:false,message:'请求方法不支持'});
  }
  return false;
 }catch(e){return fail(res,e)}
}
await loadSessions();await loginRateLimiter.load();http.createServer(bffInboundHttpOptions,async(req,res)=>{if(req.method==='GET'){const readController=new AbortController();req.koshopReadAbort=readController.signal;res.once('close',()=>{if(!res.writableEnded)readController.abort()})}if(!sellerMutationOriginAllowed(req))return json(res,403,{ok:false,message:'请求来源未授权'});const target=req.url||'/';let u;try{if(req.headers.host!==undefined){const authority=new URL(`http://${req.headers.host}`);if(!authority.hostname||authority.username||authority.password||authority.pathname!=='/'||authority.search||authority.hash)throw Error('invalid authority')}if(!target.startsWith('/')||target.startsWith('//')||target.split('?')[0].includes('\\')||target.includes('#'))throw Error('invalid request target');u=new URL(target,'http://koshop.invalid');if(u.pathname!==target.split('?')[0])throw Error('noncanonical request target')}catch{return json(res,400,{ok:false,message:'请求路径无效'})}const p=u.pathname;if(!p.startsWith('/api/koshop-seller/'))return json(res,404,{ok:false,message:'接口不存在'});if((p==='/api/koshop-seller/messages/unread-count'||p==='/api/koshop-seller/messages/conversations')&&req.method!=='GET')return json(res,405,{ok:false,message:'请求方法不支持'},{allow:'GET'});const handled=await sellerApi(req,res,u);if(handled!==false)return;let sellerSession;try{sellerSession=await auth(req)}catch(e){return fail(res,e)}req.koshopSellerSession=sellerSession;req.koshopLhcOperatorId=boundSellerLhcOperatorId(sellerSession.session);const chatApiPath=p==='/api/koshop-seller/messages/unread-count'||p==='/api/koshop-seller/messages/conversations'||p.startsWith('/api/koshop-seller/messages/conversations/');if(chatApiPath&&!req.koshopLhcOperatorId)return json(res,503,{ok:false,message:'当前 Dujiao 管理员尚未绑定 Live Helper Chat 操作员，请在服务端配置 KOSHOP_SELLER_OPERATOR_MAP 后重新登录'});const quickHandled=await quickRepliesApi(req,res,u);if(quickHandled!==false)return quickHandled;const b='/api/koshop-seller/messages';if(p===b+'/pending-scope')return sellerPendingScopeApi(req,res);if(p===b+'/unread-count')return lrequest(req,res,'/index.php/site_admin/koshopchat/api/(action)/unread',u);if(p===b+'/conversations')return lrequest(req,res,'/index.php/site_admin/koshopchat/api/(action)/conversations',u);const m=p.match(/^\/api\/koshop-seller\/messages\/conversations\/([^/]+)(?:\/(messages|read|star|pin|upload|context|orders|products|cards|send-status))?$/);if(m){try{const[id,a='conversation']=m.slice(1),path=`/index.php/site_admin/koshopchat/api/(action)/${a}/(id)/${encodeURIComponent(id)}`;if(a==='products'&&req.method==='GET'){const requestedPage=u.searchParams.get('page'),paged=requestedPage!==null;const page=paged&&/^[1-9]/.test(requestedPage)&&!/[^0-9]/.test(requestedPage)&&requestedPage.length<=5&&Number(requestedPage)<=10000?Number(requestedPage):null;if(paged&&page===null)return json(res,422,{ok:false,message:'商品页码无效或超出可查询范围'});const params=query(u);if(paged){params.set('page',String(page));params.set('page_size','30')}const raw=await dujiao(req,paths.products,{query:params,preserveNativeIds:true});const rows=listOf(raw);let nextPage=null;if(paged){const meta=normalizeVerifiedSellerPage(raw,rows.length);const offset=(page-1)*30;if(meta.page!==page||meta.pageSize!==30||rows.length!==Math.min(30,Math.max(0,meta.total-offset)))return json(res,502,{ok:false,message:'商品列表分页响应异常，请重试'});nextPage=meta.total>offset+rows.length?page+1:null}return json(res,200,{ok:true,items:rows.map(sellerProductPickerItem).filter(Boolean),...(paged?{page,nextPage}:{})})}if(a==='conversation'){if(req.method!=='GET')return json(res,405,{ok:false,message:'请求方法不支持'});const conversation=await getChatContext(req,id,'conversation');if(!isCurrentSellerSession(sellerSession))return revokedSellerResponse(res);return json(res,200,{ok:true,conversation})}if(a==='context'||a==='orders'){if(req.method!=='GET')return json(res,405,{ok:false,message:'请求方法不支持'});const ctx=await getChatContext(req,id,a==='context'?'public':'internal');if(!isCurrentSellerSession(sellerSession))return json(res,401,{ok:false,message:'登录已过期，请重新登录'});if(a==='context')return json(res,200,{ok:true,context:ctx});const scope=verifiedOrderScope(ctx);if(!scope.allowed)return json(res,403,{ok:false,message:'买家身份尚未验证，不能查看订单'});const {userId:uid,guestOrderIds:guests}=scope;const requestedPage=u.searchParams.get('page'),paged=requestedPage!==null;const page=paged&&/^[1-9]/.test(requestedPage)&&!/[^0-9]/.test(requestedPage)&&requestedPage.length<=5&&Number(requestedPage)<=10000?Number(requestedPage):null;if(paged&&page===null)return json(res,422,{ok:false,message:'订单页码无效或超出可查询范围'});if(!uid&&!guests.length)return json(res,200,{ok:true,items:[],...(paged?{page,nextPage:null}:{})});const params=new URLSearchParams(uid?{user_id:uid,page_size:paged?'30':'100'}:{page_size:paged?'30':'100'});if(paged)params.set('page',String(page));const raw=await dujiao(req,paths.orders,{query:params,preserveNativeIds:true});const currentScope=verifiedOrderScope(await getChatContext(req,id));if(!isCurrentSellerSession(sellerSession))return json(res,401,{ok:false,message:'登录已过期，请重新登录'});if(!sameVerifiedOrderScope(scope,currentScope))return json(res,403,{ok:false,message:'当前会话买家身份已变更，请重新查询订单'});const rows=listOf(raw);let nextPage=null;if(paged){const meta=normalizeVerifiedSellerPage(raw,rows.length);const offset=(page-1)*30;if(meta.page!==page||meta.pageSize!==30||rows.length!==Math.min(30,Math.max(0,meta.total-offset)))return json(res,502,{ok:false,message:'订单列表分页响应异常，请重试'});nextPage=meta.total>offset+rows.length?page+1:null}const items=filterOwnedOrders(rows,uid,guests).map(sellerOrderPickerItem).filter(Boolean);return json(res,200,{ok:true,items,...(paged?{page,nextPage}:{})})}if(a==='send-status'){if(req.method!=='GET')return json(res,405,{ok:false,message:'请求方法不支持'});return lrequest(req,res,path,u)}if(a==='cards'){if(req.method!=='POST')return json(res,405,{ok:false,message:'请求方法不支持'});const input=await body(req);if(!['product_card','order_card'].includes(input.koshopType))return json(res,422,{ok:false,message:'卡片类型无效'});let card;if(input.koshopType==='order_card'){const ctx=await getChatContext(req,id);const scope=verifiedOrderScope(ctx);if(!scope.allowed)return json(res,403,{ok:false,message:'买家身份尚未验证，不能发送订单卡片'});const {userId,guestOrderIds}=scope;if(!userId&&!guestOrderIds.length)return json(res,403,{ok:false,message:'当前会话没有可验证的买家订单'});const orderId=sellerOrderLookupId(input.orderId);if(!orderId)return json(res,422,{ok:false,message:'订单编号无效'});let detail;try{detail=verifiedSellerDetail(await dujiao(req,paths.orderDetail.replace(':id',encodeURIComponent(orderId)),{preserveNativeIds:true}),orderId)}catch(e){if(e?.status===404)return json(res,403,{ok:false,message:'订单不属于当前会话买家'});throw e}const order=findOwnedOrder([detail],orderId,userId,guestOrderIds);if(!order)return json(res,403,{ok:false,message:'订单不属于当前会话买家'});card=buildVerifiedSellerOrderCard({...input,orderId},order);if(!card)return json(res,422,{ok:false,message:'订单信息不完整，无法发送卡片'});if(userId){card.koshopOrderAuthorization={kind:'registered',userId}}else{const proof=guestOrderIds.find(value=>value===card.orderId||value===card.orderNo);if(!proof)return json(res,403,{ok:false,message:'当前会话没有可验证的买家订单'});card.koshopOrderAuthorization={kind:'guest',proof}}}else{const productId=sellerCatalogId(input.productId);if(!productId)return json(res,422,{ok:false,message:'商品编号无效'});const raw=await dujiao(req,paths.productDetail.replace(':id',encodeURIComponent(productId)),{preserveNativeIds:true});card=buildVerifiedSellerCatalogCard(input,unwrap(raw));if(!card)return json(res,404,{ok:false,message:'商品不存在或商品信息无效'})}card.sellerName=seller.name;card.sellerAvatar=seller.avatar;return lrequest(req,res,path,u,'POST',card)}if(a==='upload'){if(req.method!=='POST')return json(res,405,{ok:false,message:'请求方法不支持'});if(!String(req.headers['content-type']||'').toLowerCase().startsWith('multipart/form-data;'))return json(res,415,{ok:false,message:'上传请求必须使用 multipart/form-data'});const upload=await readBodyWithBudget(req,lhcUploadMaxBytes,Number(req.headers['content-length']||0),uploadBufferBudget);try{const uploadHeaders={};if(req.headers['content-type'])uploadHeaders['content-type']=req.headers['content-type'];return await lrequest(req,res,path,u,'POST',upload.body,uploadHeaders,lhcUploadTimeoutMs)}finally{upload.release()}}const x=req.method==='POST'?await body(req):undefined;if((a==='messages'||a==='cards')&&x){x.sellerName=seller.name;x.sellerAvatar=seller.avatar}return lrequest(req,res,path,u,req.method,x)}catch(e){const timedOut=e?.status===504||e?.code==='UPSTREAM_TIMEOUT'||e?.name==='TimeoutError'||e?.name==='AbortError';if(timedOut)return json(res,504,{ok:false,message:'上游客服服务响应超时'});return fail(res,e)}}json(res,404,{ok:false,message:'接口不存在'})}).listen(port,host,function(){const address=this.address();const actualPort=typeof address==="object"&&address?address.port:port;console.log(`Koshop seller BFF listening on http://${host}:${actualPort}`)});

