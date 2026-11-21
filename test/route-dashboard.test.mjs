import assert from 'node:assert/strict'
import test from 'node:test'

import { RouteDashboard } from '../lib/route/dashboard.js'

/**
 * 路由仪表盘（V1.2 出口件 ①）。
 *
 * 判据：
 *   1. 容量有界：超出丢最旧，内存不随轮数涨。
 *   2. 聚合口径正确：**只统计真的注入了内容的装配**，skipped 轮单独计数，不许被平均掩盖。
 *   3. 复用可算：上一次注入了的条目，这一次又被选中多少（V1.2 要的第二个指标就是它）。
 *   4. snapshot 是深拷贝：调用方改返回值不许影响内部状态（它是裁判席的数据源）。
 *   5. 同一轮多次装配能用 queryKey 辨重（否则"20 轮"会变成"20 次"）。
 */

const picked = (...ids) => ids.map((id) => ({ id, origin: 'directed', rel: 0.5, pri: 0.4, score: 0.3 }))

const round = (over = {}) => ({
  at: '2026-10-03T12:00:00.000Z',
  query: 'q',
  queryKey: 'k1',
  recalled: { directed: 3, emergent: 2 },
  scored: 5,
  gated: { passed: 3, failed: 2 },
  gateIn: { baseSet: 'gatePassed', fraction: 0.9, value: 0.31, eligible: 3 },
  injected: 2,
  candidates: 1,
  capped: 0,
  picked: picked('l01', 'l02'),
  renderedChars: 100,
  ms: 10,
  skipped: null,
  ...over,
})

test('容量有界：超出丢最旧', () => {
  const d = new RouteDashboard(2)
  d.record(round({ at: 'A' }))
  d.record(round({ at: 'B' }))
  d.record(round({ at: 'C' }))
  const s = d.snapshot()
  assert.equal(s.window.capacity, 2)
  assert.equal(s.window.rounds, 2)
  assert.equal(s.series[0].at, 'B')
  assert.equal(s.window.firstAt, 'B')
  assert.equal(s.window.lastAt, 'C')
})

test('聚合：skipped 轮不进平均，但单独计数', () => {
  const d = new RouteDashboard(20)
  d.record(round({ injected: 2, scored: 5, renderedChars: 100, ms: 10 }))
  d.record(round({ injected: 4, scored: 5, renderedChars: 200, ms: 20, picked: picked('l02', 'l03', 'l04', 'l05') }))
  d.record(round({ skipped: 'empty-main', injected: 0, scored: 0, renderedChars: 0, picked: [] }))

  const s = d.snapshot()
  assert.equal(s.window.rounds, 3)
  assert.equal(s.aggregates.injected.total, 6)
  assert.equal(s.aggregates.injected.avg, 3)
  assert.equal(s.aggregates.injected.p50, 2, '最近秩法：n=2 的 p50 取较小那个实际值')
  assert.equal(s.aggregates.injected.max, 4)
  assert.equal(s.aggregates.scoredAvg, 5)
  assert.equal(s.aggregates.injectionRatio, 0.6)
  assert.equal(s.aggregates.renderedChars.avg, 150)
  assert.equal(s.aggregates.renderedChars.max, 200)
  assert.equal(s.aggregates.skipped['empty-main'], 1)
  assert.equal(s.aggregates.skipped.error, 0)
  assert.equal(s.aggregates.latencyMs.p90, 20)
})

test('条数上限的观测：cappedTotal 累加**真的装配过**的轮次（与 injected 同一口径）', () => {
  const d = new RouteDashboard(20)
  d.record(round({ capped: 3 }))
  d.record(round({ capped: 0 }))
  // 被跳过的轮次本来就没有装配，不该混进"挡掉了几条"的统计
  d.record(round({ capped: 9, skipped: 'empty-main', injected: 0, picked: [] }))
  const s = d.snapshot()
  assert.equal(s.aggregates.cappedTotal, 3, '被条数上限挡掉的必须可观测 —— 静默截断等于静默遗忘')
  assert.equal(s.series[0].capped, 3)
  assert.equal(s.series[2].capped, 9, '原始记录照记，只是不参与聚合')
})

test('复用率：相邻装配的交集 / 上一次注入数', () => {
  const d = new RouteDashboard(20)
  d.record(round({ picked: picked('l01', 'l02') }))
  d.record(round({ picked: picked('l02', 'l03', 'l04', 'l05') }))
  const s = d.snapshot()
  assert.equal(s.aggregates.reuse.pairs, 1)
  assert.equal(s.aggregates.reuse.base, 2)
  assert.equal(s.aggregates.reuse.hit, 1)
  assert.equal(s.aggregates.reuse.rate, 0.5)
})

test('复用率：跨 skipped 轮不配对', () => {
  const d = new RouteDashboard(20)
  d.record(round({ picked: picked('l01') }))
  d.record(round({ skipped: 'empty-main', injected: 0, picked: [] }))
  d.record(round({ picked: picked('l01') }))
  assert.equal(d.snapshot().aggregates.reuse.pairs, 0)
  assert.equal(d.snapshot().aggregates.reuse.rate, null)
})

test('空窗口不报错，也不造数', () => {
  const s = new RouteDashboard(5).snapshot()
  assert.equal(s.window.rounds, 0)
  assert.equal(s.aggregates.injected.avg, null)
  assert.equal(s.aggregates.injected.total, 0)
  assert.equal(s.aggregates.injectionRatio, null)
  assert.equal(s.aggregates.reuse.rate, null)
  assert.equal(s.last, null)
})

test('snapshot 是深拷贝：改返回值不影响内部', () => {
  const d = new RouteDashboard(20)
  d.record(round())
  const a = d.snapshot()
  a.series[0].pickedIds.push('tampered')
  a.last.picked[0].id = 'tampered'
  a.last.gateIn.value = 999
  const b = d.snapshot()
  assert.deepEqual(b.series[0].pickedIds, ['l01', 'l02'])
  assert.equal(b.last.picked[0].id, 'l01')
  assert.equal(b.last.gateIn.value, 0.31)
})

test('queryKey 辨重：同一轮多次装配不虚增轮数', () => {
  const d = new RouteDashboard(20)
  d.record(round({ queryKey: 'same' }))
  d.record(round({ queryKey: 'same' }))
  d.record(round({ queryKey: 'other' }))
  const s = d.snapshot()
  assert.equal(s.window.rounds, 3)
  assert.equal(s.window.distinctQueries, 2)
})

test('error 轮照记，不粉饰', () => {
  const d = new RouteDashboard(20)
  d.record(round({ skipped: 'error', error: '层间契约校验失败', renderedChars: 0, picked: [], injected: 0 }))
  const s = d.snapshot()
  assert.equal(s.aggregates.skipped.error, 1)
  assert.equal(s.last.error, '层间契约校验失败')
  assert.equal(s.aggregates.injected.avg, null)
})
