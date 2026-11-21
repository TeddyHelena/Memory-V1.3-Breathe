import assert from 'node:assert/strict'
import test from 'node:test'

import { elapsed } from '../lib/route/clock.js'
import { FRESH_PARAMS, freshOf } from '../lib/route/fresh.js'

/**
 * E3 窄口径：`elapsed()`（时钟语义）+ `freshOf()`（新鲜度）。
 *
 * 口径来自 A 段纸上证伪：**只把会话内轮次钟当主判据**（实测分数极差 0.126/0.343），
 * 跨会话墙钟保留形状但实测无区分度（0.0009）。
 *
 * 判据：
 *   ① 同会话 + 双方轮次号 ⇒ **轮次差**；
 *   ② 跨会话 / 轮次未知 ⇒ **墙钟天数**（不许混单位）；
 *   ③ 闲置超 30 分钟 ⇒ 视为跨会话（哪怕 session id 相同）；
 *   ④ **`t` 必须夹到 ≥ 0**（时间回拨不许让 fresh > 1）；
 *   ⑤ fresh 半衰期语义正确（t = H ⇒ 恰好 0.5），且输出恒在 (0,1]；
 *   ⑥ 非法输入**抛**，⛔ 不许静默 NaN。
 */

const NOW = new Date('2026-10-09T12:00:00.000Z')
const minsAgo = (n) => new Date(NOW.getTime() - n * 60_000).toISOString()

test('① 同会话 + 轮次号双方都在 ⇒ 轮次差', () => {
  const e = elapsed({ sessionId: 's1', turn: 9, now: NOW, last: { session: 's1', turn: 3, at: minsAgo(2) } })
  assert.equal(e.unit, 'turn')
  assert.equal(e.value, 6)
  assert.equal(e.degraded, false)
})

test('② 跨会话 ⇒ 墙钟天数（不许混单位）', () => {
  const e = elapsed({ sessionId: 's2', turn: 3, now: NOW, last: { session: 's1', turn: 40, at: '2026-10-07T12:00:00.000Z' } })
  assert.equal(e.unit, 'day')
  assert.equal(e.value, 2, '两天前 ⇒ 2 天（不是 40 轮）')
})

test('③ 闲置超 30 分钟 ⇒ 当作跨会话（哪怕 session id 相同）', () => {
  const idle = elapsed({ sessionId: 's1', turn: 9, now: NOW, last: { session: 's1', turn: 8, at: minsAgo(31) } })
  assert.equal(idle.unit, 'day', `闲置 31 分钟应当转墙钟，实际 ${idle.unit}`)
  const warm = elapsed({ sessionId: 's1', turn: 9, now: NOW, last: { session: 's1', turn: 8, at: minsAgo(29) } })
  assert.equal(warm.unit, 'turn', '闲置 29 分钟仍算同会话')
  // 边界值不导出（内部件）：用行为钉住它 —— 29 分钟算同会话、31 分钟转墙钟，本身就是 30 分钟的口径
})

test('④ 时间回拨：t 必须夹到 0，且 fresh 不许 > 1', () => {
  const future = new Date(NOW.getTime() + 3 * 3600_000).toISOString()   // 上次投递在"未来"
  const e = elapsed({ sessionId: 's1', turn: 2, now: NOW, last: { session: 's1', turn: 9, at: future } })
  assert.ok(e.value >= 0, `t 必须 ≥ 0，实际 ${e.value}`)
  assert.equal(e.degraded, true, '回拨必须留痕')
  assert.throws(() => freshOf({ elapsed: { unit: 'day', value: -5, degraded: true } }), /elapsed 非法/,
    '负 t 必须被 freshOf 拒绝（fresh > 1 会把排序顶穿）')
})

test('⑤ 半衰期语义：t = H ⇒ 0.5；输出恒在 (0,1]', () => {
  assert.equal(freshOf({ elapsed: { unit: 'turn', value: FRESH_PARAMS.halfLifeTurn, degraded: false } }), 0.5)
  assert.equal(freshOf({ elapsed: { unit: 'turn', value: 0, degraded: false } }), 1)
  assert.ok(freshOf({ elapsed: { unit: 'day', value: 3650, degraded: false } }) > 0, '再久也不许是 0')
})

test('⑥ 非法输入抛出（⛔ 不许静默 NaN）', () => {
  assert.throws(() => freshOf({ elapsed: { unit: 'turn', value: NaN, degraded: false } }), /elapsed 非法/)
  assert.throws(() => freshOf({ elapsed: { unit: 'turn', value: -1, degraded: true } }), /elapsed 非法/)
  assert.throws(() => freshOf({ elapsed: null }), /elapsed 非法/)
  assert.throws(() => freshOf({ elapsed: { unit: 'turn', value: 1, degraded: false } }, { halfLifeTurn: 0, halfLifeDay: 30 }), /半衰期非法/)
})
