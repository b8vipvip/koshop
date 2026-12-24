import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { ref, reactive, computed, watch } from 'vue'

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const receipt = code => ({ data: { data: { gift_card: { code, amount: '1' }, wallet: { balance: '1' } } } })
function fixture(api, config = { captcha: { provider: 'none' } }, loadConfig = async () => {}) {
  const s = readFileSync(new URL('../src/views/personal/GiftCardPanel.vue', import.meta.url), 'utf8')
  const i = s.indexOf('const redeemForm =')
  const j = s.includes('watch(() => userAuthStore.token, invalidateRedeemView') ? s.indexOf('watch(() => userAuthStore.token, invalidateRedeemView') : s.indexOf('onMounted(() =>')
  const code = s.slice(i, j)
  const userAuthStore = reactive({ token: 'fixture-a' })
  const appStore = { config, loadConfig }
  const args = { userAuthStore, appStore, giftCardAPI: api, ref, reactive, computed, watch, t: key => key, localStorage: { getItem: () => userAuthStore.token } }
  const f = new Function(...Object.keys(args), stripTypeScriptTypes(code) + '\nreturn {redeemForm,submitting,panelAlert,lastRedeem,captchaPayload,turnstileToken,submitRedeem,handleCaptchaConfigStale,invalidate:typeof invalidateRedeemView==="function"?invalidateRedeemView:()=>{}}')(...Object.values(args))
  f.redeemForm.code = 'FIXTURE'
  return { ...f, switchAccount: () => { userAuthStore.token = 'fixture-b'; f.invalidate() } }
}
test('old account redemption receipt cannot expose previous card or balance or clear new form', async () => {
  const pending = deferred()
  const f = fixture({ redeem: () => pending.promise })
  const running = f.submitRedeem()
  f.switchAccount()
  f.redeemForm.code = 'NEW'
  pending.resolve(receipt('OLD'))
  await running
  assert.equal(f.lastRedeem.value, null)
  assert.equal(f.redeemForm.code, 'NEW')
  assert.equal(f.panelAlert.value, null)
})
test('same account code edited and restored during redemption keeps replacement entry', async () => {
  const pending = deferred()
  const f = fixture({ redeem: () => pending.promise })
  const running = f.submitRedeem()
  f.redeemForm.code = 'REPLACEMENT'
  f.redeemForm.code = 'FIXTURE'
  pending.resolve(receipt('FIXTURE'))
  await running
  assert.equal(f.lastRedeem.value.gift_card.code, 'FIXTURE')
  assert.equal(f.redeemForm.code, 'FIXTURE')
})
test('duplicate redemption dispatch while pending is suppressed', async () => {
  const pending = deferred()
  let n = 0
  const f = fixture({ redeem: () => { n++; return pending.promise } })
  const first = f.submitRedeem()
  const second = f.submitRedeem()
  pending.resolve(receipt('FIXTURE'))
  await Promise.all([first, second])
  assert.equal(n, 1)
  assert.equal(f.redeemForm.code, '')
})
test('old failed redemption or configuration refresh cannot clear new account challenge state', async () => {
  const pending = deferred(), configPending = deferred()
  const f = fixture({ redeem: () => pending.promise }, { captcha: { provider: 'none' } }, () => configPending.promise)
  const loading = f.handleCaptchaConfigStale()
  const running = f.submitRedeem()
  f.switchAccount()
  f.captchaPayload.value = { captcha_id: 'synthetic-new' }
  pending.reject(new Error('synthetic old error'))
  configPending.resolve()
  await Promise.all([running, loading])
  assert.equal(f.panelAlert.value, null)
  assert.equal(f.captchaPayload.value.captcha_id, 'synthetic-new')
})
test('same account delayed configuration refresh does not reset replacement challenge state', async () => {
  const pending = deferred()
  const f = fixture({}, { captcha: { provider: 'none' } }, () => pending.promise)
  const loading = f.handleCaptchaConfigStale()
  f.captchaPayload.value = { captcha_id: 'synthetic-replacement' }
  pending.resolve()
  await loading
  assert.equal(f.captchaPayload.value.captcha_id, 'synthetic-replacement')
})
