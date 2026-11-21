import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'
import { Router } from '../lib/route/router.js'
import { DEFAULT_ROUTE_CONFIG } from '../lib/route/types.js'

/**
 * C2 · **唤起 ≡ 注入**：路由自己不再记账，只有"真被投出去"的条目才算唤起。
 *
 * 旧行为：`router.route()` 内部 `touchAll(main ∪ candidates)` ——
 * 把**被考虑过但没被注入**的候选区也算成一次唤起。后果（真身实测）：
 *   · 一次路由触碰 25–38 条，10 次路由覆盖 **92%** 语料；
 *   · 35 条**从未进过注入**的条目两天各涨 **326** 次；
 *   · 衰减引擎的输入被扫平（`t` 中位 0.154 天 ⇒ `fresh` 恒等于 1）。
 *
 * 判据：
 *   ① `route()` 是**纯计算**：调用之后 `pendingTouchCount()` 必须为 0（候选区只读不写）；
 *   ② `touchEntries(ids)` 只记**点名的那些**（账本判定谁算唤起，路由不掺和）；
 *   ③ **阳性对照**：真被记账的条目确实变了（否则"①②都对"可能只是因为整条链都断了）；
 *   ④ **负向**：候选区里的条目不许因为"被考虑过"而记账。
 */

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-c2-'))
  fs.mkdirSync(path.join(root, 'longterm'))
  const metas = []
  for (const id of ['l01', 'l02', 'l03', 'l04', 'l05', 'l06', 'l07', 'l08']) {
    const file = `longterm/${id}.md`
    fs.writeFileSync(path.join(root, file), [
      '---', `id: ${id}`, 'layer: longterm', `title: 条目${id}`, 'source: probe',
      'source_session: probe', 'source_message: m', 'created_at: 2026-09-15T00:00:00.000Z',
      'scope: global', 'tags: [alpha]', 'priority: 60', 'updated: 2026-09-15', 'checksum: ""',
      `summary: 条目${id} alpha`, 'status: active', '---', '', '正文 alpha', '',
    ].join('\n'))
    metas.push({ id, layer: 'longterm', title: `条目${id}`, file, tags: ['alpha'], priority: 60, status: 'active', scope: 'global', summary: `条目${id} alpha` })
  }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/12', version: 12, hot_order: [], entries: metas, archive_index: {}, longterm_tags: {},
  }, null, 2))
  return root
}

test('① route() 是纯计算：调用之后不许有任何待落盘记账', () => {
  const root = fixture()
  const c = new MemoryContainer(root)
  c.load()
  const router = new Router(c, DEFAULT_ROUTE_CONFIG)
  const r = router.route('alpha', { scopeContext: {} })
  assert.ok((r.main.length + r.candidates.length) > 0, '夹具应当有召回结果（否则这条判据是空转）')
  assert.equal(router.pendingTouchCount(), 0, `route() 自己记账了 ${router.pendingTouchCount()} 条 —— 候选区必须只读不写`)
})

test('② touchEntries 只记点名的那些', () => {
  const root = fixture()
  const c = new MemoryContainer(root)
  c.load()
  const router = new Router(c, DEFAULT_ROUTE_CONFIG)
  router.touchEntries(['l01', 'l02'], new Date())
  assert.equal(router.pendingTouchCount(), 2, `应当只记两条，实际 ${router.pendingTouchCount()}`)
})

test('③ 阳性对照：真被记账的条目确实推进了（证明这条链是通的，不是整条断了）', () => {
  const root = fixture()
  const c = new MemoryContainer(root)
  c.load()
  const router = new Router(c, DEFAULT_ROUTE_CONFIG)
  const before = Number(c.entryMeta('l01').access_count ?? 0)
  router.touchEntries(['l01'], new Date())
  const flushed = router.flushTouch()
  assert.equal(flushed.written, 1, '应当落盘 1 条')
  const after = Number(c.entryMeta('l01').access_count ?? 0)
  assert.ok(after > before, `被记账的条目 access_count 应当增长：${before} → ${after}`)
})

test('④ 负向：候选区的条目不许因为"被考虑过"而记账', () => {
  const root = fixture()
  const c = new MemoryContainer(root)
  c.load()
  const router = new Router(c, DEFAULT_ROUTE_CONFIG)
  const r = router.route('alpha', { scopeContext: {} })
  const candIds = r.candidates.map((x) => x.meta.id)
  assert.ok(candIds.length > 0, '夹具应当产出候选（否则这条判据是空转）')
  router.flushTouch()
  for (const id of candIds) {
    assert.equal(Number(c.entryMeta(id).access_count ?? 0), 0, `候选条目 ${id} 因"被考虑过"被记账了 —— 这正是要治的病`)
  }
})
