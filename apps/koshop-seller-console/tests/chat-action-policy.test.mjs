import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { resolveChatAction } from '../src/utils/chatActionPolicy.mjs'

test('only actions backed by real seller chat capabilities are enabled', () => {
  assert.equal(resolveChatAction('推荐商品'), 'products')
  assert.equal(resolveChatAction('核对订单'), 'orders')
  assert.equal(resolveChatAction('相册'), 'photo')
  assert.equal(resolveChatAction('短视频'), 'video')
  for (const action of ['转接', '邀请下单', '优惠券', '专属优惠', '语音', '小额打款', '物流客服', '买家资料']) {
    assert.equal(resolveChatAction(action), null, action + ' must not dispatch a placeholder action')
  }
})

test('seller chat controls no longer advertise placeholder actions', () => {
  const composer = readFileSync(new URL('../src/components/ChatComposer.vue', import.meta.url), 'utf8')
  const panel = readFileSync(new URL('../src/components/QuickActionPanel.vue', import.meta.url), 'utf8')
  const detail = readFileSync(new URL('../src/pages/MessageDetailPage.vue', import.meta.url), 'utf8')
  for (const label of ['小额打款', '物流客服', '邀请下单', '语音', '打款']) assert.equal(composer.includes(label), false, label)
  for (const label of ['转接', '邀请下单', '优惠券', '专属优惠']) assert.equal(panel.includes(label), false, label)
  assert.equal(detail.includes('功能暂为占位'), false)
  assert.equal(detail.includes('买家资料'), false)
})
