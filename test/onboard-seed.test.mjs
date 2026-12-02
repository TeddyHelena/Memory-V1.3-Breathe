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
import { MemoryWriter as W } from '../lib/writer.js'
import { repairPersonaSeed } from '../lib/persona-seed.js'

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


test('启动补种：hot 空 + 身份配过 ⇒ 种一次并落标记；第二次不再种', () => {
  const { root, container } = emptyContainer()
  try {
    const writer = new W(container, { operator: 'assistant', allowPurge: false, quoteMode: 'enforce' })
    const identity = { fields: { name: '小满', callName: '阿哲', role: '同行者，非助手', axes: '' } }
    const first = repairPersonaSeed({ container, writer, identity })
    assert.equal(first.seeded, true)
    assert.equal(container.getIndex().hot_order.length, 9)
    assert.ok(fs.existsSync(path.join(root, '.persona-seeded.json')), '补过必须落标记')

    const second = repairPersonaSeed({ container, writer, identity })
    assert.equal(second.seeded, false)
    assert.equal(second.reason, 'already-marked')
    assert.equal(container.getIndex().hot_order.length, 9, '标记在 ⇒ 不许再种')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('启动补种：身份没配过 ⇒ 不动手（空身份不等于"该种"）', () => {
  const { root, container } = emptyContainer()
  try {
    const writer = new W(container, { operator: 'assistant', allowPurge: false, quoteMode: 'enforce' })
    const out = repairPersonaSeed({ container, writer, identity: { fields: {} } })
    assert.equal(out.seeded, false)
    assert.equal(out.reason, 'identity-empty')
    assert.equal(container.getIndex().entries.length, 0)
    assert.equal(fs.existsSync(path.join(root, '.persona-seeded.json')), false, '没种就不许落标记')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
