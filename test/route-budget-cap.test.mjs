import assert from 'node:assert/strict'
import test from 'node:test'

import { allocate } from '../lib/route/budget.js'
import { DEFAULT_ROUTE_CONFIG } from '../lib/route/types.js'

/**
 * 条数硬上限（`budget.max_entries`）的判据。
 *
 * 为什么单独立一条：它是"注入中位 ≤ 6"这条验收判据**唯一**能落地的旋钮 ——
 * 字符预算拦不住条数（实测 hard_cap=2000 与 16000 的注入条数完全相同），
 * 而保底路径不看相关性（容器里 66/80 条 priority ≥ 70）。
 *
 * 口径写死：**硬上限，保底条目也计入**；`0` = 不限（默认，行为与加这个参数之前一致）。
 */

const entry = (id, priority, score) => ({
  meta: { id, summary: `摘要-${id}`, priority, tags: [] },
  origin: 'directed',
  bm25: 1,
  rel: 0.5,
  pri: priority / 100,
  fresh: priority / 100,
  imp: 0.8,
  score_in: score,
  score_cand: score,
  gatePass: true,
})

const cfg = (over = {}) => ({
  ...DEFAULT_ROUTE_CONFIG,
  budget: { ...DEFAULT_ROUTE_CONFIG.budget, ...over },
})

test('默认值 = 标定结论 6（不是拍的，证据见验收报告 §四-⑤）', () => {
  assert.equal(DEFAULT_ROUTE_CONFIG.budget.max_entries, 6)
  const entries = Array.from({ length: 20 }, (_, i) => entry(`l${i}`, 95, 0.9 - i * 0.01))
  const r = allocate(entries, cfg(), undefined)
  assert.equal(r.main.length, 6, '默认就该封顶到 6')
  assert.equal(r.info.capBlocked, 14)
})

test('显式 max_entries = 0：不限条数（回滚路径要真的能回滚）', () => {
  const entries = Array.from({ length: 20 }, (_, i) => entry(`l${i}`, 95, 0.9 - i * 0.01))
  const r = allocate(entries, cfg({ max_entries: 0 }), undefined)
  assert.ok(r.main.length > 6, `0 = 不限，实际 ${r.main.length}`)
  assert.equal(r.info.capBlocked, 0)
})

test('max_entries = 6：main 不超过 6 条，其余进候选区且单独记账', () => {
  const entries = Array.from({ length: 20 }, (_, i) => entry(`l${i}`, 95, 0.9 - i * 0.01))
  const r = allocate(entries, cfg({ max_entries: 6 }), undefined)
  assert.equal(r.main.length, 6)
  assert.equal(r.info.capBlocked, 14 - r.info.overflowed, '被条数封顶的数要单独计，不和预算截断混在一起')
  assert.equal(r.main.length + r.candidates.length, 20, '一条都不许丢')
})

test('硬上限连保底条目一起封顶（口径写死在类型注释里）', () => {
  const entries = Array.from({ length: 10 }, (_, i) => entry(`h${i}`, 99, 0.5))
  const r = allocate(entries, cfg({ max_entries: 3, guaranteed_quota: 12 }), undefined)
  assert.equal(r.main.length, 3, '保底额度再大也不能突破硬上限')
})

test('max_entries 大于候选数时不截断、不误报', () => {
  const entries = [entry('l0', 95, 0.9), entry('l1', 95, 0.8)]
  const r = allocate(entries, cfg({ max_entries: 6 }), undefined)
  assert.equal(r.main.length, 2)
  assert.equal(r.info.capBlocked, 0)
})
