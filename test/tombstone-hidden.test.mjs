/**
 * 墓碑不进面板（2026-12-02 作者拍板）。
 *
 * 口径：`memory_forget` 的墓碑（正文/摘要抹除、标题 `[已遗忘] …`）**后台留档**，
 * 但面板的 DATA 里不许出现 —— 连同它的连线与计数。
 * 证据锚：`05_...` 不适用；作者当场裁定「后台留个记录，面板上不要展示」。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { EventEmitter } from 'node:events'

import { MemoryContainer } from '../lib/container.js'
import { buildExactUiHtml } from '../lib/ui-html.js'
import { createMemoryApi } from '../lib/api.js'

function buildRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'breathe-tombstone-ui-'))
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: '', entry_count: 3,
    hot_order: ['h01'],
    entries: [
      { id: 'h01', layer: 'hot', file: 'hot/h01.md', title: '人格锚点', tags: ['Breathe'], priority: 80, updated: '2026-11-14', summary: '锚点', status: 'active', source_session: 'onboarding' },
      { id: 'l01', layer: 'longterm', file: 'longterm/l01.md', title: '活着的记忆', tags: ['Breathe'], priority: 70, updated: '2026-11-14', summary: '活的', status: 'active', source_session: 'session-1' },
      // 墓碑：标题被换成中性标识、摘要被抹 —— 正文只留墓碑说明
      { id: 'l60', layer: 'longterm', file: 'longterm/l60.md', title: '[已遗忘] 2026-10-03 l60', tags: ['Breathe'], priority: 60, updated: '2026-10-03', summary: '（已删除：仅保留元数据）', status: 'expired', source_session: 'session-1' },
    ],
  }))
  for (const [file, fm, body] of [
    ['hot/h01.md', 'id: h01\nlayer: hot\ntitle: 人格锚点\ntags: [Breathe]\npriority: 80\nupdated: 2026-11-14\nsummary: 锚点\nstatus: active\nsource_session: onboarding', '正文'],
    ['longterm/l01.md', 'id: l01\nlayer: longterm\ntitle: 活着的记忆\ntags: [Breathe]\npriority: 70\nupdated: 2026-11-14\nsummary: 活的\nstatus: active\nsource_session: session-1', '正文'],
    ['longterm/l60.md', 'id: l60\nlayer: longterm\ntitle: "[已遗忘] 2026-10-03 l60"\ntags: [Breathe]\npriority: 60\nupdated: 2026-10-03\nsummary: "（已删除：仅保留元数据）"\nstatus: expired\nsource_session: session-1', '（此条已按隐私删除处理：墓碑仅保留元数据，正文未保留。）'],
  ]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), `---\n${fm}\n---\n\n${body}\n`)
  }
  const container = new MemoryContainer(root)
  container.load()
  return { root, container }
}

function dataOf(html) {
  const m = html.match(/const DATA = (\{.*?\});\nwindow\.__MEMORY_TIERS__/s)
  assert.ok(m, '找不到注入的 DATA 对象')
  return JSON.parse(m[1])
}

test('墓碑不进面板 DATA：条目、计数、连线都不许出现', () => {
  const { root, container } = buildRoot()
  try {
    const html = buildExactUiHtml({
      container,
      subjects: { list: () => [] },
      ledger: {},
      token: 't',
      apiPrefix: '/api/memory',
      allowEdit: false,
    })
    const data = dataOf(html)
    assert.equal(data.total, 2, '总数必须是「活条目」数，不是索引条数')
    assert.deepEqual(data.entries.map((e) => e.id), ['h01', 'l01'])
    assert.ok(!JSON.stringify(data).includes('l60'), 'DATA 里不许残留墓碑 id（含连线/会话表）')
    // 后台留档：文件还在、索引还在 —— 面板不展示 ≠ 数据被删
    assert.ok(fs.existsSync(path.join(root, 'longterm', 'l60.md')), '墓碑文件必须留在盘上')
    assert.ok(container.getIndex().entries.some((e) => e.id === 'l60'), '索引里必须留着墓碑元数据')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})


async function request(handler, method, url) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:50761' }
  let status = 0
  let payload = ''
  const res = { writeHead(code) { status = code }, end(value) { payload = value ?? '' } }
  handler(req, res)
  req.emit('end')
  await new Promise((resolve) => setImmediate(resolve))
  return { status, body: JSON.parse(payload) }
}

test('默认接口同样不吐墓碑；?includeTombstones=1 才给全量（审计/排障用）', async () => {
  const { root, container } = buildRoot()
  try {
    const { handler } = createMemoryApi(container, { prefix: '/api/memory', allowEdit: false })
    const listed = await request(handler, 'GET', '/api/memory/list')
    assert.equal(listed.status, 200)
    assert.equal(listed.body.data.entry_count, 2, '默认 /list 不含墓碑')
    assert.deepEqual(listed.body.data.entries.map((e) => e.id), ['h01', 'l01'])

    const all = await request(handler, 'GET', '/api/memory/list?includeTombstones=1')
    assert.equal(all.body.data.entry_count, 3, '显式参数才给全量')
    assert.ok(all.body.data.entries.some((e) => e.id === 'l60'))

    const graph = await request(handler, 'GET', '/api/memory/graph')
    assert.equal(graph.status, 200)
    assert.ok(!graph.body.data.nodes.some((n) => n.id === 'l60'), '默认 /graph 不含墓碑节点')

    const graphAll = await request(handler, 'GET', '/api/memory/graph?includeTombstones=1')
    assert.ok(graphAll.body.data.nodes.some((n) => n.id === 'l60'), '显式参数才把墓碑节点放回图')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
