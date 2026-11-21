import test from 'node:test'
import assert from 'node:assert/strict'
import { planNotice, dueForgetting, emptyNoticeRow, planPublicationBatch } from '../lib/publication.js'
import { planChainSweep } from '../lib/chain.js'
import { selectPromotable } from '../lib/promotion.js'

test('P7 公示：钉住剔除、到期才忘、空日也落行', () => {
  const pinned = new Set(['x2'])
  const n = planNotice(['x1', 'x2', 'x3'], pinned, 10, 3)
  assert.deepEqual(n.ids, ['x1', 'x3'])
  assert.equal(n.expireDay, 13)
  const notice = { batch: 'b1', ...n }
  assert.deepEqual(dueForgetting(notice, pinned, 12), [], '未到期不遗忘')
  assert.deepEqual(dueForgetting(notice, pinned, 13), ['x1', 'x3'])
  const pinnedLater = new Set(['x3'])
  assert.deepEqual(dueForgetting(notice, pinnedLater, 13), ['x1'], '到期时新钉的也要剔除')
  assert.deepEqual(emptyNoticeRow(11), { day: 11, ids: [], note: '今日无' })
})

test('P8 转正配额：每日上限、真会话 id、相似度闸门', () => {
  const cands = [
    { id: 'a', source_session: 's1', similarity: 0.1 },
    { id: 'b', source_session: '', similarity: 0.1 },
    { id: 'c', source_session: 's2', similarity: 0.95 },
    { id: 'd', source_session: 's3', similarity: 0.2 },
    { id: 'e', source_session: 's4', similarity: 0.2 },
  ]
  assert.deepEqual(selectPromotable(cands, 0), ['a', 'd', 'e'], '空会话/高相似被挡，最多 3 条')
  assert.deepEqual(selectPromotable(cands, 2), ['a'], '当天已转 2 条 ⇒ 只剩 1 个名额')
  assert.deepEqual(selectPromotable(cands, 3), [], '到顶不再转')
})

// ── 【P7 顺序修复 · 2026-10-19】公示批次的五条硬约束 ──────────────────
// 修前的病：先 runDueSweep 搬完、再算 plan.moves ⇒ 恒空 ⇒ 恒「今日无」。
// 修后：计划 → 上一批到期切 due → 只搬 due → 其余公示。
const TODAY = 25
const WALL = '2026-10-19'
/** 三条都进 forget 档（age=25,a state≈0.084 < θ=0.1） */
const forgetPlan = (ids = ['l1', 'l2', 'l3']) => planChainSweep({
  today: TODAY,
  H: 7,
  theta: 0.1,
  conversations: [{ convId: 'c1', lastGrownDay: 0 }],
  entries: ids.map((id) => ({ id, layer: 'longterm', decayType: 'recent', delivered: 3, convId: 'c1' })),
})

test('P7 顺序：无 prev ⇒ 只落公示、零归档（保守）', () => {
  const plan = forgetPlan()
  assert.deepEqual(plan.moves.map((m) => m.id), ['l1', 'l2', 'l3'], '夹具前提：三条都在计划里')
  const p = planPublicationBatch({ plan, pins: new Set(), prev: null, today: TODAY, wallDay: WALL, seenBatches: [] })
  assert.deepEqual(p.due, [])
  assert.deepEqual(p.override.moves, [], '⛔ 首启不许搬：没有上一批就没有“沉默=同意”')
  assert.equal(p.publishNew, true)
  assert.deepEqual(p.notice?.ids, ['l1', 'l2', 'l3'])
  assert.equal(p.notice?.expireDay, TODAY + 3)
  assert.equal(p.notice?.expireWallDay, '2026-10-26', 'N 的日历日那一半：发布墙钟日 +7')
  assert.equal(p.batch, `pub-${WALL}`)
  assert.equal(p.dueBatch, null)
})

test('P7 A：prev 未到期 ⇒ 不落新批次、零归档（不重签订阅期）', () => {
  const prev = { batch: 'pub-2026-10-18', ids: ['l1', 'l2'], publishedDay: TODAY - 1, expireDay: TODAY + 2 }
  const p = planPublicationBatch({ plan: forgetPlan(), pins: new Set(), prev, today: TODAY, wallDay: WALL, seenBatches: [prev.batch] })
  assert.deepEqual(p.due, [])
  assert.deepEqual(p.override.moves, [], '订阅期没到 ⇒ 一条都不许动')
  assert.equal(p.publishNew, false, 'A：上一批未结 ⇒ 不落新行')
  assert.equal(p.notice, null, 'A：不重签，所以没有新公示')
  assert.equal(p.waiting, 3, '积压照实报')
})

test('P7 A：活跃日到了但 7 个日历日没到 ⇒ 同样不到期', () => {
  const prev = { batch: 'pub-2026-10-16', ids: ['l1'], publishedDay: TODAY - 3, expireDay: TODAY, publishedWallDay: '2026-10-16', expireWallDay: '2026-10-23' }
  const p = planPublicationBatch({ plan: forgetPlan(), pins: new Set(), prev, today: TODAY, wallDay: WALL, seenBatches: [prev.batch] })
  assert.equal(p.prevDue, false, 'N=max(3 活跃日,7 日历日) ⇒ 墙钟日没到就不算到期')
  assert.equal(p.publishNew, false)
  assert.deepEqual(p.due, [])
})

test('P7 顺序：prev 到期 ⇒ 只搬 due，其余候选不动', () => {
  const prev = { batch: 'pub-2026-10-16', ids: ['l1', 'l2'], publishedDay: TODAY - 3, expireDay: TODAY }
  const p = planPublicationBatch({ plan: forgetPlan(), pins: new Set(), prev, today: TODAY, wallDay: WALL, seenBatches: [prev.batch] })
  assert.deepEqual(p.due, ['l1', 'l2'])
  assert.deepEqual(p.override.moves.map((m) => m.id), ['l1', 'l2'], '只搬 due')
  assert.deepEqual(p.executed, ['l1', 'l2'])
  assert.deepEqual(p.notice?.ids, ['l3'], '⛔ due 的不再重复公示；没到期的 l3 照常公示')
  assert.equal(p.dueBatch, 'due-pub-2026-10-16')
  assert.equal(p.dueDuplicate, false)
})

test('P7 顺序：due 里有新 pin ⇒ 不搬（钉住优先于到期）', () => {
  const prev = { batch: 'pub-2026-10-16', ids: ['l1', 'l2'], publishedDay: TODAY - 3, expireDay: TODAY }
  const p = planPublicationBatch({ plan: forgetPlan(), pins: new Set(['l2']), prev, today: TODAY, wallDay: WALL, seenBatches: [prev.batch] })
  assert.deepEqual(p.due, ['l1'], '新钉的 l2 在 dueForgetting 就被剔除')
  assert.deepEqual(p.executed, ['l1'])
  assert.deepEqual(p.notice?.ids, ['l3'], 'l2 被钉 ⇒ 也不进公示')
})

test('P7 顺序：due 里已重新活跃（不在计划）⇒ 不搬，但 due 账如实', () => {
  const prev = { batch: 'pub-2026-10-16', ids: ['l1', 'l9'], publishedDay: TODAY - 3, expireDay: TODAY }
  const p = planPublicationBatch({ plan: forgetPlan(), pins: new Set(), prev, today: TODAY, wallDay: WALL, seenBatches: [prev.batch] })
  assert.deepEqual(p.due, ['l1', 'l9'], '到期清单含 l9')
  assert.deepEqual(p.executed, ['l1'], '但 l9 已不在链级计划里（重新活跃）⇒ 不搬')
})

test('P7 顺序：同墙钟日二次启动 ⇒ 批次重复，不重复落行', () => {
  const plan = forgetPlan()
  const seen = [`pub-${WALL}`]
  const p = planPublicationBatch({ plan, pins: new Set(), prev: null, today: TODAY, wallDay: WALL, seenBatches: seen })
  assert.equal(p.duplicate, true)
  assert.equal(p.dueDuplicate, false)
  const p2 = planPublicationBatch({
    plan, pins: new Set(),
    prev: { batch: 'pub-2026-10-16', ids: ['l1'], publishedDay: TODAY - 3, expireDay: TODAY },
    today: TODAY, wallDay: WALL, seenBatches: ['pub-2026-10-16', 'due-pub-2026-10-16'],
  })
  assert.equal(p2.dueDuplicate, true, 'due 行已存在 ⇒ 崩溃重入不重复落账')
})

test('P7 A：连续 8 天启动，只有首次和到期日会落新批次', () => {
  const walls = ['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25', '2026-10-26']
  let prev = null
  const seen = []
  const published = []
  for (let i = 0; i < walls.length; i++) {
    const p = planPublicationBatch({
      plan: forgetPlan(), pins: new Set(), prev, today: i, wallDay: walls[i], seenBatches: seen, N: 3, calendarN: 7,
    })
    if (p.notice && !p.duplicate) {
      published.push({ day: i, batch: p.batch, ids: p.notice.ids })
      prev = { batch: p.batch, ...p.notice }
      seen.push(p.batch)
    }
    if (i > 0 && i < 7) assert.equal(p.publishNew, false, `第 ${i} 天不该重签（prev=${prev?.batch}）`)
    if (i === 3) assert.equal(p.prevDue, false, '活跃日到了但 7 天没到 ⇒ 不到期')
    if (i === 7) {
      assert.equal(p.prevDue, true, '第 7 天两个时钟都到 ⇒ 到期')
      assert.deepEqual(p.due, ['l1', 'l2', 'l3'])
      assert.equal(p.publishNew, true)
    }
  }
  assert.deepEqual(published.map((x) => x.day), [0, 7], '只允许首次 + 到期日两个批次')
  assert.equal(published[1].ids.length, 0, '到期项已进入 due，新批次应为「今日无」')
})

test('P7 A：每批 20 上限独立于 due —— 到期后下一批仍能拿满 20 个候选', () => {
  const ids = Array.from({ length: 30 }, (_, i) => `l${i + 1}`)
  const plan = planChainSweep({
    today: TODAY, H: 7, theta: 0.1,
    conversations: [{ convId: 'c1', lastGrownDay: 0 }],
    entries: ids.map((id) => ({ id, layer: 'longterm', decayType: 'recent', delivered: 3, convId: 'c1' })),
  })
  const p0 = planPublicationBatch({ plan, pins: new Set(), prev: null, today: TODAY, wallDay: WALL, seenBatches: [], N: 3, calendarN: 7 })
  assert.equal(p0.notice?.ids.length, 20, '首批只发 20')
  assert.equal(p0.waiting, 10, '剩下 10 条必须记进 waiting')
  assert.equal(p0.overLimit, 10)
  // 模拟首批到期（20 条）
  const prev = { batch: p0.batch, ...p0.notice }
  const p1 = planPublicationBatch({ plan, pins: new Set(), prev, today: TODAY + 3, wallDay: '2026-10-26', seenBatches: [p0.batch], N: 3, calendarN: 7 })
  assert.equal(p1.due.length, 20)
  assert.equal(p1.notice?.ids.length, 10, 'due 不占下一批名额；剩余 10 条一次发完')
  assert.equal(p1.waiting, 0)
})

test('P7 B1：到期条目因排序变化不在当前 moves，只要仍在 longterm 且未护栏，必须按公示搬', () => {
  const base = forgetPlan(['l1', 'l2', 'l3'])
  const plan = { ...base, moves: base.moves.filter((m) => m.id !== 'l3') }
  const prev = { batch: 'pub-2026-10-18', ids: ['l1', 'l3'], publishedDay: TODAY - 7, expireDay: TODAY - 1, expireWallDay: '2026-10-18' }
  const p = planPublicationBatch({
    plan, pins: new Set(), prev, today: TODAY, wallDay: WALL, seenBatches: [prev.batch],
    layerOf: (id) => (id === 'l3' ? 'longterm' : 'longterm'),
  })
  assert.deepEqual(p.due, ['l1', 'l3'])
  assert.deepEqual(p.override.moves.map((m) => m.id).sort(), ['l1', 'l3'], 'l3 不在当前 plan.moves，但公示过、未 pin ⇒ 必须搬')
  assert.match(p.override.moves.find((m) => m.id === 'l3')?.reason ?? '', /到期批次/)
})

test('P7 B1：已 archive / 已护栏的 due 不补 move（崩后重入/新护栏不重复搬）', () => {
  const base = forgetPlan(['l1'])
  const prev = { batch: 'pub-2026-10-18', ids: ['l1'], publishedDay: TODAY - 7, expireDay: TODAY - 1, expireWallDay: '2026-10-18' }
  const archived = planPublicationBatch({ plan: base, pins: new Set(), prev, today: TODAY, wallDay: WALL, seenBatches: [prev.batch], layerOf: () => 'archive' })
  assert.deepEqual(archived.override.moves, [], '已 archive 不重复搬；due 真值账另行处理')
})

test('P7 B1：due 补账必须让 pin 否决', () => {
  const base = forgetPlan(['l1', 'l2', 'l3'])
  const plan = { ...base, moves: base.moves.filter((m) => m.id !== 'l3') }
  const prev = { batch: 'pub-2026-10-18', ids: ['l1', 'l3'], publishedDay: TODAY - 7, expireDay: TODAY - 1, expireWallDay: '2026-10-18' }
  const p = planPublicationBatch({
    plan, pins: new Set(['l3']), prev, today: TODAY, wallDay: WALL, seenBatches: [prev.batch],
    layerOf: () => 'longterm',
  })
  assert.deepEqual(p.due, ['l1'], 'pin 在 dueForgetting 已剔除 l3')
  assert.deepEqual(p.override.moves.map((m) => m.id), ['l1'], '补账不许绕过 pin')
})

test('P7 B1：due 补账必须让链级护栏否决', () => {
  const base = forgetPlan(['l1', 'l2', 'l3'])
  const plan = {
    ...base,
    moves: base.moves.filter((m) => m.id !== 'l3'),
    tiers: base.tiers.map((t) => (t.id === 'l3' ? { ...t, tier: 'full', guarded: 'no-session' } : t)),
  }
  const prev = { batch: 'pub-2026-10-18', ids: ['l1', 'l3'], publishedDay: TODAY - 7, expireDay: TODAY - 1, expireWallDay: '2026-10-18' }
  const p = planPublicationBatch({
    plan, pins: new Set(), prev, today: TODAY, wallDay: WALL, seenBatches: [prev.batch],
    layerOf: () => 'longterm',
  })
  assert.deepEqual(p.override.moves.map((m) => m.id), ['l1'], '护栏条目不许被 synthetic move 绕过')
})
