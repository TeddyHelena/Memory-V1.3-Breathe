import assert from 'node:assert/strict'
import fs from 'node:fs'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'
import { createMemoryApi } from '../lib/api.js'

/**
 * 排障自检端点（V1.1 增量② 配套）。
 *
 * 这些端点存在的唯一理由是：动态预算的采样状态与压缩接入点的解析结果**只进日志**，
 * 在宿主里没有观察窗口 —— 端点把它们变成可 curl 的事实。
 * 因此测试要锁三件事：**不注册就 404**、**注册后能取到数据**、**与其它路由共用同一套准入**。
 */

const H = { host: '127.0.0.1:50616', 'x-memory-token': 'test-token' }

function makeContainer(dir) {
  fs.mkdirSync(path.join(dir, 'hot'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'longterm'), { recursive: true })
  const file = 'hot/h01_锚点.md'
  fs.writeFileSync(
    path.join(dir, file),
    '---\nid: h01\nlayer: hot\ntitle: 锚点\ntags: [基准]\npriority: 90\nupdated: 2026-09-20\nsummary: 锚点\nstatus: active\n---\n\n锚点条目。\n',
  )
  fs.writeFileSync(
    path.join(dir, 'index.json'),
    JSON.stringify({
      schema: 'harness-memory-container/v1', generated_at: new Date().toISOString(),
      source_root: dir, entry_count: 1,
      entries: [{ id: 'h01', layer: 'hot', title: '锚点', file, tags: ['基准'], priority: 90, updated: '2026-09-20', summary: '锚点', status: 'active' }],
      hot_order: ['h01'], archive_index: {}, longterm_tags: {},
    }, null, 2) + '\n',
  )
  const c = new MemoryContainer(dir)
  c.load({ verify: false })
  return c
}

async function call(handler, method, url, headers = H) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = headers
  let status = 0
  let body = ''
  handler(req, { writeHead: (code) => { status = code }, end: (b) => { if (typeof b === 'string') body = b } })
  req.emit('end')
  await new Promise((r) => setImmediate(r))
  return { status, body }
}

function withApi(tag, extra) {
  const dir = path.join(os.tmpdir(), `mem-selftest-${tag}-${process.pid}-${Date.now()}`)
  const container = makeContainer(dir)
  const { handler } = createMemoryApi(container, {
    prefix: '/api/memory', allowEdit: false, token: 'test-token', guardHost: true, ...extra,
  })
  return { dir, handler, container }
}

test('自检端点：未提供能力时**不注册**（404，不产生多余 API 面）', async () => {
  const { dir, handler } = withApi('noreg', {})
  try {
    assert.equal((await call(handler, 'GET', '/api/memory/selftest')).status, 404)
    assert.equal((await call(handler, 'POST', '/api/memory/selftest/compress')).status, 404)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('自检端点：注册后返回 introspect 数据（只读，不触发 LLM）', async () => {
  let called = 0
  const { dir, handler } = withApi('intro', {
    introspect: async () => { called++; return { dynamicBudget: { samples: 7, budgetCharsNow: 1234 }, compressor: { provider: 'deepseek-official', model: 'm1' } } },
  })
  try {
    const r = await call(handler, 'GET', '/api/memory/selftest')
    assert.equal(r.status, 200)
    const parsed = JSON.parse(r.body)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.data.dynamicBudget.samples, 7)
    assert.equal(parsed.data.compressor.provider, 'deepseek-official')
    assert.equal(called, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('自检端点：introspect 抛错 → 500 且不崩进程', async () => {
  const { dir, handler } = withApi('boom', {
    introspect: () => { throw new Error('introspect exploded') },
  })
  try {
    const r = await call(handler, 'GET', '/api/memory/selftest')
    assert.equal(r.status, 500)
    assert.match(JSON.parse(r.body).error, /exploded/)
    // 同一条 handler 之后仍能正常服务其它路由（没被异常带崩）
    assert.equal((await call(handler, 'GET', '/api/memory/list')).status, 200)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('压缩探针：POST 触发并回传结果（含字符数）', async () => {
  let calls = 0
  const { dir, handler } = withApi('compress', {
    compressProbe: async () => { calls++; return { inputChars: 100, outputChars: 12, output: '压缩结果' } },
  })
  try {
    // GET 不该命中 POST 路由
    assert.equal((await call(handler, 'GET', '/api/memory/selftest/compress')).status, 404)
    const r = await call(handler, 'POST', '/api/memory/selftest/compress')
    assert.equal(r.status, 200)
    assert.deepEqual(JSON.parse(r.body).data, { inputChars: 100, outputChars: 12, output: '压缩结果' })
    assert.equal(calls, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('压缩探针：失败 → 502 如实回错误，不伪装成功也不崩', async () => {
  const { dir, handler } = withApi('cfail', {
    compressProbe: async () => { throw new Error('no provider/model available') },
  })
  try {
    const r = await call(handler, 'POST', '/api/memory/selftest/compress')
    assert.equal(r.status, 502)
    assert.match(JSON.parse(r.body).error, /no provider/)
    assert.equal((await call(handler, 'GET', '/api/memory/list')).status, 200)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('自检端点：与其它路由共用同一套准入（缺 token 401、外部 Origin 403）', async () => {
  const { dir, handler } = withApi('auth', { introspect: () => ({ ok: 1 }) })
  try {
    const noToken = await call(handler, 'GET', '/api/memory/selftest', { host: '127.0.0.1:50616' })
    assert.equal(noToken.status, 401)
    const badOrigin = await call(handler, 'GET', '/api/memory/selftest', { ...H, origin: 'https://evil.com' })
    assert.equal(badOrigin.status, 403)
    // 压缩探针同样受保护（它会产生真实 LLM 调用，更要有门槛）
    const probeNoToken = await call(handler, 'POST', '/api/memory/selftest/compress', { host: '127.0.0.1:50616' })
    assert.equal(probeNoToken.status, 401)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
