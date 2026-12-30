import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'

const source = readFileSync(new URL('../src/pages/LoginPage.vue', import.meta.url), 'utf8')

test('seller login form has accessible credential fields and submits through the guarded handler', () => {
  assert.match(source, /<form[^>]*@submit\.prevent="submit"/)
  assert.match(source, /autocomplete="username"/)
  assert.match(source, /type="password"[^>]*autocomplete="current-password"|autocomplete="current-password"[^>]*type="password"/)
  assert.match(source, /:disabled="loading"/)
})

test('empty seller credentials are rejected before a login request or loading state', () => {
  const match = source.match(/async function submit\(\)\s*\{([\s\S]*?)\n\}/)
  assert.ok(match, 'seller login submit handler must exist')
  const body = match[1]
  const validation = body.indexOf("if(!username.value||!password.value)")
  const fetch = body.indexOf("fetch('/api/koshop-seller/auth/login'")
  const loading = body.indexOf('loading.value=true')
  assert.ok(validation >= 0, 'empty username/password guard must exist')
  assert.ok(fetch > validation, 'credentials must be validated before fetch')
  assert.ok(loading > validation, 'loading must not begin before validation')
  assert.match(body.slice(validation, fetch), /message.value='请输入用户名和密码'/)
  assert.match(body.slice(validation, fetch), /return/)
})
