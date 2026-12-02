import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createMemoryApi } from '../lib/api.js'
import { ChainStore } from '../lib/chains.js'
import { MemoryContainer } from '../lib/container.js'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'breathe-chains-api-'))
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: '', entry_count: 3,
    hot_order: ['h01'],
    entries: [
      { id: 'h01', layer: 'hot', file: 'h01.md', title: '锚点', tags: ['Breathe'], priority: 50, updated: '2026-11-14', summary: '' },
      { id: 'l01', layer: 'longterm', file: 'l01.md', title: 'Breathe 项目记忆', tags: ['Breathe', 'keep'], priority: 70, updated: '2026-11-14', summary: '测试链计数' },
      { id: 'l02', layer: 'longterm', file: 'l02.md', title: '无会话历史', tags: ['Breathe'], priority: 60, updated: '2026-11-13', summary: '不能计入链' },
    ],
  }))
  fs.writeFileSync(path.join(root, 'h01.md'), '---\nid: h01\nlayer: hot\ntitle: 锚点\ntags: [Breathe]\npriority: 50\nupdated: 2026-11-14\nsummary: ""\n---\n\n正文\n')
  fs.writeFileSync(path.join(root, 'l01.md'), '---\nid: l01\nlayer: longterm\ntitle: Breathe 项目记忆\ntags: [Breathe, keep]\npriority: 70\nupdated: 2026-11-14\nsource_session: session-1\nsummary: 测试链计数\n---\n\n正文\n')
  fs.writeFileSync(path.join(root, 'l02.md'), '---\nid: l02\nlayer: longterm\ntitle: 无会话历史\ntags: [Breathe]\npriority: 60\nupdated: 2026-11-13\nsummary: 不能计入链\n---\n\n正文\n')
  const container = new MemoryContainer(root)
  container.load()
  return { root, container, chainStore: new ChainStore(root) }
}

async function request(handler, method, url, body, headers = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:50761', ...headers }
  let status = 0
  let payload = ''
  const res = { writeHead(code) { status = code }, end(value) { payload = value ?? '' } }
  handler(req, res)
  if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
  req.emit('end')
  await new Promise((resolve) => setImmediate(resolve))
  return { status, body: JSON.parse(payload) }
}

test('chain API lists, creates, renames, deletes and rolls back registry transactions', async () => {
  const { root, container, chainStore } = fixture()
  try {
    const { handler } = createMemoryApi(container, { prefix: '/api/memory', allowEdit: true, chainStore })
    // 发行版默认链清空（2026-11-26）：首装 0 条，先建 Breathe 再看计数
    const empty = await request(handler, 'GET', '/api/memory/chains')
    assert.equal(empty.status, 200)
    assert.equal(empty.body.data.chains.length, 0)
    const seeded = await request(handler, 'POST', '/api/memory/chains', { name: 'Breathe', tag: 'Breathe' })
    assert.equal(seeded.status, 201)
    const listed = await request(handler, 'GET', '/api/memory/chains')
    assert.equal(listed.status, 200)
    assert.equal(listed.body.data.chains.length, 1)
    assert.equal(listed.body.data.chains.find((c) => c.name === 'Breathe').count, 1, '仅计入有 source_session 的非 hot 条目')

    const created = await request(handler, 'POST', '/api/memory/chains', { name: 'UI Test', tag: 'UITest' })
    assert.equal(created.status, 201)
    const id = created.body.data.id
    const auditAfterCreate = await request(handler, 'GET', '/api/memory/chains/audit')
    assert.equal(auditAfterCreate.status, 200)
    assert.equal(auditAfterCreate.body.data.records.at(-1).canRollback, true)

    const renamed = await request(handler, 'PATCH', `/api/memory/chains/${encodeURIComponent(id)}`, { name: 'UI Test Renamed' })
    assert.equal(renamed.status, 200)
    assert.equal(renamed.body.data.canonicalTag, 'UITest')

    const deleted = await request(handler, 'DELETE', `/api/memory/chains/${encodeURIComponent(id)}`)
    assert.equal(deleted.status, 200)
    assert.equal(deleted.body.data.memoriesDeleted, false)

    const deleteBatch = chainStore.readAudit().at(-1).batch
    const rollback = await request(handler, 'POST', `/api/memory/chains/rollback/${encodeURIComponent(deleteBatch)}`, {})
    assert.equal(rollback.status, 200)
    assert.equal(rollback.body.data.rolledBack, true)
    assert.equal(chainStore.list().some((c) => c.id === id && c.name === 'UI Test Renamed'), true)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('chain API keeps every endpoint behind token admission and only registers writes when allowEdit', async () => {
  const { root, container, chainStore } = fixture()
  try {
    const writable = createMemoryApi(container, { prefix: '/api/memory', allowEdit: true, token: 'secret', chainStore })
    const unauth = await request(writable.handler, 'GET', '/api/memory/chains')
    assert.equal(unauth.status, 401)
    const createUnauth = await request(writable.handler, 'POST', '/api/memory/chains', { name: 'Nope' })
    assert.equal(createUnauth.status, 401)
    const authed = await request(writable.handler, 'GET', '/api/memory/chains', undefined, { 'x-memory-token': 'secret' })
    assert.equal(authed.status, 200)
    const unauthAudit = await request(writable.handler, 'GET', '/api/memory/chains/audit')
    assert.equal(unauthAudit.status, 401)

    const readOnly = createMemoryApi(container, { prefix: '/readonly/memory', allowEdit: false, chainStore })
    const list = await request(readOnly.handler, 'GET', '/readonly/memory/chains')
    assert.equal(list.status, 200)
    const create = await request(readOnly.handler, 'POST', '/readonly/memory/chains', { name: 'Nope' })
    assert.equal(create.status, 404)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('malformed percent-encoding in chain path parameters is rejected as 400', async () => {
  const { root, container, chainStore } = fixture()
  try {
    const { handler } = createMemoryApi(container, { prefix: '/api/memory', allowEdit: true, chainStore })
    const rename = await request(handler, 'PATCH', '/api/memory/chains/%E0%A4%A', { name: 'Nope' })
    assert.equal(rename.status, 400)
    assert.match(rename.body.error, /链 ID 编码非法/)
    const rollback = await request(handler, 'POST', '/api/memory/chains/rollback/%E0%A4%A', {})
    assert.equal(rollback.status, 400)
    assert.match(rollback.body.error, /批次 ID 编码非法/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
