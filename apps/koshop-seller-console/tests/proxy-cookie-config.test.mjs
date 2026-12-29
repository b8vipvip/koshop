import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const nginx = readFileSync(new URL('../../../deploy/nginx/sell.mall.numbot.cn.conf', import.meta.url), 'utf8')
const deploymentGuide = readFileSync(new URL('../../../docs/deploy/SELLER_CONSOLE_DEPLOY.md', import.meta.url), 'utf8')

test('seller proxy forwards the public HTTPS scheme behind Cloudflare Tunnel', () => {
  assert.ok(nginx.includes('proxy_set_header X-Forwarded-Proto https;'))
  assert.ok(!nginx.includes('proxy_set_header X-Forwarded-Proto $scheme;'))
  assert.ok(deploymentGuide.includes('proxy_set_header X-Forwarded-Proto https;'))
})
