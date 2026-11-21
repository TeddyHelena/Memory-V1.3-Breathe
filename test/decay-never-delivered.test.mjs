import assert from 'node:assert/strict'
import test from 'node:test'

import { planDecaySweep, sweepEntries } from '../lib/decay.js'

/**
 * 【2026-10-17 · 首扫事故止血】**「没机会被用」≠「没人要」**
 *
 * ## 事故
 * 10-17 00:03 真身首扫退了 `l83/l84/l85`（10-15 刚写的三条记录）——因为判据第一排序键是
 * `access_count`，而 `count=0` 恰好是**新条目的默认态**（还没被投递过）。
 * ⇒ 把「从没被投递过（信息为零）」当成「投递过但没人用（真信号）」。
 *
 * ## 口径
 * `deliveredCount === 0 && accessCount === 0` ⇒ **不参与排名**（分类 `never-delivered`）。
 * `deliveredCount === undefined` ⇒ 调用方没提供 ⇒ **退回旧行为**（⛔ 不许把"没数据"当"没投递"）。
 */

const mk = (id, { eff = 0.3, ageDays = 40, count = 0, delivered } = {}) => {
  const e = { id, layer: 'longterm', status: 'active', fresh: eff, effectiveAge: eff, ageDays, decayType: 'recent', accessCount: count }
  if (delivered !== undefined) e.deliveredCount = delivered
  return e
}

test('① 从没被投递过 ⇒ 不参与排名（今天首扫吃的那一类）', () => {
  // 池 40 条：30 条"投递过也没人用"（count 0, delivered 5）+ 10 条"刚写、从没投递"
  const arr = [
    ...Array.from({ length: 30 }, (_, i) => mk(`d${String(i).padStart(3, '0')}`, { count: 0, delivered: 5 })),
    ...Array.from({ length: 10 }, (_, i) => mk(`n${String(i).padStart(3, '0')}`, { count: 0, delivered: 0 })),
  ]
  const p = planDecaySweep(arr)
  assert.equal(p.classes['never-delivered'], 10, '10 条从没投递的必须被数到')
  const movedIds = new Set(p.moves.map((m) => m.id))
  for (const id of ['n000', 'n001', 'n002', 'n003', 'n004']) {
    assert.ok(!movedIds.has(id), `⛔ ${id} 从没被投递过，不许被退`)
  }
  // 阳性对照：真正"投递过但没人用"的必须能被选中（否则判据等于全放行）
  assert.ok(p.moves.length > 0, '投递过但 count=0 的应当被选中（这是真信号）')
  assert.ok(p.moves.every((m) => m.id.startsWith('d')), '这一批只该从"投递过"的里面选')
})

test('② 对照：调用方没提供 deliveredCount ⇒ 退回旧行为（不能把"没数据"当"没投递"）', () => {
  const arr = Array.from({ length: 40 }, (_, i) => mk(`x${String(i).padStart(3, '0')}`, { count: 0 }))
  const p = planDecaySweep(arr)
  assert.equal(p.classes['never-delivered'], 0, '没提供 ⇒ 不许判成没投递')
  assert.ok(p.moves.length > 0, '旧行为：照常参与排名')
})

test('③ sweepEntries 把账本读数带进判据（map 里没有 ⇒ 0）', () => {
  const src = [
    { id: 'a1', layer: 'longterm', status: 'active', decay_type: 'recent', last_accessed: new Date(Date.now() - 40 * 86400000).toISOString(), access_count: 0 },
    { id: 'a2', layer: 'longterm', status: 'active', decay_type: 'recent', last_accessed: new Date(Date.now() - 40 * 86400000).toISOString(), access_count: 0 },
  ]
  const counts = new Map([['a1', 7]])
  const out = sweepEntries(src, Date.now(), undefined, counts)
  assert.equal(out.find((e) => e.id === 'a1').deliveredCount, 7, 'map 里有 ⇒ 取真值')
  assert.equal(out.find((e) => e.id === 'a2').deliveredCount, 0, 'map 里没有 ⇒ 0（从没投递）')
  // 不传 map ⇒ undefined（不知道）
  const out2 = sweepEntries(src, Date.now(), undefined)
  assert.equal(out2.find((e) => e.id === 'a1').deliveredCount, undefined, '不传 ⇒ undefined')
})

test('④ 事故复现：三条刚写、从没投递的记录不许被退（首扫同形）', () => {
  // 仿首扫：池子够大，那三条 ageDays 刚过地板、count=0、delivered=0
  const arr = [
    ...Array.from({ length: 60 }, (_, i) => mk(`old${i}`, { count: 5, delivered: 20 })),
    mk('l83', { count: 0, delivered: 0, ageDays: 2.1 }),
    mk('l84', { count: 0, delivered: 0, ageDays: 2.1 }),
    mk('l85', { count: 0, delivered: 0, ageDays: 2.1 }),
  ]
  const p = planDecaySweep(arr)
  const moved = p.moves.map((m) => m.id)
  assert.deepEqual(moved.filter((x) => x.startsWith('l8')), [], '⛔ 三条刚写的记录不许被退（首扫事故的形状）')
})
