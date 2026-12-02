import test from 'node:test'
import assert from 'node:assert/strict'
import { planChainSweep, stateOf, tierOf } from '../lib/chain.js'
import { chainPlanToDecayPlan } from '../lib/chain-adapter.js'

const H = 7
const theta = 0.1

test('P4 state/tier 边界', () => {
  assert.equal(stateOf(0, H), 1)
  assert.ok(Math.abs(stateOf(7, H) - 0.5) < 1e-9)
  assert.ok(Math.abs(stateOf(14, H) - 0.25) < 1e-9)
  assert.equal(tierOf(1, theta), 'full')
  assert.equal(tierOf(0.5, theta), 'full')
  assert.equal(tierOf(0.25, theta), 'snapshot')
  assert.equal(tierOf(0.125, theta), 'outline')
  assert.equal(tierOf(0.05, theta), 'forget')
})

test('P4 链级判据：档位 + 只算不写 + 三类护栏', () => {
  const plan = planChainSweep({
    today: 30,
    H,
    theta,
    conversations: [
      { convId: 'c-a', lastGrownDay: 30 },
      { convId: 'c-b', lastGrownDay: 23 },
      { convId: 'c-c', lastGrownDay: 16 },
      { convId: 'c-d', lastGrownDay: 9 },
      { convId: 'c-e', lastGrownDay: 0 },
    ],
    entries: [
      { id: 'e-a', layer: 'longterm', decayType: 'recent', delivered: 3, convId: 'c-a' },
      { id: 'e-b', layer: 'longterm', decayType: 'recent', delivered: 3, convId: 'c-b' },
      { id: 'e-c', layer: 'longterm', decayType: 'recent', delivered: 3, convId: 'c-c' },
      { id: 'e-d', layer: 'longterm', decayType: 'recent', delivered: 3, convId: 'c-d' },
      { id: 'e-e', layer: 'longterm', decayType: 'recent', delivered: 3, convId: 'c-e' },
      { id: 'e-core', layer: 'longterm', decayType: 'core', delivered: 3, convId: 'c-e' },
      { id: 'e-never', layer: 'longterm', decayType: 'recent', delivered: 0, convId: 'c-e' },
      { id: 'e-hot', layer: 'hot', decayType: 'recent', delivered: 3, hot: true, convId: 'c-e' },
    ],
  })
  const tier = Object.fromEntries(plan.tiers.map((r) => [r.id, r.tier]))
  assert.equal(tier['e-a'], 'full')
  assert.equal(tier['e-b'], 'full')
  assert.equal(tier['e-c'], 'snapshot')
  assert.equal(tier['e-d'], 'outline')
  assert.equal(tier['e-e'], 'forget')
  assert.equal(tier['e-core'], 'full')
  assert.equal(tier['e-never'], 'full')
  assert.equal(tier['e-hot'], 'full')
  assert.deepEqual(plan.moves.map((m) => m.id), ['e-e'], '只有 e-e 该动')
  assert.equal(plan.stats.projectState, 1)
})

test('P4 纯函数：没有 relocate 能力、不改输入', () => {
  const input = {
    today: 30, H, theta,
    conversations: [{ convId: 'c-x', lastGrownDay: 0 }],
    entries: [{ id: 'e-x', layer: 'longterm', delivered: 1, convId: 'c-x' }],
  }
  const snapshot = JSON.stringify(input)
  const plan = planChainSweep(input)
  assert.equal(JSON.stringify(input), snapshot, '输入不得被修改')
  assert.ok(!('relocate' in plan), '返回值里不许有写能力')
  assert.equal(plan.moves.length, 1)
})

test('P7 钉住：pinned 条目永不遗忘', () => {
  const plan = planChainSweep({
    today: 30, H: 7, theta: 0.1,
    pinned: new Set(['e-pin']),
    conversations: [{ convId: 'c-x', lastGrownDay: 0 }],
    entries: [
      { id: 'e-pin', layer: 'longterm', delivered: 3, convId: 'c-x' },
      { id: 'e-y', layer: 'longterm', delivered: 3, convId: 'c-x' },
    ],
  })
  const tier = Object.fromEntries(plan.tiers.map((r) => [r.id, r.tier]))
  assert.equal(tier['e-pin'], 'full')
  assert.deepEqual(plan.moves.map((m) => m.id), ['e-y'])
})

test('P7 单生产者适配：链级 moves → 日扫 plan', async () => {
  const { chainPlanToDecayPlan } = await import('../lib/chain-adapter.js')
  const plan = planChainSweep({
    today: 30, H: 7, theta: 0.1,
    conversations: [{ convId: 'c-e', lastGrownDay: 0 }],
    entries: [{ id: 'e-e', layer: 'longterm', delivered: 3, convId: 'c-e' }],
  })
  const decay = chainPlanToDecayPlan(plan)
  assert.equal(decay.moves.length, 1)
  assert.equal(decay.moves[0].id, 'e-e')
  assert.equal(decay.moves[0].from, 'longterm')
  assert.equal(decay.moves[0].to, 'archive')
  assert.equal(typeof decay.moves[0].reason, 'string')
  assert.equal(decay.pool, 1)
})

test('B1 渲染模式：hot 条目不再恒 full（否则 P6 空转）', () => {
  const base = {
    today: 30, H: 7, theta: 0.1,
    conversations: [{ convId: 'c-e', lastGrownDay: 0 }],
    entries: [{ id: 'h1', layer: 'hot', delivered: 3, hot: true, convId: 'c-e' }],
  }
  const normal = planChainSweep(base)
  assert.equal(normal.tiers[0].tier, 'full', '遗忘路径：hot 仍受护栏')
  assert.equal(normal.tiers[0].guarded, 'hot')
  const render = planChainSweep({ ...base, rendering: true })
  assert.equal(render.tiers[0].tier, 'forget', '渲染路径：档位必须真的降下来')
  assert.equal(render.tiers[0].guarded, undefined)
})

test('B3 每批上限：state 最低的先走，超出记 overLimit', () => {
  const entries = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, layer: 'longterm', delivered: 3, convId: 'c-x' }))
  const plan = planChainSweep({
    today: 30, H: 7, theta: 0.1, limit: 2,
    conversations: [{ convId: 'c-x', lastGrownDay: 0 }],
    entries,
  })
  assert.equal(plan.moves.length, 2)
  assert.deepEqual(plan.moves.map((m) => m.id), ['a', 'b'], '同 state 必须按 id 升序截断（否则截断谁不确定）')
  assert.equal(plan.stats.overLimit, 3)
})

test('B3 适配器：from 保留、非 longterm 拒收、护栏计数', () => {
  // ⚠️ 必须用 rendering:true 才**真的**走到 adapter 的拒收分支：
  //    非渲染时 hot 条目被 hot 护栏挡在 moves 外，`every(from==='longterm')` 是空断言（旧审核抓过）。
  const plan = planChainSweep({
    today: 30, H: 7, theta: 0.1,
    rendering: true,
    conversations: [{ convId: 'c-x', lastGrownDay: 0 }],
    entries: [
      { id: 'l1', layer: 'longterm', delivered: 3, convId: 'c-x' },
      { id: 'h1', layer: 'hot', delivered: 3, hot: true, convId: 'c-x' },
      { id: 'core1', layer: 'longterm', decayType: 'core', delivered: 3, convId: 'c-x' },
    ],
  })
  const decay = chainPlanToDecayPlan(plan)
  const ids = decay.moves.map((m) => m.id)
  assert.deepEqual(ids, ['l1'], 'h1（hot）必须被 adapter 拒收，只有 l1 能走')
  assert.equal(decay.classes['other-layer'], 1, '拒收必须计数（否则账面永远零拦截）')
  assert.equal(decay.moves.every((m) => m.from === 'longterm'), true)
  assert.ok(decay.classes['core-anchor'] >= 1, 'core 护栏必须计数')
})

// ── 【P0-2 · 2026-10-19】墓碑/已替代不许进 moves（否则一条卡死整批）─────────
test('P0-2 链级判据：status≠active 的条目被 inactive 护栏挡住，不进 moves', () => {
  const plan = planChainSweep({
    today: 30, H: 7, theta: 0.1,
    conversations: [{ convId: 'c-x', lastGrownDay: 0 }],
    entries: [
      { id: 'live', layer: 'longterm', status: 'active', delivered: 3, convId: 'c-x' },
      { id: 'tomb', layer: 'longterm', status: 'expired', delivered: 3, convId: 'c-x', wiped: true },
      { id: 'old', layer: 'longterm', status: 'superseded', delivered: 3, convId: 'c-x' },
    ],
  })
  const byId = Object.fromEntries(plan.tiers.map((r) => [r.id, r]))
  assert.equal(byId.tomb.guarded, 'inactive')
  assert.equal(byId.old.guarded, 'inactive')
  // 【2026-12-02】档位分开说：墓碑正文已抹 ⇒ 遗忘；已取代但内容还在 ⇒ 完整。
  // 修前非 active 一律 full ⇒ 墓碑在 /tiers 里显示「完整」，与「已删除」自相矛盾。
  assert.equal(byId.tomb.tier, 'forget', '墓碑的档位必须如实是遗忘')
  assert.equal(byId.old.tier, 'full', '已取代但内容仍在 ⇒ 档位仍是完整')
  assert.deepEqual(plan.moves.map((m) => m.id), ['live'], '只有 active 的条目能进 moves')

  const decay = chainPlanToDecayPlan(plan)
  assert.equal(decay.classes.inactive, 2, 'adapter 必须把 inactive 计入护栏账')
  assert.equal(decay.moves.some((m) => m.id === 'tomb' || m.id === 'old'), false)
})
