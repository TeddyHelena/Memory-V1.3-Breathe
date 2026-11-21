import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createMemoryApi } from '../lib/api.js'
import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter } from '../lib/writer.js'

/**
 * C-0 · host 通道端到端（H1 首启 / H2 身份 / H3 修订检查 / H5 分层 / H6 状态机）
 *
 * ⛔ 这一批是"UI 的前置"：通道不先定，client 侧的判定与写入没有落点（开工单 §〇-2）。
 * 判据重点不是"路由返回 200"，而是**四条纪律**：
 *   ① 读不到状态 ≠ 没认识过（但**首次安装要弹**）；
 *   ② 身份字段白名单外**丢弃并留痕**；
 *   ③ 盘上索引变了 ⇒ 读路径**先重载再答**（l57 那类"拿旧索引应答"）；
 *   ④ 分层与状态机动作**复用既有原语**（relocate / edit），且迁出 hot 必须剔名单。
 */

const V = 'MemoryV1.3-A.1'

async function request(handler, method, url, body, headers = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:50761', ...headers }
  let status = 0, payload = ''
  const res = { writeHead(c) { status = c }, end(v) { payload = v ?? '' } }
  handler(req, res)
  if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
  req.emit('end')
  await new Promise((r) => setImmediate(r))
  return { status, body: payload ? JSON.parse(payload) : null }
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-c0api-'))
  fs.mkdirSync(path.join(root, 'hot'), { recursive: true })
  fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
  const mk = (id, layer, extra = '') => {
    const file = `${layer}/${id}.md`
    fs.writeFileSync(path.join(root, file), [
      '---', `id: ${id}`, `layer: ${layer}`, `title: 条目${id}`, 'source: probe',
      'source_session: probe', 'source_message: m', 'created_at: 2026-09-15T00:00:00.000Z',
      'scope: global', 'tags: [alpha]', 'priority: 60', 'updated: 2026-09-15', 'status: active', extra, '---', '', '正文 alpha', '',
    ].filter(Boolean).join('\n'))
    return { id, layer, title: `条目${id}`, file, tags: ['alpha'], priority: 60, status: 'active', scope: 'global', summary: `条目${id}`, last_accessed: '2026-09-15T00:00:00.000Z' }
  }
  const entries = [mk('h01', 'hot'), mk('l01', 'longterm'), mk('l02', 'longterm')]
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/12', version: 12, hot_order: ['h01'], entries, archive_index: {}, longterm_tags: {},
  }, null, 2))
  const container = new MemoryContainer(root)
  container.load()
  const writer = new MemoryWriter(container, { allowWrite: true, allowPurge: false, root })
  const { handler } = createMemoryApi(container, {
    prefix: '/api/memory', allowEdit: true, writer, token: '', guardHost: true,
    containerRoot: root, productVersion: V,
  })
  return { root, container, writer, handler }
}

test('H1 端到端：首次安装要弹 → POST 记下 → 同版本不弹', async () => {
  const { handler } = fixture()
  const a = await request(handler, 'GET', '/api/memory/onboarding')
  assert.equal(a.status, 200)
  assert.equal(a.body.data.needed, true, '首次安装必须弹')
  assert.equal(a.body.data.reason, 'first-install')

  const b = await request(handler, 'POST', '/api/memory/onboarding')
  assert.equal(b.status, 200)
  assert.equal(b.body.data.needed, false)

  const c = await request(handler, 'GET', '/api/memory/onboarding')
  assert.equal(c.body.data.needed, false)
  assert.equal(c.body.data.version, V)
})

test('H1 鉴权：没有 token 时按既有三层鉴权拒（这里 token 为空 = 不启用）', async () => {
  const { handler } = fixture()
  const r = await request(handler, 'GET', '/api/memory/onboarding', undefined, { host: '' })
  assert.equal(r.status, 403, '缺 Host 在 guardHost 下必须 fail-closed')
})

test('H2 端到端：PUT 写身份 → GET 读回；白名单外的键被丢弃并留痕', async () => {
  const { handler, root } = fixture()
  const put = await request(handler, 'PUT', '/api/memory/identity', { name: '小林', callName: '阿青', 乱塞的: 1 })
  assert.equal(put.status, 200)
  assert.deepEqual(put.body.data.droppedKeys, ['乱塞的'])

  const get = await request(handler, 'GET', '/api/memory/identity')
  assert.equal(get.body.data.fields.name, '小林')
  assert.equal(get.body.data.fields.乱塞的, undefined)
  assert.ok(fs.existsSync(path.join(root, 'identity', 'profile.json')), '落点必须在容器根下 identity/')
})

test('H3 端到端：**盘上改了 ⇒ 读路径必须先重载再答**（l57 那类的根因）', async () => {
  const { handler, root } = fixture()
  const before = await request(handler, 'GET', '/api/memory/list')
  const n0 = before.body.data.entry_count

  // 绕过插件直接改盘（模拟 CLI / 编辑器 / 另一次装配）
  const idx = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8'))
  idx.entries.push({ id: 'l03', layer: 'longterm', title: '外部加的', file: 'longterm/l03.md', tags: ['alpha'], priority: 60, status: 'active', scope: 'global', summary: '外部加的' })
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(idx, null, 2))
  fs.writeFileSync(path.join(root, 'longterm/l03.md'), ['---', 'id: l03', 'layer: longterm', 'title: 外部加的', 'source: probe', 'source_session: probe', 'source_message: m', 'created_at: 2026-09-15T00:00:00.000Z', 'scope: global', 'tags: [alpha]', 'priority: 60', 'updated: 2026-09-15', 'status: active', '---', '', '正文', ''].join('\n'))

  const after = await request(handler, 'GET', '/api/memory/list')
  assert.equal(after.body.data.entry_count, n0 + 1,
    '盘上多了一条，读路径却还按旧索引答 —— 这正是 H3 要挡的（插件拿旧索引应答）')
})

test('H5 端到端：降归档 → 层变了、**迁出 hot 必须剔名单**、status 不变', async () => {
  const { handler, container } = fixture()
  assert.deepEqual(container.getIndex().hot_order, ['h01'])

  const down = await request(handler, 'POST', '/api/memory/entry-relocate/h01', { layer: 'archive', reason: '测试降档' })
  assert.equal(down.status, 200)
  assert.equal(container.entryMeta('h01').layer, 'archive')
  assert.deepEqual(container.getIndex().hot_order, [], '迁出 hot 必须同时从名单里剔掉（否则每轮还投它）')
  assert.equal(container.entryMeta('h01').status, 'active', '分层不改 status')

  const up = await request(handler, 'POST', '/api/memory/entry-relocate/l01', { layer: 'hot' })
  assert.equal(up.status, 200)
  assert.equal(container.entryMeta('l01').layer, 'hot')

  const bad = await request(handler, 'POST', '/api/memory/entry-relocate/l02', { layer: 'pending' })
  assert.equal(bad.status, 400, 'layer 只接受 hot / longterm / archive')
})

test('H6 端到端：取代要有"被谁取代"的链；过期写 expires', async () => {
  const { handler, container } = fixture()
  const s1 = await request(handler, 'POST', '/api/memory/entry-supersede/l01', { by: 'l02' })
  assert.equal(s1.status, 200)
  assert.equal(container.entryMeta('l01').status, 'superseded')

  const noBy = await request(handler, 'POST', '/api/memory/entry-supersede/l02', {})
  assert.equal(noBy.status, 400, '缺 by 必须拒（取代链不许断）')

  const badBy = await request(handler, 'POST', '/api/memory/entry-supersede/l02', { by: '不存在' })
  assert.equal(badBy.status, 400)

  const e1 = await request(handler, 'POST', '/api/memory/entry-expire/l02', { expires: '2026-10-31' })
  assert.equal(e1.status, 200)
  const noDate = await request(handler, 'POST', '/api/memory/entry-expire/l02', {})
  assert.equal(noDate.status, 400, '缺 expires 必须拒')
})

test('守卫：路由**不许靠数组下标**找（`routes[0]` 曾让 /list 静默串味）', () => {
  // 实测经过：C-0 往 routes 数组里插了四条新路由 ⇒ 下标 0 不再是 /list ⇒
  // `GET /list` 开始返回 onboarding 的数据，**端点静默串味、零报错**。
  // 这条守卫把"按 path+method 找"钉在源码上。
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'api.ts'), 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
  const hits = src.match(/routes\[\s*\d+\s*\]/g) ?? []
  assert.deepEqual(hits, [], `路由分发里出现了下标寻址：${hits.join(', ')} —— 插新路由就会串味`)
})
