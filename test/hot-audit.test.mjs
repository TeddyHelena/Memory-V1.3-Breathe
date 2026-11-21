import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'

/**
 * D3 · 常驻名单审计：**"文件在、但永不注入"必须能被发现**。
 *
 * 真事（2026-10-09 审计）：`h10` 的 `layer=hot` 却**不在 `hot_order`** ——
 * 文件在、但**永不注入**，而且**掉了 6 周没人知道**。
 * 根因：既有校验只查**单向**（"hot_order 引用的条目存在吗/合法吗"），没查反方向。
 *
 * 判据：
 *   ① 掉线（hot 层但不在名单）必须被列出；
 *   ② **阳性对照**：一致的容器 ⇒ 审计为空（别写成永远报一堆）；
 *   ③ 跨层常驻（名单里层不是 hot）**如实记录**，但不是错误 —— 它是合法状态。
 */

function fixture(spec) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-audit-'))
  for (const l of ['hot', 'longterm']) fs.mkdirSync(path.join(root, l), { recursive: true })
  const metas = []
  for (const e of spec) {
    const file = `${e.layer}/${e.id}.md`
    const fm = [
      '---', `id: ${e.id}`, `layer: ${e.layer}`, `title: ${e.title ?? e.id}`,
      'source: probe', 'source_session: probe', 'source_message: probe-msg',
      'created_at: 2026-09-15T00:00:00.000Z', 'scope: global', 'tags: [probe]',
      'priority: 60', 'updated: 2026-09-15', 'checksum: ""',
      `summary: ${e.title ?? e.id}`, 'status: active', ...(e.extra ?? []),
      '---', '', '正文', '',
    ].join('\n')
    fs.writeFileSync(path.join(root, file), fm)
    metas.push({ id: e.id, layer: e.layer, title: e.title ?? e.id, file, tags: ['probe'], priority: 60, status: 'active', scope: 'global', summary: e.title ?? e.id })
  }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/12', version: 12, hot_order: spec.filter((e) => e.inRoster).map((e) => e.id),
    entries: metas, archive_index: {}, longterm_tags: {},
  }, null, 2))
  return root
}

test('① 掉线（hot 层但不在名单）必须被列出', () => {
  const root = fixture([
    { id: 'h-on', layer: 'hot', inRoster: true },
    { id: 'h-off', layer: 'hot', inRoster: false },   // ← 掉线的那条
  ])
  const c = new MemoryContainer(root)
  c.load()
  const offline = c.hotAudit.filter((s) => s.startsWith('掉线'))
  assert.equal(offline.length, 1, `应当恰好抓到一条掉线，实际 ${JSON.stringify(c.hotAudit)}`)
  assert.ok(offline[0].includes('h-off'), offline[0])
})

test('② 阳性对照：一致的容器 ⇒ 审计为空（别写成永远报一堆）', () => {
  const root = fixture([{ id: 'h-on', layer: 'hot', inRoster: true }])
  const c = new MemoryContainer(root)
  c.load()
  assert.deepEqual(c.hotAudit, [], `一致的容器却报了 ${JSON.stringify(c.hotAudit)}`)
})

test('③ 跨层常驻如实记录（longterm 进名单是合法的，不是错误）', () => {
  const root = fixture([{ id: 'l-on', layer: 'longterm', inRoster: true }])
  const c = new MemoryContainer(root)
  c.load()
  assert.equal(c.hotAudit.filter((s) => s.startsWith('掉线')).length, 0, 'longterm 在名单里不该被当成掉线')
  assert.ok(c.hotAudit.some((s) => s.includes('跨层常驻')), `应当如实记一笔跨层常驻：${JSON.stringify(c.hotAudit)}`)
})
