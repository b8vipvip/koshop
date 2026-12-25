const fs=require('fs'),assert=require('node:assert/strict'),ts=require('typescript');
const src=fs.readFileSync(process.argv[2] || require('node:path').join(__dirname,'../src/views/admin/components/OrderDetailDialog.vue'),'utf8');
const script=src.slice(src.indexOf('>',src.indexOf('<script'))+1,src.indexOf('</script>'));
const syntax=ts.createSourceFile('OrderDetailDialog.ts',script,ts.ScriptTarget.ESNext,true,ts.ScriptKind.TS);
assert.equal(syntax.parseDiagnostics.length,0,syntax.parseDiagnostics.map(x=>ts.flattenDiagnosticMessageText(x.messageText,' ')).join('; '));
const candidate=src.includes('const submitScopedRefund');
const code=src.slice(src.indexOf('const fetchOrderDetail = async'),src.indexOf(candidate?'const clearDetail =':'const handleClose ='));
const transpiled=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
const make=()=>{
 const ref=value=>({value}), props={modelValue:true,order:{id:1}}, selectedOrder=ref(null),detailLoading=ref(false),detailError=ref(''),procurementOrder=ref(null);
 const refundForm={amount:'10',remark:'a'},manualRefundForm={amount:'10',reason:'a'},refundError=ref(''),refundSuccess=ref(''),manualRefundError=ref(''),manualRefundSuccess=ref('');
 const pendingRefunds=new Map(), pending=[], reads=[], receiptReads=[], events=[];
 const makeDeferred=()=>{let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j});return {promise,resolve,reject}};
 const reserveCalls=[],completeCalls=[],auth={adminId:11,token:'fixture-token'},recovery=ref(null)
 const localStorage={getItem:k=>k==='admin_token'?'fixture-token':null}
 const identity={requestId:'7f16f8a3-0c35-4d05-a3fc-bb39418710a1',orderId:1,mode:'wallet'}
 const reserveRefundIdentity=async(...args)=>{reserveCalls.push(args);return identity}
 const completeRefundIdentity=async(...args)=>{completeCalls.push(args)}
 const api={getRefundRequestReceipt(id,key,token){let d=makeDeferred();receiptReads.push({id,key,token,...d});return d.promise},getOrder(id){let d=makeDeferred();reads.push({id,...d});return d.promise},getProcurementOrders:async()=>({data:{data:[]}}),refundOrderToWallet(id){let d=makeDeferred();pending.push({id,...d});return d.promise},manualRefundOrder(id){let d=makeDeferred();pending.push({id,...d});return d.promise}};
 const ctx={auth,recovery,readPendingRefund:()=>identity,localStorage,navigator:{locks:{}},crypto:{},reserveRefundIdentity,completeRefundIdentity,refreshRefundRecovery:()=>{},retryExactView:()=>false,props,selectedOrder,detailLoading,detailError,procurementOrder,refundForm,manualRefundForm,refundError,refundSuccess,manualRefundError,manualRefundSuccess,pendingRefunds,adminAPI:api,t:x=>x,ensureRefundTabAvailable:()=>{},canRefundToWallet:()=>true,canManualRefund:()=>true,refundableAmountValue:()=>100,emit:x=>events.push(x),refundFamilyId:o=>Number(o?.parent_id||o?.id||0),refundSubmitting:ref(false),manualRefundSubmitting:ref(false)};
 const bindings=Object.keys(ctx);
 const compiled=new Function(...bindings,'let detailEpoch=0,refundToken=0,detailAuthToken=String();const currentDetail=(epoch,id)=>props.modelValue&&Number(props.order?.id)===id&&epoch===detailEpoch;'+transpiled+';return {fetchOrderDetail,submitRefundToWallet,submitManualRefund,checkRefundReceipt}');
 return {...ctx,...compiled(...bindings.map(k=>ctx[k])),pending,reads,receiptReads,events,reserveCalls,completeCalls,identity};
}
const flush=()=>new Promise(r=>setImmediate(r));
const order=id=>({id,order_no:'O'+id,user_id:1,status:'paid',refund_request_id_supported:true});
const detail=o=>({data:{data:o}}),receipt=id=>({data:{data:{order:order(id),request_id:'7f16f8a3-0c35-4d05-a3fc-bb39418710a1',refund_record_id:1}}});
async function resolveRead(h,index,id){h.reads[index].resolve(detail(order(id)));await flush()}
(async()=>{
 let fails=0;
 for(const [name,fn] of [
 ['stale detail A to B',async()=>{let h=make();h.fetchOrderDetail(1);h.props.order={id:2};h.fetchOrderDetail(2);await resolveRead(h,1,2);await resolveRead(h,0,1);assert.equal(h.selectedOrder.value.id,2)}],
 ['late refund must not clear new draft',async()=>{let h=make();h.fetchOrderDetail(1);await resolveRead(h,0,1);h.submitRefundToWallet();await flush();h.props.order={id:2};h.fetchOrderDetail(2);await resolveRead(h,1,2);h.refundForm.amount='23';h.pending[0].resolve(receipt(1));await flush();assert.equal(h.refundForm.amount,'23');assert.equal(h.selectedOrder.value.id,2);assert.equal(h.reads.length,2)}],
 ['same-family cross mode duplicate blocked',async()=>{let h=make();h.fetchOrderDetail(1);await resolveRead(h,0,1);h.submitRefundToWallet();h.submitManualRefund();await flush();assert.equal(h.pending.length,1)}],
 ['A B A pending refund cannot resubmit',async()=>{let h=make();h.fetchOrderDetail(1);await resolveRead(h,0,1);h.submitRefundToWallet();await flush();h.props.order={id:2};h.fetchOrderDetail(2);await resolveRead(h,1,2);h.props.order={id:1};h.fetchOrderDetail(1);await resolveRead(h,2,1);h.submitRefundToWallet();await flush();assert.equal(h.pending.length,1)}],
 ['mismatched receipt not success',async()=>{let h=make();h.fetchOrderDetail(1);await resolveRead(h,0,1);h.submitRefundToWallet();await flush();h.pending[0].resolve(receipt(2));await flush();assert.equal(h.refundSuccess.value,'');assert.ok(h.refundError.value);assert.equal(h.completeCalls.length,0)}],
 ['exact receipt completes request key',async()=>{let h=make();h.fetchOrderDetail(1);await resolveRead(h,0,1);h.submitRefundToWallet();await flush();h.pending[0].resolve(receipt(1));await flush();assert.equal(h.reserveCalls.length,1);assert.equal(h.completeCalls.length,1);assert.equal(h.completeCalls[0].at(-1),'7f16f8a3-0c35-4d05-a3fc-bb39418710a1')}],
 ['positive receipt-only read clears exact request',async()=>{let h=make();h.fetchOrderDetail(1);await resolveRead(h,0,1);h.checkRefundReceipt();await flush();assert.equal(h.receiptReads.length,1);assert.equal(h.receiptReads[0].token,'fixture-token');h.receiptReads[0].resolve({data:{data:{refund_request_receipt:{request_id:h.identity.requestId,order_id:1,refund_record_id:8}}}});await flush();assert.equal(h.completeCalls.length,1);assert.equal(h.pending.length,0)}],
 ['null and mismatched receipt remain pending',async()=>{for(let receipt of [null,{request_id:'bad',order_id:1,refund_record_id:8},{request_id:'7f16f8a3-0c35-4d05-a3fc-bb39418710a1',order_id:2,refund_record_id:8}]){let h=make();h.fetchOrderDetail(1);await resolveRead(h,0,1);h.checkRefundReceipt();await flush();h.receiptReads[0].resolve({data:{data:{refund_request_receipt:receipt}}});await flush();assert.equal(h.completeCalls.length,0);assert.ok(h.refundError.value)}}],
 ['old receipt cannot clear after auth replacement',async()=>{let h=make();h.fetchOrderDetail(1);await resolveRead(h,0,1);h.checkRefundReceipt();await flush();h.auth.token='other';h.auth.adminId=12;h.receiptReads[0].resolve({data:{data:{refund_request_receipt:{request_id:h.identity.requestId,order_id:1,refund_record_id:8}}}});await flush();assert.equal(h.completeCalls.length,0)}],
 ['old detail token cannot submit refund',async()=>{let h=make();h.fetchOrderDetail(1);await resolveRead(h,0,1);h.auth.token='other';h.auth.adminId=12;h.submitRefundToWallet();await flush();assert.equal(h.pending.length,0)}]
 ]){try{await fn();console.log('PASS',name)}catch(e){fails++;console.log('FAIL',name,e.message)}}
 console.log('failures',fails);process.exitCode=fails?1:0;
})()
