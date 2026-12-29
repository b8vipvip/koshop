import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse } from '@vue/compiler-sfc'
import { renderToString } from '@vue/server-renderer'
import test from 'node:test'
import { compile, createSSRApp } from 'vue'

test('conversation flag buttons name their buyer and current action', async () => {
  const source = readFileSync(new URL('../src/components/ConversationList.vue', import.meta.url), 'utf8')
  const { descriptor, errors } = parse(source)
  assert.deepEqual(errors, [])
  const app = createSSRApp({
    components: { Star: { render: () => null }, Pin: { render: () => null } },
    data: () => ({
      activeId: 1,
      readOnly: false,
      flagPending: {'1:star':true,'2:pin':true},
      items: [
        { id: 1, buyerName: '测试甲' },
        { id: 2, buyerName: '测试乙', isStarred: true, isPinned: true },
        { id: 3 },
        { id: 4, buyerName: '  ' },
      ],
    }),
    render: compile(descriptor.template.content),
  })
  const html = await renderToString(app)
  assert.deepEqual([...html.matchAll(/aria-label="([^"]+)"/g)].map(match => match[1]), [
    '添加星标：测试甲', '置顶会话：测试甲',
    '取消星标：测试乙', '取消置顶：测试乙',
    '添加星标：访客', '置顶会话：访客',
    '添加星标：访客', '置顶会话：访客',
  ])
  const flags=[...html.matchAll(/<button[^>]*aria-label="([^"]+)"[^>]*>/g)]
  for(const flag of flags){
    const pending=['添加星标：测试甲','取消置顶：测试乙'].includes(flag[1])
    assert.equal(flag[0].includes(' disabled'),pending)
    assert.equal(flag[0].includes('aria-busy="true"'),pending)
  }
})
