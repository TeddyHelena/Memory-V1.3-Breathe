/** 【B1 · 2026-10-26】链级判据必须接住“池内分位”的退场名单；护栏优先，tier 与 move 一致。 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { planChainSweep } from '../lib/chain.js'

const entry = (id, extra = {}) => ({
  id, layer: 'longterm', status: 'active', decayType: 'recent', delivered: 3, hot: false, convId: 'c1', ...extra,
})

test('B1：分位选中的健康条目（state≥θ）必须 move，并把 tier 改成 forget', () => {
  const plan = planChainSweep({
    today: 7, H: 7, theta: 0.1,
    conversations: [{ convId: 'c1', lastGrownDay: 0 }],
    entries: [entry('e1')],
    quantileMoves: new Set(['e1']),
  })
  assert.equal(plan.moves.some((m) => m.id === 'e1'), true, '分位选中必须进 moves')
  assert.equal(plan.tiers.find((t) => t.id === 'e1')?.tier, 'forget', 'tier 必须同步为 forget')
  assert.match(plan.moves.find((m) => m.id === 'e1')?.reason ?? '', /池内分位/)
})

test('B1：护栏优先——core / hot / no-session / pinned 即使被分位选中也不搬', () => {
  const plan = planChainSweep({
    today: 7, H: 7, theta: 0.1,
    conversations: [{ convId: 'c1', lastGrownDay: 0 }, { convId: 'c2', lastGrownDay: null }],
    entries: [
      entry('core', { decayType: 'core' }),
      entry('hot', { hot: true }),
      entry('nos', { convId: 'c2' }),
      entry('pin'),
    ],
    quantileMoves: new Set(['core', 'hot', 'nos', 'pin']),
    pinned: new Set(['pin']),
  })
  for (const id of ['core', 'hot', 'nos', 'pin']) {
    assert.equal(plan.moves.some((m) => m.id === id), false, `${id} 不许被搬`)
    assert.equal(plan.tiers.find((t) => t.id === id)?.tier, 'full', `${id} 必须 full`)
  }
})

test('B1：纯链龄 forget 仍然保留，分位不是唯一来源', () => {
  const plan = planChainSweep({
    today: 70, H: 7, theta: 0.1,
    conversations: [{ convId: 'c1', lastGrownDay: 0 }],
    entries: [entry('old')],
  })
  assert.equal(plan.moves.some((m) => m.id === 'old'), true)
  assert.equal(plan.tiers.find((t) => t.id === 'old')?.tier, 'forget')
})
