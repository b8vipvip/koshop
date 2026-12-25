const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const ts=require('typescript')
const src=fs.readFileSync(process.argv[2]||path.join(__dirname,'../src/views/admin/components/OrderDetailDialog.vue'),'utf8')
const code=src.slice(src.indexOf('const refundableAmountValue ='),src.indexOf('const refundableAmountDisplay ='))
const fn=new Function('isPaidOrder','parseMoneyValue',ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+';return refundableAmountValue')((o)=>Boolean(o.paid_at),Number)
const cases=[
  ["root with child refund", {paid_at:'fixture',total_amount:100,refunded_amount:20,refundable_amount:'50.00'},50],
  ["child limited by remaining family", {paid_at:'fixture',total_amount:60,refunded_amount:0,refundable_amount:'10.00'},10],
  ["missing authority fails closed", {paid_at:'fixture',total_amount:100,refunded_amount:0},0],
  ["malformed amount fails closed",{paid_at:'fixture',refundable_amount:'malformed'},0],
  ["fully refunded family",{paid_at:'fixture',total_amount:100,refundable_amount:'0.00'},0],
  ["unpaid",{refundable_amount:'50.00'},0],
]
let failed=0
for(const [name,order,want] of cases){try{assert.equal(fn(order),want);console.log('PASS',name)}catch(err){failed++;console.log('FAIL',name,err.message)}}
process.exitCode=failed?1:0
