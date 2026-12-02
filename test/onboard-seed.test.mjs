/**
 * 首装收尾：认识一下的配置必须真的变成 hot 锚点（2026-12-02 修）
 *
 * 起因：1124 首装用户走完「认识一下」，身份写进了 `identity/profile.json`，
 * 但 hot 层一条锚点都没有 —— 因为线上面板走 iframe HTML，向导只调 `PUT /identity`，
 * **从不调 `POST /onboarding`**，而种锚点的唯一触发点就在那条路由上。
 *
 * 判据：
 *   ① 空容器 + 保存身份 ⇒ 9 条 hot 锚点 + hot_order，且服务端记为「已认识」；
 *   ② 重复保存 ⇒ 不再种（幂等），身份照常更新；
 *   ③ 非空容器 ⇒ 一条都不种（绝不覆盖用户已有数据）；
 *   ④ 空表单 ⇒ 既不算"认识过"，也不种。
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createMemoryApi } from '../lib/api.js'
import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter } from '../lib/writer.js'
import { onboardingState } from '../lib/onboarding.js'
import { needsPersonaSeed } from '../lib/persona-seed.js'
import { markOnboarded } from '../lib/onboarding.js'

const V = 'MemoryV1.3-Breathe-test'

async function request(handler, method, url, body) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:50761' }
  let status = 0
  let payload = ''
  const res = { writeHead(code) { status = code }, end(value) { payload = value ?? '' } }
  handler(req, res)
  if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
  req.emit('end')
  await new Promise((resolve) => setImmediate(resolve))
  return { status, body: payload ? JSON.parse(payload) : null }
}

function emptyContainer() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'breathe-onboard-seed-'))
  fs.mkdirSync(path.join(root, 'hot'), { recursive: true })
  fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
  fs.mkdirSync(path.join(root, 'pending'), { recursive: true })
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: '', entry_count: 0, entries: [], hot_order: [],
  }))
  const container = new MemoryContainer(root)
  container.load()
  const writer = new MemoryWriter(container, { operator: 'assistant', allowPurge: false, quoteMode: 'enforce' })
  const { handler } = createMemoryApi(container, { prefix: '/api/memory', allowEdit: true, writer, productVersion: V, containerRoot: root })
  return { root, container, handler }
}

test('空容器：保存身份 ⇒ 9 条 hot 锚点 + 记为已认识（1124 那个"配置没进 hot 层"）', async () => {
  const { root, container, handler } = emptyContainer()
  try {
    const put = await request(handler, 'PUT', '/api/memory/identity', {
      name: '小满', callName: '阿哲', gender: '男', relation: '同行者', role: '一起干活的人',
      traits: '冷静、直接', tone: '短句直给', thinking: '先框架后细节', redlines: '不撒谎',
    })
    assert.equal(put.status, 200)
    const index = container.getIndex()
    assert.equal(index.entries.length, 9, '认识一下的配置必须变成 9 条 hot 锚点')
    assert.equal(index.entries.every((e) => e.layer === 'hot'), true, '锚点必须落在 hot 层')
    assert.equal(index.hot_order.length, 9, '物种了还不够，必须进 hot_order 才会被注入')
    assert.equal(onboardingState(root, V).needed, false, '服务端必须记住"这个版本已经认识过"，否则每次加载都弹向导')

    const first = container.readEntry(index.hot_order[0])
    assert.match(String(first?.content), /小满|阿哲/, '锚点内容必须来自用户填的配置，不是模板占位')

    // ② 幂等：再保存一次身份，不重复种
    const again = await request(handler, 'PUT', '/api/memory/identity', { relation: '搭档' })
    assert.equal(again.status, 200)
    assert.equal(container.getIndex().entries.length, 9, '重复保存不许重复种锚点')
    assert.equal(container.getIndex().hot_order.length, 9)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

function withExisting(root, container, opts) {
  const { id = 'l01', layer = 'longterm', hotOrder = [] } = opts
  fs.writeFileSync(path.join(root, layer, `${id}.md`), [
    '---', `id: ${id}`, `layer: ${layer}`, `title: 已有记忆 ${id}`, 'source: 手写', 'source_session: s1',
    'source_message: m1', 'created_at: 2026-12-01T00:00:00.000Z', 'scope: global', 'tags: []',
    'priority: 60', 'updated: 2026-12-01', 'status: active', '---', '', '正文', '',
  ].join('\n'))
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: '', entry_count: 1, hot_order: hotOrder,
    entries: [{ id, layer, file: `${layer}/${id}.md`, title: `已有记忆 ${id}`, tags: [], priority: 60, updated: '2026-12-01', summary: '正文', status: 'active', scope: 'global' }],
  }))
  container.load()
}

test('hot 层已有锚点：保存身份一条都不种（绝不覆盖）', async () => {
  const { root, container, handler } = emptyContainer()
  try {
    withExisting(root, container, { id: 'h01', layer: 'hot', hotOrder: ['h01'] })
    const put = await request(handler, 'PUT', '/api/memory/identity', { name: '小满', callName: '阿哲' })
    assert.equal(put.status, 200)
    assert.equal(container.getIndex().entries.length, 1, 'hot 非空时不许种锚点')
    assert.equal(container.getIndex().hot_order.length, 1)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('升级修补：容器里有记忆但 hot 一条没有 ⇒ 保存身份补种 9 条（1124 老用户的修复路径）', async () => {
  const { root, container, handler } = emptyContainer()
  try {
    withExisting(root, container, { id: 'l01' })   // longterm 有数据、hot_order 空
    const put = await request(handler, 'PUT', '/api/memory/identity', { name: '小满', callName: '阿哲', role: '同行者，非助手' })
    assert.equal(put.status, 200)
    const index = container.getIndex()
    assert.equal(index.entries.length, 10, '已有 1 条 + 补种 9 条')
    assert.equal(index.hot_order.length, 9, '补种的锚点必须进 hot_order')
    assert.ok(index.entries.some((e) => e.id === 'l01'), '原有记忆一条都不许动')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('空表单：不算"认识过"，也不种（只认真的填了东西）', async () => {
  const { root, container, handler } = emptyContainer()
  try {
    const put = await request(handler, 'PUT', '/api/memory/identity', { name: '', callName: '' })
    assert.equal(put.status, 200)
    assert.equal(container.getIndex().entries.length, 0, '空表单不许种锚点')
    assert.equal(onboardingState(root, V).needed, true, '空表单不算认识过，向导下次还要弹')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})


test('配置在、hot 层空 ⇒ 仍然要认识一遍（1124 老用户重走向导的入口）', async () => {
  const { root, container, handler } = emptyContainer()
  try {
    // 身份早已落盘（旧向导只存了 4 个字段），且服务端**记过**同一版本 —— 老口径下 needed=false
    fs.mkdirSync(path.join(root, 'identity'), { recursive: true })
    fs.writeFileSync(path.join(root, 'identity', 'profile.json'), JSON.stringify({
      schema: 'dsh-memory-container/identity/1', updatedAt: new Date().toISOString(),
      fields: { name: '小满', callName: '阿哲', gender: '男', relation: '同行者' }, droppedKeys: [],
    }))
    markOnboarded(root, V)
    const state = await request(handler, 'GET', '/api/memory/onboarding')
    assert.equal(state.status, 200)
    assert.equal(state.body.data.needed, true, 'hot 层空着就必须再弹一次 —— 否则那 6 题永远补不回来')
    assert.equal(state.body.data.reason, 'seed-missing')
    assert.equal(needsPersonaSeed(container, { fields: { name: '小满' } }), true)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('补完之后不再弹：保存身份 ⇒ 种 9 条 ⇒ /onboarding needed=false', async () => {
  const { root, container, handler } = emptyContainer()
  try {
    fs.mkdirSync(path.join(root, 'identity'), { recursive: true })
    fs.writeFileSync(path.join(root, 'identity', 'profile.json'), JSON.stringify({
      schema: 'dsh-memory-container/identity/1', updatedAt: new Date().toISOString(),
      fields: { name: '小满', callName: '阿哲' }, droppedKeys: [],
    }))
    markOnboarded(root, V)
    const put = await request(handler, 'PUT', '/api/memory/identity', { role: '同行者，非助手', tone: '短句直给' })
    assert.equal(put.status, 200)
    assert.equal(container.getIndex().hot_order.length, 9, '补完必须有 9 条锚点')
    const state = await request(handler, 'GET', '/api/memory/onboarding')
    assert.equal(state.body.data.needed, false, '锚点齐了就不该再弹')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('hot 已有锚点 ⇒ 不弹（老用户不陪跑）', async () => {
  const { root, container, handler } = emptyContainer()
  try {
    fs.mkdirSync(path.join(root, 'identity'), { recursive: true })
    fs.writeFileSync(path.join(root, 'identity', 'profile.json'), JSON.stringify({
      schema: 'dsh-memory-container/identity/1', updatedAt: new Date().toISOString(),
      fields: { name: '小满', callName: '阿哲' }, droppedKeys: [],
    }))
    markOnboarded(root, V)
    withExisting(root, container, { id: 'h01', layer: 'hot', hotOrder: ['h01'] })
    const state = await request(handler, 'GET', '/api/memory/onboarding')
    assert.equal(state.body.data.needed, false)
    assert.equal(needsPersonaSeed(container, { fields: { name: '小满' } }), false)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
