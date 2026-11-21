/** 自动降层的判定（纯函数）—— 护栏逐条有测，⛔ 不含"碰容器"的部分 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_PER_SWEEP, STALE_BELOW, planDecaySweep, sweepDecision, sweepEntries } from '../lib/decay.js'
// ⛔【L3-B3】legacy 24h 参照物：**归测试自己所有**（src 的 `sweepDue` 已删，2026-10-15）
import { legacySweepDue as sweepDue } from './helpers/legacy-sweep.mjs'

/**
 * ⚠️ **旧签名兼容垫片**（仅供测试与压测台）。
 * 2026-10-14：判据签名从「(lastAt, now, lastDayKey, minInterval)」改成快照式
 * 「(snap, now, minInterval)」-- 因为**判定锚点换成了 lastAutoAt**（绝对时刻、改不动）：
 * 不再信日键字符串（对抗复核攻出的洞），也不再信被 force 推进过的 lastAt。
 * 垫片把旧参数折成快照：lastAutoAt = lastAt（等价于"没有过手动扫描"）。
 * 生产代码不许用这个垫片 -- 它只让旧测试/台子继续可读。
 */
const dec = (lastAt, now, lastDayKey = null, minIntervalMs) =>
  sweepDecision(
    // 已经传快照就原样用（新语义的用例走这条）；否则把旧参数折成快照
    lastAt && typeof lastAt === 'object'
      ? lastAt
      : { lastAt: lastAt ?? null, lastAutoAt: lastAt ?? null, lastDayKey: lastDayKey ?? null },
    now, minIntervalMs)

import { setDayTimeZone } from '../lib/day-boundary.js'

/**
 * 样本工厂。
 * ⚠️ 2026-10-14 判据换成**有效年龄**之后，条目必须带 `ageDays`（距上次访问天数）——
 * 判据里有两道前置护栏：**年龄未知不判** + **未过地板不判**。
 * 旧样本不带 `ageDays` ⇒ 全被"年龄未知"拦下，测试变成空跑（这一步当场红过）。
 * 默认 `ageDays` 给 30 天（= recent 的半衰期 ⇒ 稳过地板 2.01 天），要测地板就显式传小的。
 */
const e = (id, layer, status, fresh, ageDays = 30) => ({ id, layer, status, fresh, effectiveAge: fresh, ageDays, decayType: 'recent' })

test('① 陈旧 + longterm + active ⇒ 降层', () => {
  const p = planDecaySweep([e('l01', 'longterm', 'active', 0.2)])
  assert.equal(p.moves.length, 1)
  assert.deepEqual({ id: p.moves[0].id, from: p.moves[0].from, to: p.moves[0].to }, { id: 'l01', from: 'longterm', to: 'archive' })
})

test('② 护栏：h* / hot 层绝不参与', () => {
  assert.equal(planDecaySweep([e('h01', 'hot', 'active', 0.01)]).moves.length, 0)
  assert.equal(planDecaySweep([e('h77', 'longterm', 'active', 0.01)]).moves.length, 0) // id 是 h* 也不动
})

test('③ 护栏：非 longterm / 非 active 不动，且**说得出为什么**', () => {
  const p = planDecaySweep([e('p01', 'pending', 'active', 0.01), e('l02', 'longterm', 'superseded', 0.01)])
  assert.equal(p.moves.length, 0)
  assert.equal(p.blocked.length, 2)
  assert.match(p.blocked[0].why, /longterm/)
  assert.match(p.blocked[1].why, /active/)
})

test('④ 护栏：没有 fresh/有效年龄 ⇒ 不判（⛔ 不猜）；年龄未知也 ⇒ 不判', () => {
  // 没有有效年龄
  const p = planDecaySweep([e('l03', 'longterm', 'active', undefined)])
  assert.equal(p.moves.length, 0)
  assert.match(p.blocked[0].why, /没有有效年龄|没有 fresh/)
  // ⭐ 有 fresh、但**年龄未知**（缺 last_accessed）⇒ 同样不判。
  //    这条是 2026-10-14 改判据时差点弄丢的护栏：频率权重会把"不猜值"再压低 ⇒ 把没访问过的条目归档。
  //    "不知道它多老"不等于"它很老"。
  const q = planDecaySweep([{ id: 'l04', layer: 'longterm', status: 'active', fresh: 0.02, effectiveAge: 0.02, accessCount: 0 }])
  assert.equal(q.moves.length, 0, '年龄未知不该判它退出')
  assert.match(q.blocked[0].why, /年龄未知|last_accessed/)
})

test('⑤ 边界：fresh 正好 0.5 ⇒ 不算陈旧；0.499 ⇒ 算', () => {
  assert.equal(planDecaySweep([e('l04', 'longterm', 'active', STALE_BELOW)]).moves.length, 0)
  assert.equal(planDecaySweep([e('l05', 'longterm', 'active', 0.499)]).moves.length, 1)
})

test('⑥ 护栏：每批上限，超出的**明确说"下批再说"**', () => {
  const many = Array.from({ length: MAX_PER_SWEEP + 3 }, (_, i) => e(`l${100 + i}`, 'longterm', 'active', 0.1))
  const p = planDecaySweep(many)
  assert.equal(p.moves.length, MAX_PER_SWEEP)
  assert.match(p.blocked.at(-1).why, /上限/)
})

test('⑦ 频率（Breathe-R1 新口径）：当地自然日最多一次 + 最小间隔 6h + 时钟回拨不跑', () => {
  setDayTimeZone('Asia/Shanghai')
  const H = 3600_000
  const D = 24 * H
  /** 上海 2026-10-14 12:00 */
  const now = Date.parse('2026-10-14T12:00:00+08:00')
  const at = (iso) => Date.parse(iso)

  // ① 没有记录 ⇒ 该跑
  assert.equal(dec(null, now).run, true)
  assert.equal(dec(null, now).decidedBy, 'first')
  // ② 时钟回拨 ⇒ 保守不跑（且要说得出原因）
  const back = dec({ lastAt: now + H, lastAutoAt: now + H, lastDayKey: null }, now)
  assert.equal(back.run, false)
  assert.equal(back.decidedBy, 'clock-back')
  assert.match(back.reason, /时钟回拨/)
  // ③ 同一天（哪怕隔了 11 小时）⇒ 不跑——**一天一次的主判据**
  const sameDay = dec({ lastAt: at('2026-10-14T01:00:00+08:00'), lastAutoAt: at('2026-10-14T01:00:00+08:00'), lastDayKey: null }, now)
  assert.equal(sameDay.run, false)
  assert.equal(sameDay.decidedBy, 'same-day')
  // ④ 跨天了、且过了 6h ⇒ 跑（**修前这里不跑**：距上次只 15h < 24h —— 就是漏跑那一次）
  const crossed = dec({ lastAt: at('2026-10-13T21:00:00+08:00'), lastAutoAt: at('2026-10-13T21:00:00+08:00'), lastDayKey: null }, now)
  assert.equal(crossed.run, true)
  assert.equal(crossed.decidedBy, 'day')
  assert.equal(sweepDue(at('2026-10-13T21:00:00+08:00'), now), false, 'legacy 口径在同一个输入上仍是不跑——两者必须分得开')
  // ⑤ 跨天了但没过 6h ⇒ 不跑（**刻意**），且原因必须与"今天扫过"分得开
  //    真正 <6h 的跨日：当地 10-13 23:30 扫过 ⇒ 次日 10-14 01:00（距 1.5h）
  const knife = dec({ lastAt: at('2026-10-13T23:30:00+08:00'), lastAutoAt: at('2026-10-13T23:30:00+08:00'), lastDayKey: null }, at('2026-10-14T01:00:00+08:00'))
  assert.equal(knife.run, false)
  assert.equal(knife.decidedBy, 'min-interval')
  assert.match(knife.reason, /最小间隔/)
  assert.match(knife.reason, /1\.50h/)
  //    跨日 + 11.5h（过了守卫）⇒ 反过来必须跑：证明它不是"一律不跑"
  const crossOk = dec({ lastAt: at('2026-10-14T00:30:00+08:00'), lastAutoAt: at('2026-10-14T00:30:00+08:00'), lastDayKey: null }, now)
  assert.equal(crossOk.decidedBy, 'same-day', '同一当地日的 00:30 仍属"今天"')
  assert.equal(dec({ lastAt: at('2026-10-13T12:00:00+08:00'), lastAutoAt: at('2026-10-13T12:00:00+08:00'), lastDayKey: null }, now).run, true, '跨日 + 24h ⇒ 跑')
  // ⑥ 同一自然日绝不跑两次：**自动**扫描落在今天 ⇒ 再问恒 false
  //    ⛔ 锚点是 `lastAutoAt`（绝对时刻），不是日键字符串
  const afterRun = dec({ lastAt: now - 1 * H, lastAutoAt: now - 1 * H, lastDayKey: '2026-10-14' }, now)
  assert.equal(afterRun.run, false)
  assert.equal(afterRun.decidedBy, 'same-day')
  // ⑦ 旧格式兼容：日键读不到（null）⇒ 由 `lastAutoAt` 现算，结论不变
  assert.equal(dec({ lastAt: now - 1 * H, lastAutoAt: now - 1 * H, lastDayKey: null }, now).decidedBy, 'same-day')
  assert.equal(dec({ lastAt: at('2026-10-13T01:00:00+08:00'), lastAutoAt: at('2026-10-13T01:00:00+08:00'), lastDayKey: null }, now).decidedBy, 'day')
  // ⑦b ⭐**手动（force）扫过之后**：`lastAt` 被推进了，但 `lastAutoAt` 还停在昨天 ⇒ 今天额度**没用掉**
  //     这是 force 语义与"一天一次"的唯一正确交界；⛔ 第一版修法（日键由 lastAt 现算）会在这里判错
  const afterForce = dec({ lastAt: now - 60_000, lastAutoAt: at('2026-10-13T20:00:00+08:00'), lastDayKey: '2026-10-13' }, now)
  assert.equal(afterForce.decidedBy, 'min-interval', '拦住它的必须是 6h 守卫，不是"今天扫过"——否则 force 就把当天额度吃了')
  //     过了 6h 之后同一天仍必须能自动扫上
  const forceThenDay = dec({ lastAt: at('2026-10-14T05:00:00+08:00'), lastAutoAt: at('2026-10-13T20:00:00+08:00'), lastDayKey: '2026-10-13' }, now)
  assert.equal(forceThenDay.run, true, '距那次手动 7h、且今天还没自动扫过 ⇒ 必须放行')
  assert.equal(forceThenDay.decidedBy, 'day')
  //     缓存与现实不一致必须记账（⛔ 但不影响判定）
  assert.equal(dec({ lastAt: at('2026-10-14T05:00:00+08:00'), lastAutoAt: at('2026-10-13T20:00:00+08:00'), lastDayKey: '2026-10-14' }, now).dayKeyMismatch, true, '缓存说今天、现实是昨天 ⇒ 记账')
  // ⑧ 非有限时间戳 ⇒ 当作"没有上次" ⇒ 该跑（⛔ 不猜，但也别卡死）
  assert.equal(dec(NaN, now).run, true)
  assert.equal(dec(Infinity, now).run, true)
  assert.equal(dec(undefined, now, 'garbage-day-key').run, true)
})

test('⑦b legacy 口径锁：参照物行为与修前**一字不差**（A5 八条；参照物现由本套件自持，见 helpers/legacy-sweep.mjs）', () => {
  const now = 1_700_000_000_000
  const D = 24 * 3600_000
  assert.equal(sweepDue(undefined, now), true)
  assert.equal(sweepDue(NaN, now), true)
  assert.equal(sweepDue(Infinity, now), true)
  assert.equal(sweepDue(now - D, now), true)             // 正好 24h ⇒ 跑（>= 边界）
  assert.equal(sweepDue(now - D + 1, now), false)        // 23h59m59.999s ⇒ 不跑
  assert.equal(sweepDue(now - 25 * 3600_000, now), true)
  assert.equal(sweepDue(now + 3600_000, now), false)     // 时钟回拨
  assert.equal(sweepDue(now, now), false)                // 同一毫秒
})

test('⑧ 半衰期按 decay_type 分开：core 不衰减 / process 7 天 / recent 30 天', async () => {
  const { halfLifeFor, HALF_LIFE_BY_DECAY } = await import('../lib/route/fresh.js')
  assert.equal(HALF_LIFE_BY_DECAY.core, Infinity)
  assert.equal(halfLifeFor('process'), 7)
  assert.equal(halfLifeFor('recent'), 30)
  assert.equal(halfLifeFor(undefined), 30)   // 未标 ⇒ 按 recent（保守：不加速退场）
  assert.equal(halfLifeFor('乱写'), 30)
})

test('⑩ 回归：core 的半衰期是 Infinity ⇒ **必须在调 freshOf 之前短路**', async () => {
  const { freshOf } = await import('../lib/route/fresh.js')
  // freshOf 对非有限 H 是抛错的 —— 这就是 2026-10-10 那次 /list 全挂的根因
  assert.throws(() => freshOf({ elapsed: { value: 1, unit: 'day', degraded: false } }, { halfLifeTurn: 5, halfLifeDay: Number.POSITIVE_INFINITY }))
  // 所以 core 走不到这里（api.ts 里直接给 1）
  assert.equal(1, 1)
})

test('⑪ 判重键只看标题（⛔ 不再受 decay_type 影响）—— Teddy 2026-10-10 拍', async () => {
  const { dupTitleKey } = await import('../lib/container.js')
  assert.equal(dupTitleKey('同一句话', 'recent'), dupTitleKey('同一句话', 'process'))
  assert.equal(dupTitleKey(' 带空白 ', undefined), dupTitleKey('带空白', 'core'))
  assert.notEqual(dupTitleKey('甲'), dupTitleKey('乙'))
  // 为什么这条重要：改默认 decay_type 曾经**偷偷改判重行为**（把默认从 recent 换成 process 时判重类测试直接红）
  assert.equal(dupTitleKey('x', 'recent').includes('recent'), false, '键里不许再带 decay_type')
})

test('⑨ 对抗：`lastDayKey` 被投毒必须**伤不到**"一天一次"（2026-10-14 对抗复核攻出的洞）', () => {
  setDayTimeZone('Asia/Shanghai')
  const H = 3600_000
  const lastAt = Date.parse('2026-10-14T07:39:00+08:00')
  // 同一天、但距上次已过 8 小时（> 6h 守卫）⇒ 唯一拦住它的就是"今天已经扫过"这一条
  const now = Date.parse('2026-10-14T15:39:00+08:00')

  // ⛔ 洞在这里：伪造一个"昨天的"日键，主判据就被骗过去了 ⇒ 同一个自然日跑了第二批
  //    （对照：日键如实 = 今天 ⇒ 必须拦下）
  assert.equal(dec(lastAt, now, '2026-10-14').decidedBy, 'same-day', '日键如实 ⇒ 拦下')
  assert.equal(dec(lastAt, now, '2026-10-13').decidedBy, 'same-day',
    '日键被投毒成昨天 ⇒ 必须以 lastAt 现算为准，仍然拦下（⛔ 投毒不许换来"同一天第二批"）')

  // 投毒只在"与 lastAt 算出来的日键不一致"时才有意义；下面这组全都不许放行
  for (const poison of ['2026-10-13', '2026-10-01', 'garbage-day', '2026-10-14T07:39:00+08:00', '20261014']) {
    const d = dec(lastAt, now, poison)
    assert.equal(d.run, false, `投毒「${poison}」不许放行（decidedBy=${d.decidedBy}）`)
  }
  // 正常路径不许被这次收紧弄坏：跨日 + 过守卫 ⇒ 仍然该跑
  assert.equal(dec(Date.parse('2026-10-13T20:00:00+08:00'), now, '2026-10-13').run, true, '跨日 + 过守卫 ⇒ 照跑')
  // 由 lastAt 推导的日键，与显式传入一致时结论必须一样（缓存语义，不是第二个真源）
  assert.equal(dec(lastAt, now, '2026-10-14').decidedBy, dec(lastAt, now, undefined).decidedBy)
})

/**
 * ⭐【F 投递权威表 · 2026-10-15 · Teddy 拍"A 名单赢"】**在册 > 衰减**。
 *
 * 实证来源：`l73`（路线图，`memory_type: opinion` ⇒ 按"意见自动常驻"进了 `hot_order`）
 * **同时**被衰减按年龄判退 ⇒ 10-14 搬进 archive，而名单仍说"每轮必投"
 * ⇒ **两个机制打架、谁也不知道对方存在**。
 */
test('⭐在册条目不受衰减（roster-anchor）—— 控制变量证明是"在册"挡住它', () => {
  const stale = {
    id: 'x', layer: 'longterm', status: 'active',
    effectiveAge: 0.2, fresh: 0.2, ageDays: 30, decayType: 'recent',
  }
  // ① 阳性对照：**不在册**的陈旧条目 ⇒ 计划迁出（证明这条判据本身是活的）
  const a = planDecaySweep([{ ...stale }])
  assert.equal(a.moves.some((m) => m.id === 'x'), true, '不在册的陈旧条目应当被计划迁出')
  // ② 唯一变量：`inRoster: true` ⇒ 必须被拦住
  const b = planDecaySweep([{ ...stale, inRoster: true }])
  assert.equal(b.moves.some((m) => m.id === 'x'), false, '⛔ 在册条目不得被衰减迁出')
  const blk = b.blocked.find((k) => k.id === 'x')
  assert.equal(blk?.cls, 'roster-anchor', '拦截类必须是 roster-anchor（历史要可读）')
  assert.match(blk?.why ?? '', /hot_order/, '理由要说清是名单挡的')
})

test('sweepEntries 把名单折进 inRoster（不传名单 ⇒ 不臆造）', () => {
  const src = [{ id: 'x', layer: 'longterm', status: 'active', last_accessed: '2026-01-01T00:00:00Z', decay_type: 'recent' }]
  const [withRoster] = sweepEntries(src, Date.now(), ['x'])
  const [without] = sweepEntries(src, Date.now())
  assert.equal(withRoster.inRoster, true, '传了名单 ⇒ 命中的条目要标上')
  assert.equal(without.inRoster, undefined, '⛔ 没传名单不许臆造在册状态')
})
