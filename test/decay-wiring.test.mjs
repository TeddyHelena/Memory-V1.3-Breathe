/** 衰减链的接线与崩溃一致性 —— 2026-10-11 中度压测抓到的四条，逐条钉住。
 *
 *  F1 `fresh` 没接线：索引里没有 `fresh` 字段，两处调用点却读它 ⇒ 恒 undefined ⇒ 自动降层恒 0 条
 *  F2 relocate 中途抛错：已搬的条目没有审计、状态不推进 ⇒ 不可回滚 + 每次启动再吃一批
 *  F3 缺/非法 `last_accessed`：注释说"算陈旧"，实际正好卡在 0.5 边界外（recent 不降、process 降）
 *  F5 回滚非幂等：第二次调用把同一批再搬一次 ⇒ 撞「已在 longterm 层」抛错
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import test from 'node:test'
import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter } from '../lib/writer.js'
import { MAX_PER_SWEEP, QUANTILE, STALE_BELOW, explainDecay, maxPerSweepFor, planDecaySweep, sweepDecision, sweepEntries } from '../lib/decay.js'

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

import { checkSweepState, listRollbackBatches, readAudit, readIntents, readSweepState, readSweepStateCompat, readSweepStateEx, resolveGateSnapshot, rollbackBatch, rollbackLastBatch, runSweep, snapshotOf, runDueSweep } from '../lib/decay-sweep.js'
import { monitorStartup, readStartups } from '../lib/decay-monitor.js'
import { setDayTimeZone, dayKey, getDayTimeZone } from '../lib/day-boundary.js'
import { createMemoryApi } from '../lib/api.js'
import { FRESH_WHEN_UNKNOWN, effectiveAge, floorDaysFor, freshForEntry } from '../lib/route/fresh.js'

setDayTimeZone('Asia/Shanghai')

const OLD = '2026-01-01T00:00:00.000Z'          // 远早于任何半衰期 ⇒ 必陈旧
const NOW = Date.parse('2026-10-11T00:00:00.000Z')

/** 造一个只有 longterm 的容器：n 条 active + 可选几条特殊状态 */
function fixture(n = 3, { status = 'active', layer = 'longterm', decay = 'recent', access = OLD, omitAccess = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-decay-wiring-'))
  for (const l of ['hot', 'longterm', 'archive', 'pending']) fs.mkdirSync(path.join(root, l), { recursive: true })
  const entries = []
  for (let i = 0; i < n; i++) {
    const id = `l${100 + i}`
    const title = `接线样本 ${i}`
    const rel = `${layer}/${id}_${title}.md`
    const fm = ['---', `id: ${id}`, `layer: ${layer}`, `title: ${title}`, 'source: probe',
      'source_session: probe', 'source_message: m', 'created_at: 2026-01-01T00:00:00.000Z',
      'scope: global', 'tags: [probe]', 'priority: 60', 'updated: 2026-01-01', 'checksum: ""',
      `summary: ${title}`, `status: ${status}`, `decay_type: ${decay}`,
      // ⚠️ 要造"**根本没有** last_accessed"就必须**整行不写**：
      //    第一版写 `last_accessed: undefined` 是字符串，而当参数传 `access: undefined` 时
      //    解构默认值又会把它替回 OLD（JS 里显式 undefined 也触发默认值）⇒ 台子自己造了两条"陈旧"。
      ...(omitAccess ? [] : [`last_accessed: ${access}`]),
      'access_count: 1', 'lifecycle: active', '---', '', `正文 ${i}`, ''].join('\n')
    fs.writeFileSync(path.join(root, rel), fm)
    entries.push({ id, layer, title, file: rel, tags: ['probe'], priority: 60, status,
      scope: 'global', summary: title, decay_type: decay, access_count: 1, lifecycle: 'active',
      ...(omitAccess ? {} : { last_accessed: access }) })
  }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/12', version: 12, hot_order: [], entries, archive_index: {}, longterm_tags: {},
  }, null, 2))
  return root
}
const open = (root) => { const c = new MemoryContainer(root); c.load(); return c }
const writer = (c, tag = 'probe') => new MemoryWriter(c, { operator: tag })

// ══ F1 ══════════════════════════════════════════════════════════════
test('F1 ① sweepEntries 从索引条目算出**数字** fresh（不是 undefined）', () => {
  const root = fixture(3)
  const c = open(root)
  const out = sweepEntries(c.getIndex().entries, NOW)
  assert.equal(out.length, 3)
  for (const e of out) {
    assert.equal(typeof e.fresh, 'number', `${e.id} 的 fresh 必须是数字（旧实现在这里给出 undefined）`)
    assert.ok(Number.isFinite(e.fresh), `${e.id} 的 fresh 必须是有限数`)
    assert.ok(e.fresh < STALE_BELOW, `${e.id} 上次访问在 2026-01-01 ⇒ 应当陈旧`)
  }
})

test('F1 ② 回归：索引条目上就算挂着一个假的 fresh，也**不许采信**（必须现算）', () => {
  const root = fixture(1)
  const c = open(root)
  // 旧 bug 的形状：调用方读索引的 `fresh` 字段。这里故意塞一个"很新鲜"的假值。
  const idx = c.getIndex()
  idx.entries[0].fresh = 1
  const out = sweepEntries(idx.entries, NOW)
  assert.equal(out[0].fresh < STALE_BELOW, true, '必须按 last_accessed 现算，⛔ 不许读索引上的 fresh')
  assert.equal(planDecaySweep(out).moves.length, 1, '陈旧条目必须进降层计划')
})

test('F1 ③ 端到端：索引 → sweepEntries → runSweep → 真归档', () => {
  const root = fixture(2)
  const c = open(root)
  const w = writer(c)
  const out = runSweep({ root, entries: sweepEntries(c.getIndex().entries, NOW), now: NOW, force: true,
    relocate: (id, layer, o) => w.relocate(id, layer, o) })
  assert.equal(out.ran, true)
  assert.equal(out.archived.length, 2, '两条陈旧条目都该被归档（旧实现在这里是 0 条）')
  assert.equal(open(root).entryMeta('l100').layer, 'archive')
})

// ══ F3 ══════════════════════════════════════════════════════════════
test('F3 ① 缺 / 非法 last_accessed ⇒ 一律不猜：fresh 恒 = FRESH_WHEN_UNKNOWN（不随 decay_type 变）', () => {
  for (const dt of ['recent', 'process', undefined, '乱写']) {
    assert.equal(freshForEntry(undefined, dt, NOW), FRESH_WHEN_UNKNOWN, `缺 last_accessed + ${dt} ⇒ 取不猜值`)
    assert.equal(freshForEntry('不是日期', dt, NOW), FRESH_WHEN_UNKNOWN, `非法 last_accessed + ${dt} ⇒ 取不猜值`)
  }
  assert.equal(FRESH_WHEN_UNKNOWN < STALE_BELOW, false, '不猜值必须**不**构成"陈旧"（否则等于替用户判废）')
  assert.equal(freshForEntry(undefined, 'core', NOW), 1, 'core 不衰减，仍走短路')
})

test('F3 ② 缺 last_accessed 的条目不会被降层（旧实现里 process 会被降——那才是 bug）', () => {
  const root = fixture(2, { omitAccess: true, decay: 'process' })
  const c = open(root)
  const rows = sweepEntries(c.getIndex().entries, NOW)
  assert.equal(rows.length, 2, '样本必须真的在索引里（否则本测是空跑）')
  for (const r of rows) assert.equal(r.fresh, FRESH_WHEN_UNKNOWN, `${r.id} 没有 last_accessed ⇒ 取不猜值（旧实现在 process 上给 0.051 ⇒ 会被降层）`)
  assert.equal(planDecaySweep(rows).moves.length, 0)
})

// ══ F2 ══════════════════════════════════════════════════════════════
test(`F2 relocate 中途抛错：已搬的条目**每条都有审计**、状态照推、异常照抛`, () => {
  const N = 25
  const root = fixture(N)
  const c = open(root)
  const w = writer(c)
  let n = 0
  const boom = (id, layer, o) => { n++; if (n === 5) throw new Error('注入：第 5 条写入失败'); return w.relocate(id, layer, o) }
  assert.throws(() => runSweep({ root, entries: sweepEntries(c.getIndex().entries, NOW), now: NOW, force: true, relocate: boom }),
    /注入：第 5 条写入失败/, '扫描必须如实抛错，⛔ 不许吞掉当成功')

  const moved = open(root).getIndex().entries.filter((e) => e.layer === 'archive').map((e) => e.id)
  const audit = readAudit(root)
  assert.equal(moved.length, 4, '失败前确实搬走了 4 条（部分成功）')
  assert.equal(audit.length, moved.length, `已搬的 ${moved.length} 条必须**每条都有审计**（旧实现这里是 0 条 ⇒ 撤不回）`)
  assert.deepEqual(audit.map((a) => a.id).sort(), moved.sort(), '审计里的 id 必须正好是搬走的那 4 条')

  const st = readSweepState(root)
  assert.equal(st?.lastAt, NOW, '状态文件必须推进到本次（旧实现不推进 ⇒ 每次启动再搬一批）')
  assert.equal(st?.lastCount, 4, '状态里记的条数 = 实际搬走的条数')

  const rb = rollbackLastBatch({ root, relocate: (id, layer, o) => w.relocate(id, layer, o) })
  assert.equal(rb.rolledBack.length, 4, '这 4 条必须能被整体回滚撤掉（旧实现撤不动）')
})

test('F2 ② 失败后同日不再重来（状态已推进 ⇒ 一天一次生效）', () => {
  const root = fixture(25)
  const c = open(root)
  const w = writer(c)
  let n = 0
  const boom = (id, layer, o) => { n++; if (n === 5) throw new Error('注入'); return w.relocate(id, layer, o) }
  assert.throws(() => runSweep({ root, entries: sweepEntries(c.getIndex().entries, NOW), now: NOW, force: true, relocate: boom }))
  const again = runSweep({ root, entries: sweepEntries(c.getIndex().entries, NOW), now: NOW + 1000, relocate: boom })
  assert.equal(again.ran, false, '同一天第二次必须不跑（否则就是"每次启动再吃几条"的滚雪球）')
})

// ══ F5 ══════════════════════════════════════════════════════════════
test('F5 回滚幂等：第二次是空操作（旧实现会再搬一次 ⇒ 抛 INVALID_INPUT ⇒ HTTP 500）', () => {
  const root = fixture(2)
  const c = open(root)
  const w = writer(c)
  runSweep({ root, entries: sweepEntries(c.getIndex().entries, NOW), now: NOW, force: true, relocate: (id, l, o) => w.relocate(id, l, o) })
  const first = rollbackLastBatch({ root, relocate: (id, l, o) => w.relocate(id, l, o) })
  assert.equal(first.rolledBack.length, 2)
  const second = rollbackLastBatch({ root, relocate: (id, l, o) => w.relocate(id, l, o) })
  assert.equal(second.rolledBack.length, 0, '第二次必须空操作，⛔ 不许抛、也不许顺手去撤更早的一批')
  assert.equal(open(root).entryMeta('l100').layer, 'longterm', '层必须停在 longterm（没被二次搬动）')
})

// ══ 批次号 ══════════════════════════════════════════════════════════
test('批次号：同一毫秒内两次扫描不许并成一批（否则一次回滚会撤掉两批）', () => {
  const root = fixture(2)
  const c = open(root)
  const w = writer(c)
  const rel = (id, l, o) => w.relocate(id, l, o)
  runSweep({ root, entries: sweepEntries(c.getIndex().entries, NOW), now: NOW, force: true, limit: 1, relocate: rel })
  const b1 = readSweepState(root)?.lastBatch
  runSweep({ root, entries: sweepEntries(c.getIndex().entries, NOW), now: NOW, force: true, limit: 1, relocate: rel })
  const b2 = readSweepState(root)?.lastBatch
  assert.notEqual(b1, b2, `两次扫描的批次号必须不同（拿到 ${b1} / ${b2}）`)
  assert.equal(readSweepState(root)?.lastCount, 1)
})

// ══ 上限与护栏的既有口径不许被这次改动带偏 ══════════════════════════════════
test('回归：上限与护栏仍然生效', () => {
  const root = fixture(MAX_PER_SWEEP + 3)
  const c = open(root)
  const w = writer(c)
  const out = runSweep({ root, entries: sweepEntries(c.getIndex().entries, NOW), now: NOW, force: true, relocate: (id, l, o) => w.relocate(id, l, o) })
  assert.equal(out.archived.length, MAX_PER_SWEEP, `每批上限 ${MAX_PER_SWEEP} 条`)
  assert.ok(out.blocked >= 3, '超出上限的必须被拦下并计数（⛔ 不静默）')
  const hot = fixture(1, { layer: 'hot' })
  assert.equal(planDecaySweep(sweepEntries(open(hot).getIndex().entries, NOW)).moves.length, 0, 'hot 层绝不参与')
  const sup = fixture(1, { status: 'superseded' })
  assert.equal(planDecaySweep(sweepEntries(open(sup).getIndex().entries, NOW)).moves.length, 0, 'superseded 绝不动')
})

// ══ 【Breathe-R1 · 2026-10-14】扫描门槛改口径：当地自然日 + 最小间隔 6h ═══════
//  这三条对着"修前会静默漏跑"那个缺陷：判据换成人话就是
//  「同一自然日只跑一次」＋「跨日后 6h 内不重复跑」＋「force 不占当天额度」。
{
  const H = 3600 * 1000
  const D = 24 * H
  /** 当地 2026-10-14 12:00（上海）*/
  const T_1014_1200 = Date.parse('2026-10-14T12:00:00+08:00')

  test('R1 ① 同一天第二次扫描不跑；跨日后跑，且状态里的 lastDayKey 跟着前进', () => {
    const root = fixture(3)
    const c = open(root)
    const w = writer(c)
    const deps = (now) => ({ root, entries: sweepEntries(c.getIndex().entries, now), relocate: (id, layer, o) => w.relocate(id, layer, o), now })

    // 第一次：无记录 ⇒ 跑
    const r1 = runSweep(deps(T_1014_1200))
    assert.equal(r1.ran, true)
    const st1 = readSweepState(root)
    assert.equal(st1.lastDayKey, '2026-10-14', '自动扫描必须把"归属日键"落盘')

    // 第二次：同一自然日、隔 2 小时 ⇒ **不跑**（主判据），且原因说得出
    const r2 = runSweep(deps(T_1014_1200 + 2 * H))
    assert.equal(r2.ran, false)
    assert.equal(r2.decidedBy, 'same-day')
    assert.match(r2.reason, /今天已经扫过/)

    // 第三次：次日（跨自然日）、距上次 20h（过 6h 守卫）⇒ 跑，lastDayKey 前进
    const r3 = runSweep(deps(T_1014_1200 + 20 * H))
    assert.equal(r3.ran, true)
    assert.equal(r3.decidedBy, undefined, '跑了就不带 decidedBy（那是"没跑"的读数）')
    assert.equal(readSweepState(root).lastDayKey, '2026-10-15')
  })

  test('R1 ② 旧状态文件（没有 lastDayKey）能判定，且新写回自动补上这个字段', () => {
    const root = fixture(3)
    const c = open(root)
    const w = writer(c)
    // 造一份**修前格式**的状态：只有 lastAt/lastCount/lastBatch
    const lastAt = T_1014_1200 - 18 * H // 当地 10-13 18:00 ⇒ 跨日 + 过 6h
    fs.writeFileSync(path.join(root, '.decay-sweep.json'), JSON.stringify({ lastAt, lastCount: 0, lastBatch: 'sweep-old' }), 'utf-8')
    assert.equal(readSweepState(root).lastDayKey, undefined, '这是旧格式（没有该字段）')

    // 兼容读法是内部件（不导出）⇒ 不直接测它，改测**可观测的行为**：
    //   判断必须吃"由 lastAt 现算出来的日键"。反证：把 lastAt 挪进同一天，同一组输入要变成 same-day。
    assert.equal(dec(T_1014_1200 - 18 * H, T_1014_1200, undefined).decidedBy, 'day')
    assert.equal(dec(T_1014_1200 - 2 * H, T_1014_1200, undefined).decidedBy, 'same-day')
    assert.equal(readSweepState(root).lastDayKey, undefined, '读的时候不许顺手改写文件')

    // 判定：按 lastAt 现算日键 ⇒ 跨日且过守卫 ⇒ 跑
    assert.equal(dec(lastAt, T_1014_1200, undefined).run, true)
    const out = runSweep({ root, entries: sweepEntries(c.getIndex().entries, T_1014_1200), relocate: (id, layer, o) => w.relocate(id, layer, o), now: T_1014_1200 })
    assert.equal(out.ran, true)
    assert.equal(readSweepState(root).lastDayKey, '2026-10-14', '写回时要把缺失的字段补上')

    // 极端：状态文件是坏 JSON ⇒ 读成 null（不抛），按"没有上次"处理
    fs.writeFileSync(path.join(root, '.decay-sweep.json'), '{ 坏掉的', 'utf-8')
    assert.equal(readSweepState(root), null)
    assert.equal(dec(undefined, T_1014_1200, undefined).run, true)
  })

  test('R1 ③ force 扫描**不占**当天自动额度；且"缓存与现实不一致"必须被如实记账，⛔ 不许靠它拦人', () => {
    const root = fixture(3)
    const c = open(root)
    const w = writer(c)
    const lastAt = T_1014_1200 - D // 当地 10-13 12:00
    // 起点两份状态文件都**自洽**（lastAt 与 lastDayKey 同一天）
    fs.writeFileSync(path.join(root, '.decay-sweep.json'),
      JSON.stringify({ lastAt, lastCount: 0, lastBatch: 'sweep-prev', lastDayKey: '2026-10-13', lastAutoAt: lastAt }), 'utf-8')
    const deps = (now, force) => ({ root, entries: sweepEntries(c.getIndex().entries, now), relocate: (id, layer, o) => w.relocate(id, layer, o), now, ...(force ? { force: true } : {}) })

    // ① force 跑：跑得起来，且**不把今天标成"已扫"**
    const forced = runSweep(deps(T_1014_1200, true))
    assert.equal(forced.ran, true)
    assert.equal(forced.forced, true)
    assert.equal(readSweepState(root).lastDayKey, '2026-10-13', 'force 不许把今天标成"已扫"（对账面要跟着 lastAutoAt）')
    assert.equal(readSweepState(root).lastAutoAt, lastAt, 'force 不许推进 lastAutoAt（当天额度还在）')
    // ⚠️ 于是状态文件在这个瞬间是**不自洽**的：lastAt 已推进到 10-14，而缓存日键还写着 10-13。
    //    ⛔ 这是刻意的（force 不占额度）；关键是判据**不许采信那个缓存**，见 ②。

    // ② force 之后 1 分钟的一次**非强制**扫描：能拦住它的只有 **6h 最小间隔**（真实时间闸），
    //    ⛔ 绝不许是"今天已经扫过"——那才是"force 顶掉当天自动扫描"那个 bug 的指纹。
    const auto = runSweep(deps(T_1014_1200 + 60_000))
    assert.equal(auto.ran, false)
    assert.notEqual(auto.decidedBy, 'same-day', 'force 顶掉了当天自动扫描 = 又一处静默漏跑')
    assert.equal(auto.decidedBy, 'min-interval')

    // ③ 真正的不变量：**force 之后当天仍然必须能自动扫上**（距 force 那次 8h，过了 6h 守卫）
    const later = runSweep(deps(T_1014_1200 + 8 * H))
    assert.equal(later.ran, true, 'force 之后当天仍必须能自动扫上')
    assert.equal(readSweepState(root).lastDayKey, '2026-10-14')
    // ④ 这时当天额度才真正用掉
    assert.equal(runSweep(deps(T_1014_1200 + 9 * H)).decidedBy, 'same-day')

    // ⑤ 状态文件被手改/缓存过期 ⇒ 判据**只看 lastAt**，并把不一致如实记账
    //    （前一天：我把缓存写成"今天"，现实是"昨天" ⇒ 必须按现实判成跨日，且 dayKeyMismatch 为真）
    const root2 = fixture(3)
    const c2 = open(root2)
    const w2 = writer(c2)
    const at1013 = lastAt   // 真锚点：10-13 12:00（而缓存日键被写成 10-14）
    fs.writeFileSync(path.join(root2, '.decay-sweep.json'),
      JSON.stringify({ lastAt, lastCount: 0, lastBatch: 'p', lastDayKey: '2026-10-14', lastAutoAt: at1013 }), 'utf-8')   // 缓存说谎
    const r = runSweep({ root: root2, entries: sweepEntries(c2.getIndex().entries, T_1014_1200), relocate: (id, layer, o) => w2.relocate(id, layer, o), now: T_1014_1200 })
    assert.equal(r.ran, true, '缓存说"今天扫过"、现实是昨天 ⇒ 必须按现实判成跨日（照跑）')
    assert.equal(r.decidedBy, undefined, '跑了就不带 decidedBy')
    // 判定侧（纯函数）也要能看见这次不一致
    const decided = dec(lastAt, T_1014_1200, '2026-10-14')
    assert.equal(decided.dayKeyMismatch, true, '缓存与现算不一致必须记账')
    assert.equal(decided.lastDayKey, '2026-10-13', '记账之外的字段一律用现算值')
  })

test('R2 ③ 启动路径必须用**兼容读**：旧格式状态（缺 lastAutoAt）不许让"一天一次"失效', () => {
  // 现场 bug（2026-10-14 实测）：10-14 07:39 扫过；14:31 重启**又扫了一遍**。
  // 根因：index.ts 当时用 `readSweepState`（原始读）⇒ 旧文件没有 `lastAutoAt`
  //       ⇒ snapshotOf 给出 undefined ⇒ sweepDecision 里 autoKey=null
  //       ⇒ "今天已经扫过"整条判据被跳过，退化成"每 6h 可跑一次"。
  const root = fixture(2)
  const lastAt = T_1014_1200 - 5 * H // 当地 10-14 07:00（同一天）
  fs.writeFileSync(path.join(root, '.decay-sweep.json'),
    JSON.stringify({ lastAt, lastCount: 0, lastBatch: 'legacy' }), 'utf-8') // ⛔ 刻意不写 lastAutoAt / lastDayKey
  const c = open(root)
  const w = writer(c)
  const out = runSweep({
    root, entries: sweepEntries(c.getIndex().entries, T_1014_1200),
    relocate: (id, layer, o) => w.relocate(id, layer, o), now: T_1014_1200,
    snap: snapshotOf(readSweepStateCompat(root)),   // ← 启动路径的读法
  })
  assert.equal(out.ran, false, '⛔ 同一自然日已扫过 ⇒ 不许再跑（跨了 6h 也不行）')
  assert.equal(out.decidedBy, 'same-day')
})
}

// ══ 【Breathe-R1】HTTP 面：三个衰减端点的**可达性**与状态读取（真 handler，不起服务）════
//  ⚠️ 这几条钉的是**可达性**：路由注册语句一旦被挪进请求分发块（`if (method === ...)` 那一层），
//     注册就永远不会执行（分发要靠 `routes.find` 找它们），端点变成静默 404 ——
//     而面板那行「今天自动归档 M 条 · 撤销」正是靠它，坏了也不报错。
//  📌 诚实标注：2026-10-14 我一度以为**真发生过**这件事并据此提交，后被线上复核**证伪**
//     （三个端点一直是好的；我那次探针跑在 `npm run verify` 删空 `lib/` 的窗口里）。
//     这条钉子保留 —— 它防的是"以后真被挪进去"，与那次误判无关。
import { EventEmitter } from 'node:events'

const apiRequest = async (handler, method, url, rest, body) => {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:50761' }
  let status = 0
  let payload = ''
  const res = { writeHead(code) { status = code }, end(v) { payload = v ?? '' } }
  handler(req, res, rest)
  if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
  req.emit('end')
  await new Promise((r) => setImmediate(r))
  return { status, body: payload ? JSON.parse(payload) : null }
}

test('R1 ④ 衰减三路由必须**注册在函数层**（曾经的 404 回归钉子）', () => {
  const root = fixture(2)
  const c = open(root)
  const { routes } = createMemoryApi(c, { prefix: '/api/memory', allowEdit: true, containerRoot: root, writer: writer(c) })
  for (const [method, path] of [['GET', '/decay-state'], ['POST', '/decay-sweep'], ['POST', '/decay-rollback']]) {
    assert.ok(routes.some((r) => r.path === path && r.method === method), `${method} ${path} 必须注册（嵌进 handler 里就等于 404）`)
  }
})

test('R1 ⑤ /decay-state 真 handler：读出 lastAt/lastCount/batch/rolledBack（含旧格式状态）', async () => {
  const root = fixture(2)
  const st = { lastAt: 1_760_000_000_000, lastCount: 7, lastBatch: 'sweep-20261014120000', lastDayKey: '2026-10-14' }
  fs.writeFileSync(path.join(root, '.decay-sweep.json'), JSON.stringify(st), 'utf-8')
  const c = open(root)
  const { handler } = createMemoryApi(c, { prefix: '/api/memory', allowEdit: true, containerRoot: root, writer: writer(c) })
  const r = await apiRequest(handler, 'GET', '/api/memory/decay-state', '/decay-state')
  assert.equal(r.status, 200)
  assert.equal(r.body.data.lastAt, st.lastAt)
  assert.equal(r.body.data.lastCount, 7)
  assert.equal(r.body.data.batch, st.lastBatch)
  // ⛔ 本轮**故意不改**这个接口的形状：UI 与类型定义都按这四个键读，
  //    "按天累计"是另一条待拍口径（R2），别顺手在这里加字段。
  assert.deepEqual(Object.keys(r.body.data).sort(), ['batch', 'lastAt', 'lastCount', 'rolledBack'])

  // 旧格式（没有 lastDayKey）也要读得出来 —— 口径改了不影响接口形状
  fs.writeFileSync(path.join(root, '.decay-sweep.json'), JSON.stringify({ lastAt: 1, lastCount: 0, lastBatch: 'old' }), 'utf-8')
  const r2 = await apiRequest(handler, 'GET', '/api/memory/decay-state', '/decay-state')
  assert.equal(r2.status, 200)
  assert.equal(r2.body.data.batch, 'old')
})

test('R1 ⑥ /decay-sweep 真 handler：走的是新门槛（同日第二次 ⇒ ran=false 且说得出原因）', async () => {
  const root = fixture(3)
  const c = open(root)
  const { handler } = createMemoryApi(c, { prefix: '/api/memory', allowEdit: true, containerRoot: root, writer: writer(c) })
  const first = await apiRequest(handler, 'POST', '/api/memory/decay-sweep', '/decay-sweep', {})
  assert.equal(first.status, 200)
  assert.equal(first.body.data.ran, true, '首次应跑')
  assert.equal(first.body.data.forced, false)
  // ⚠️ 这条断言用的是**真时钟**（handler 不传 now）⇒ 第二次必然落在同一天
  const second = await apiRequest(handler, 'POST', '/api/memory/decay-sweep', '/decay-sweep', {})
  assert.equal(second.status, 200)
  assert.equal(second.body.data.ran, false, '同一天第二次不许再跑')
  assert.equal(second.body.data.decidedBy, 'same-day')
  // force 通道：仍然能强制跑，且不占当天额度
  const forced = await apiRequest(handler, 'POST', '/api/memory/decay-sweep', '/decay-sweep', { force: true })
  assert.equal(forced.status, 200)
  assert.equal(forced.body.data.ran, true)
  assert.equal(forced.body.data.forced, true)
  assert.equal(readSweepState(root).lastDayKey, new Date().toLocaleDateString('sv-SE'), 'force 不许把归属日键写成"今天"以外的值；这条只要求它仍是今天（非 force 那次写的）')
})

// ══ 【2026-10-14】衰减机制"必须真的会动"——防死代码的验收钉 ══════════════════
// 背景：判据从纯年龄 `fresh` 换成**有效年龄**（纯年龄 × 频率权重，只降不升）。
// 为什么换：真身实测纯年龄的 p50=0.98、陈旧线 0.5 落在**空档**里 ⇒ 判据恒不触发，
//           机制全绿但一条都不动（Teddy 原话："哪怕全绿也是一串死代码"）。
test('R2 ① 机制必须真的会动：年老低频件退场、年轻高频件留下（⛔ 防死代码）', () => {
  // ⚠️ **数学事实先说清**（试算出来的，别绕）：
  //    0.5 这条线由**纯年龄**主导（年龄 > H 就自动 < 0.5），频率只在半径内微调
  //    ⇒ **同龄条目不可能"一个该退、一个该留"**（纯年龄相同，乘子比值最大只有 6.67 倍，
  //      想分开需要年龄超过 2.8 个半衰期，那时候两个都已经该退了）。
  //    所以正确的语义是**跨年龄比较**：**年老但低频**该退、**年轻但高频**该留。
  //    频率权重的作用是**把这条线往"该退"的方向推**，让判据在真身里够得着——
  //    真身实测：纯年龄 min=0.61、判据恒不触发；加频率后 5 条越线（见 fresh.ts 注释）。
  const mk = (id, ageDays, cnt) => {
    const fresh = Math.pow(2, -ageDays / 30)   // H=30 天
    return { id, layer: 'longterm', status: 'active', fresh, effectiveAge: effectiveAge(fresh, cnt), accessCount: cnt, ageDays, decayType: 'recent' }
  }
  const rows = [
    mk('l_never', 181, 0),        // 半年没碰、从没被想起
    mk('l_rare', 181, 30),        // 半年没碰、只被想起 30 轮
    mk('l_fresh', 12, 601),       // 12 天前才碰过、被想起 601 轮
  ]
  const p = planDecaySweep(rows)
  const ids = p.moves.map((m) => m.id)
  assert.ok(p.moves.length > 0, '⭐ 机制必须产出动作——恒 0 就是死代码（这正是本版要修的）')
  assert.ok(ids.includes('l_never'), '半年没碰、从没被想起 ⇒ 必须退场')
  assert.ok(ids.includes('l_rare'), '半年没碰、低频 ⇒ 该退场')
  assert.ok(!ids.includes('l_fresh'), '12 天前碰过、高频 601 轮 ⇒ **不许**退场')
  // 理由串必须说得出两个数（纯年龄 / 被想起几轮），便于事后复盘
  const why = p.moves.find((m) => m.id === 'l_never').reason
  assert.match(why, /有效=/)
  assert.match(why, /纯年龄=/)
  assert.match(why, /被想起 0 轮/)
})

test('R2 ② 地板：刚写、还没被想起的条目**不许**被频率权重误杀', () => {
  // 频率权重是"只降不升"的 ⇒ 一条 0.01 天前刚写、count=0 的条目会被算成极低有效年龄。
  // 地板（H × FRESH_FLOOR_RATIO = 30 × 0.067 ≈ 2.01 天）必须把它挡住。
  const newborn = { id: 'l_new', layer: 'longterm', status: 'active', fresh: 1, effectiveAge: 1e-9, accessCount: 0, ageDays: 0.01, decayType: 'recent' }
  const p = planDecaySweep([newborn])
  assert.equal(p.moves.length, 0, '⭐ "还没来得及被想起" ≠ "没价值"——刚写的不许退场')
  assert.match(p.blocked[0].why, /未过地板/)
  // 对照：同样 count=0，但已过地板 ⇒ 该退场（证明地板不是"一概不动"）
  const oldButNeverSeen = { ...newborn, id: 'l_old', ageDays: 30, fresh: 0.125, effectiveAge: effectiveAge(0.125, 0) }
  const p2 = planDecaySweep([oldButNeverSeen])
  assert.equal(p2.moves.length, 1, '过了地板的低 count 条目应该退场（否则机制又不可达了）')
})

// ══ 【2026-10-14】三道缺失的闸门 —— 每条都要有"能红"的判据 ══════════════════
test('⭐ 审计文件被删空 ⇒ **日志的 `moved` 段顶上来**（自愈退役后由它堵崩溃缝）', () => {
  const root = fixture(3)
  const c = open(root)
  const w = writer(c)
  const deps = (now) => ({ root, entries: sweepEntries(c.getIndex().entries, now), relocate: (id, layer, o) => w.relocate(id, layer, o), now })
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  const out = runSweep(deps(T))
  assert.ok(out.archived.length > 0, '先得真搬几条（否则本测空跑）')
  // 造"崩溃现场"：搬过的那些，审计行**全删**，只留意图
  fs.writeFileSync(path.join(root, '.decay-audit.jsonl'), '', 'utf-8')
  // ⛔【L4 步③c 改写 · 2026-10-15】修前这里断言「审计 0 条」，然后靠自愈补回来。
  //   **日志时代这条前提不再成立** —— 搬过的条目，日志里**已经有 `moved`** ⇒
  //   `readAudit`（旧文件 ∪ 日志）**照样读得到** ⇒ **自愈成了冗余**（这就是 L4 的收益）。
  //   ⇒ 判据改成测**这个新事实**，⛔ 不是把红改成绿。
  assert.equal(readAudit(root).length, out.archived.length, '⭐ 审计文件删空 ⇒ 日志的 moved 段顶上来（⛔ 不该再是 0）')
  // ⛔【L4 步③c-2】自愈已退役（启动调用已摘、本体已删）⇒ 本测只测**取代它的那条行为**。
  // ⭐【L4 步③c-3 的**能红判据**】停写之后，扫描**不再落任何意图** ——
  //   而"打算搬"这件事没丢：它在**日志的 `intent` 记录**里（与它是同一件事）。
  //   ⛔ 修前这条会红（那时还写意图文件）⇒ 正是"能红"该有的样子。
  assert.equal(readIntents(root).length, 0, '⭐ 停写后：扫描不再落意图（日志的 step 段取代了它）')
})

test('G2 状态一致性自检：四种不一致都必须报出来', () => {
  const now = Date.parse('2026-10-14T12:00:00+08:00')
  // ⚠️ lastBatch 必须用**合规批次号**：新加的"回滚锚形状校验"会抓假批次（第一版测试用 'b' 就红了）
  const okState = { lastAt: now - 3600_000, lastAutoAt: now - 3600_000, lastCount: 3, lastBatch: 'sweep-20261014063122451', lastDayKey: '2026-10-14' }
  assert.deepEqual(checkSweepState(okState, now), [], '自洽的状态不许报问题（否则这道闸门天天喊狼来了）')
  // ① 【F5 修误报】lastAutoAt=0 是**代码自己写的合法态**（force 首次跑的占位）⇒ **不该报**
  assert.deepEqual(checkSweepState({ ...okState, lastAutoAt: 0 }, now), [], 'lastAutoAt=0 是合法 force 首跑态，不许误报')
  // ①b 真缺失（undefined）才该报
  assert.ok(checkSweepState({ ...okState, lastAutoAt: undefined }, now).some((x) => /lastAutoAt 缺失|失去依托/.test(x)), '真缺 lastAutoAt 必须报')
  // ② lastDayKey 与 lastAutoAt 现算不符（对账面被改）
  assert.ok(checkSweepState({ ...okState, lastDayKey: '2026-10-01' }, now).some((x) => /不一致/.test(x)), '对账面不符必须报')
  // ③ lastAutoAt 晚于 lastAt（不可能）
  assert.ok(checkSweepState({ ...okState, lastAutoAt: now }, now).some((x) => /晚于/.test(x)), '自动晚于任何一次必须报')
  // ④ lastAt 在未来（时钟回拨过）
  assert.ok(checkSweepState({ ...okState, lastAt: now + 3600_000 }, now).some((x) => /未来/.test(x)), '时钟回拨必须报')
  // 空状态 = 首启，不算问题
  assert.deepEqual(checkSweepState(null, now), [], '没有状态文件 = 首启，不该报问题')
})

test('G3 搬运后置校验：索引层与目标层不符 ⇒ 当场抛（静默漂移变红）', () => {
  const root = fixture(3)
  const c = open(root)
  const w = writer(c)
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  // readLayer 谎报"还在 longterm" ⇒ 模拟索引没跟上（静默漂移）
  assert.throws(
    () => runSweep({ root, entries: sweepEntries(c.getIndex().entries, T), relocate: (id, layer, o) => w.relocate(id, layer, o), now: T, readLayer: () => 'longterm' }),
    /\[G3\] 搬运后置校验失败/,
    '⛔ 索引与目标层不符必须抛，不许静默过去',
  )
  // 不给 readLayer ⇒ 保持旧行为（不校验），不因为加了闸门就改变既有调用方的契约
  const root2 = fixture(3)
  const c2 = open(root2)
  const w2 = writer(c2)
  const out = runSweep({ root: root2, entries: sweepEntries(c2.getIndex().entries, T), relocate: (id, layer, o) => w2.relocate(id, layer, o), now: T })
  assert.equal(out.ran, true, '不传 readLayer 时行为不变')
})

test('G2 修①：自检必须看**原始**状态——兼容读会把缺失字段抹平（那道检查会白装）', () => {
  const now = Date.parse('2026-10-14T15:00:00+08:00')
  const root = fixture(1)
  // 旧格式：只有 lastAt（今天真出过事的那种）
  fs.writeFileSync(path.join(root, '.decay-sweep.json'),
    JSON.stringify({ lastAt: Date.parse('2026-10-14T07:39:00+08:00'), lastCount: 0, lastBatch: 'sweep-20261014063122451' }), 'utf-8')
  const raw = readSweepState(root)
  const compat = readSweepStateCompat(root)
  assert.ok(checkSweepState(raw, now).some((x) => /lastAutoAt/.test(x)), '原始读必须报出"缺 lastAutoAt"')
  assert.deepEqual(checkSweepState(compat, now), [], '兼容读已被兜底 ⇒ 报不出来（这就是为什么必须传原始读）')
  // 反向：这份"兼容读报 0 条"正是把 G2 装成白装的陷阱 —— 用断言把它钉住
  assert.notDeepEqual(checkSweepState(raw, now), checkSweepState(compat, now), '⛔ 两种读法的结论必须不同，否则说明兜底把自检吃了')
})

// ══ 【2026-10-14 对抗验证 A 的修法】G1 硬化 —— 八条攻破逐条钉住 ══════════════
test('G2 硬化① F1：状态文件"存在但坏了"必须与"没有文件"区分开（否则自检一片安静）', () => {
  const now = Date.parse('2026-10-14T12:00:00+08:00')
  const root = fixture(1)
  // 没有文件 ⇒ 首启 ⇒ 不该报
  assert.deepEqual(checkSweepState(readSweepStateEx(root).state, now, { corrupt: readSweepStateEx(root).corrupt }), [], '没有文件 = 首启，不报')
  // 有文件但 JSON 坏 ⇒ **必须报**（修前 readSweepState 也返回 null ⇒ 自检 `[]` ⇒ 闸门当首启照跑）
  fs.writeFileSync(path.join(root, '.decay-sweep.json'), '{坏掉的', 'utf-8')
  const ex = readSweepStateEx(root)
  assert.equal(ex.corrupt, true, '必须能识别出"坏"')
  assert.equal(ex.missing, false)
  assert.ok(checkSweepState(ex.state, now, { corrupt: ex.corrupt }).some((x) => /读不出来/.test(x)), '⛔ 坏了必须喊，不许当首启')
  // lastAt 形状非法也算坏
  fs.writeFileSync(path.join(root, '.decay-sweep.json'), JSON.stringify({ lastAt: 'abc' }), 'utf-8')
  assert.equal(readSweepStateEx(root).corrupt, true, 'lastAt 形状非法 ⇒ 算坏')
})

test('G2 硬化② F2：极端时间戳不许让自检抛（修前抛 RangeError 被空 catch 吞成零日志）', () => {
  const now = Date.parse('2026-10-14T12:00:00+08:00')
  // 8.64e15 是 Date 的上限；超过它就 throw RangeError
  const insane = { lastAt: 8.64e15 + 1, lastAutoAt: 8.64e15 + 1, lastCount: 0, lastBatch: '', lastDayKey: '' }
  let threw = null; let issues = null
  try { issues = checkSweepState(insane, now) } catch (e) { threw = e }
  assert.equal(threw, null, '⛔ 自检绝不许抛（抛了就被上层 catch 吞掉，等于零信号）')
  assert.ok(issues.length > 0, '而且必须报出来')
})

test('G2 硬化③ F4：回滚锚（第三种语义）必须参审', () => {
  const now = Date.parse('2026-10-14T12:00:00+08:00')
  const ok = { lastAt: now - 3600_000, lastAutoAt: now - 3600_000, lastCount: 3, lastBatch: 'sweep-20261014063122451', lastDayKey: '2026-10-14' }
  assert.ok(checkSweepState({ ...ok, lastCount: -1 }, now).some((x) => /lastCount/.test(x)), 'lastCount 负数必须报')
  assert.ok(checkSweepState({ ...ok, lastCount: 1.5 }, now).some((x) => /lastCount/.test(x)), 'lastCount 非整数必须报')
  assert.ok(checkSweepState({ ...ok, lastBatch: 'b' }, now).some((x) => /lastBatch/.test(x)), 'lastBatch 假批次必须报')
  // 跨文件对账：审计里有比 lastAt 更新的记录 ⇒ 上次状态没落盘（A9 那个场景）
  const stale = { ...ok, lastAt: now - 6 * 3600_000, lastAutoAt: now - 6 * 3600_000 }
  assert.ok(checkSweepState(stale, now, { auditNewestAt: now - 3600_000 }).some((x) => /闸门没推进|没落盘/.test(x)), '状态落后于审计必须报')
  assert.deepEqual(checkSweepState(stale, now, { auditNewestAt: now - 7 * 3600_000 }), [], '审计不更新时不许报（防误报）')
})

test('G3 硬化 F3/verified：状态写失败要传出来、校验与否要说清', () => {
  const root = fixture(2)
  const c = open(root); const w = writer(c)
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  // 不传 readLayer ⇒ fail-open，但 verified 必须缺席（不许把"没校验"说成"校验通过"）
  const out1 = runSweep({ root, entries: sweepEntries(c.getIndex().entries, T), relocate: (id, l, o) => w.relocate(id, l, o), now: T })
  assert.equal(out1.verified, undefined, '⛔ 没传 readLayer ⇒ verified 必须缺席（fail-open 形状不许变）')
  // 传了 ⇒ verified = true
  const root2 = fixture(2)
  const c2 = open(root2); const w2 = writer(c2)
  const out2 = runSweep({ root: root2, entries: sweepEntries(c2.getIndex().entries, T), relocate: (id, l, o) => w2.relocate(id, l, o), now: T, readLayer: (id) => open(root2).getIndex().entries.find((e) => e.id === id)?.layer })
  assert.equal(out2.verified, true, '传了 readLayer ⇒ 要如实说"校验了"')
  // 状态写失败 ⇒ stateWriteFailed 必须为真（F3：修前 onStateWriteFail 零调用方、异常被吞）
  const root3 = fixture(2)
  const c3 = open(root3); const w3 = writer(c3)
  fs.mkdirSync(path.join(root3, '.decay-sweep.json.tmp'))   // 让 atomicWrite 的 writeFileSync 必抛 EISDIR
  let noted = 0
  const out3 = runSweep({ root: root3, entries: sweepEntries(c3.getIndex().entries, T), relocate: (id, l, o) => w3.relocate(id, l, o), now: T, onStateWriteFail: () => { noted++ } })
  assert.equal(out3.stateWriteFailed, true, '⛔ 状态写失败必须传出来（否则闸门不推进而日志全绿）')
  assert.equal(noted, 1, '回调必须被调用')
})

// ══ 【2026-10-14】回滚指定批次 + 逐条落标记（补 G1 承诺的后一半）════════════════
test('R3 ② 逐条落标记：中途抛错 ⇒ 已撤的那些**有标记**，重试能接着撤（修前永久 500）', () => {
  const root = fixture(3)
  const c = open(root); const w = writer(c)
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  const realRel = (id, l, o) => w.relocate(id, l, o)
  const out = runSweep({ root, entries: sweepEntries(c.getIndex().entries, T), relocate: realRel, now: T })
  assert.ok(out.archived.length >= 2, '至少两条才能测"撤一半再炸"')
  const batch = readSweepState(root).lastBatch
  let n = 0
  // 第二条 relocate 时炸
  let threw = false
  try {
    rollbackBatch({ root, batch, relocate: (id, l, o) => { if (++n === 2) throw new Error('回滚中途炸了'); return realRel(id, l, o) }, now: T + 1000 })
  } catch { threw = true }
  assert.equal(threw, true, '异常必须抛出去（⛔ 不吞）')
  const marks = readAudit(root).filter((r) => r.rolledBack === true)
  assert.equal(marks.length, 1, '⛔ 已撤的那一条**必须立刻有标记**（修前一条都没有 ⇒ 重试会重复搬 ⇒ 永久 500）')
  // 重试：只撤剩下的，不再碰已撤的那条
  const retry = rollbackBatch({ root, batch, relocate: realRel, now: T + 2000 })
  assert.equal(retry.rolledBack.length, out.archived.length - 1, '重试应只撤剩下的')
  for (const id of out.archived) {
    assert.equal(open(root).getIndex().entries.find((e) => e.id === id)?.layer, 'longterm', `${id} 最终必须回到 longterm`)
  }
})

test('R3 ③ 指定不存在的 / 形状非法的批次 ⇒ 明确拒绝，不许瞎撤', () => {
  const root = fixture(2)
  const c = open(root); const w = writer(c)
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  runSweep({ root, entries: sweepEntries(c.getIndex().entries, T), relocate: (id, l, o) => w.relocate(id, l, o), now: T })
  const before = open(root).getIndex().entries.map((e) => [e.id, e.layer])
  const r = rollbackBatch({ root, batch: 'sweep-19990101000000000', relocate: (id, l, o) => w.relocate(id, l, o), now: T })
  assert.equal(r.rolledBack.length, 0)
  assert.match(r.reason, /找不到这一批/)
  assert.deepEqual(open(root).getIndex().entries.map((e) => [e.id, e.layer]), before, '⛔ 找不到批次时一个条目都不许动')
})

test('R3 ④ /decay-rollback 真 handler：不传 batch = 旧行为；传 batch 撤指定批；形状非法即 400', async () => {
  const root = fixture(3)
  const c = open(root)
  const { handler } = createMemoryApi(c, { prefix: '/api/memory', allowEdit: true, containerRoot: root, writer: writer(c), token: 'TK', guardHost: false })
  const call = async (body) => {
    const req = new EventEmitter()
    req.method = 'POST'; req.url = '/api/memory/decay-rollback'
    req.headers = { host: '127.0.0.1:19387', 'x-memory-token': 'TK' }
    let status = 0; let payload = ''
    const res = { writeHead(x) { status = x }, end(v) { payload = v ?? '' } }
    handler(req, res, '/decay-rollback')
    req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
    await new Promise((r) => setImmediate(r))
    return { status, body: payload ? JSON.parse(payload) : null }
  }
  // 先真扫一批
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  const w0 = writer(open(root))
  const swept = runSweep({ root, entries: sweepEntries(open(root).getIndex().entries, T), relocate: (id, l, o) => w0.relocate(id, l, o), now: T })
  assert.ok(swept.archived.length > 0)
  const batch = readSweepState(root).lastBatch
  // ① 形状非法 ⇒ 400（⛔ 不许拿去撤）
  const bad = await call({ batch: 'not-a-batch' })
  assert.equal(bad.status, 400)
  assert.match(bad.body.error, /batch 形状非法/)
  // ② 指定批次 ⇒ 200 且撤的是那一批
  const okRes = await call({ batch })
  assert.equal(okRes.status, 200)
  assert.equal(okRes.body.data.batch, batch)
  assert.equal(okRes.body.data.count, swept.archived.length)
  for (const id of swept.archived) {
    assert.equal(open(root).getIndex().entries.find((e) => e.id === id)?.layer, 'longterm', `${id} 应被撤回 longterm`)
  }
  // ③ 不传 batch ⇒ 旧行为（撤最近一批）——此时已无可撤 ⇒ 空操作且不报错
  const legacy = await call({})
  assert.equal(legacy.status, 200)
  assert.equal(legacy.body.data.count, 0, '已撤过 ⇒ 空操作（⛔ 不许重复搬）')
})

test('R3 ⑤ /decay-sweep 真 handler：手动路径**必须**带后置校验（verified 要说出来）', async () => {
  // ⛔ 这条测试是为一个**真实事故**加的：我早前在 api.ts 里"补 readLayer"的那次改动
  //   其实是**空替换**（锚点写错、脚本还无条件打印了成功）⇒ 提交信息声称做了、代码里没有。
  //   教训：字符串替换必须带断言；判据要能红 —— 这条测试就是那个"能红"的判据。
  const root = fixture(3)
  const c = open(root)
  const { handler } = createMemoryApi(c, { prefix: '/api/memory', allowEdit: true, containerRoot: root, writer: writer(c), token: 'TK', guardHost: false })
  const req = new EventEmitter()
  req.method = 'POST'; req.url = '/api/memory/decay-sweep'
  req.headers = { host: '127.0.0.1:19387', 'x-memory-token': 'TK' }
  let status = 0; let payload = ''
  const res = { writeHead(x) { status = x }, end(v) { payload = v ?? '' } }
  handler(req, res, '/decay-sweep')
  req.emit('data', Buffer.from(JSON.stringify({})))
  req.emit('end')
  await new Promise((r) => setImmediate(r))
  assert.equal(status, 200)
  const data = JSON.parse(payload).data
  assert.equal(data.verified, true, '⛔ 手动扫描路径必须带后置校验（verified=true）——否则同一漂移下它会回 200 全绿')
})

// ══ 【2026-10-14】闸门兜底：状态坏了从审计兜（⛔ 不是一律拦住）════════════════════
test('R4 ① 状态文件损坏但审计有记录 ⇒ **不拦**，用审计时刻兜底（闸门仍然有效）', () => {
  const root = fixture(3)
  const c = open(root); const w = writer(c)
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  const out = runSweep({ root, entries: sweepEntries(c.getIndex().entries, T), relocate: (id, l, o) => w.relocate(id, l, o), now: T })
  assert.ok(out.archived.length > 0)
  // 造"状态写失败"现场：状态文件被破坏成垃圾（A9：状态没落盘 ⇒ 闸门推不动）
  fs.writeFileSync(path.join(root, '.decay-sweep.json'), '{坏掉的', 'utf-8')
  const gate = resolveGateSnapshot(root, T + 3600_000)
  assert.equal(gate.from, 'audit', '有审计 ⇒ 必须由审计兜底')
  assert.equal(gate.block, false, '⛔ 不许拦（拦了衰减就停摆）')
  assert.equal(gate.snap.lastAt, T, '兜底时刻 = 审计里最新的扫描时刻')
  // 同一自然日再判定 ⇒ 必须被"一天一次"拦住（这就是兜底的价值）
  const d = sweepDecision(gate.snap, T + 2 * 3600_000)
  assert.equal(d.run, false, '⛔ 兜底之后同一自然日不许再扫（否则就是 A9 的复现）')
  assert.equal(d.decidedBy, 'same-day')
})

test('R4 ② 状态落后于审计（上次状态没落盘）⇒ 也用审计兜底，不许重复扫', () => {
  const root = fixture(3)
  const c = open(root); const w = writer(c)
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  const out = runSweep({ root, entries: sweepEntries(c.getIndex().entries, T), relocate: (id, l, o) => w.relocate(id, l, o), now: T })
  assert.ok(out.archived.length > 0)
  // 状态停在**更早**的时刻（模拟"写状态失败，但审计落了"）
  const st = JSON.parse(fs.readFileSync(path.join(root, '.decay-sweep.json'), 'utf-8'))
  fs.writeFileSync(path.join(root, '.decay-sweep.json'), JSON.stringify({ ...st, lastAt: T - 6 * 3600_000, lastAutoAt: T - 6 * 3600_000, lastDayKey: '2026-10-14' }), 'utf-8')
  const gate = resolveGateSnapshot(root, T + 3600_000)
  assert.equal(gate.from, 'audit', '状态落后 ⇒ 用审计那个更晚的')
  assert.match(gate.note, /落后/)
  assert.equal(sweepDecision(gate.snap, T + 2 * 3600_000).run, false, '⛔ 不许因为状态落后就再扫一遍')
})

test('R4 ③ 状态损坏**且**审计为空 ⇒ 唯一硬拦（真无从得知）；首启（无状态无审计）⇒ 不拦', () => {
  const root = fixture(1)
  // 首启：什么都没有 ⇒ 正常首跑，⛔ 不许拦
  const g1 = resolveGateSnapshot(root, Date.parse('2026-10-14T12:00:00+08:00'))
  assert.equal(g1.from, 'none')
  assert.equal(g1.block, false, '首启必须能扫（拦住就永远扫不了）')
  // 有状态文件但是垃圾 + 审计空 ⇒ 拦
  fs.writeFileSync(path.join(root, '.decay-sweep.json'), 'null', 'utf-8')
  const g2 = resolveGateSnapshot(root, Date.parse('2026-10-14T12:00:00+08:00'))
  assert.equal(g2.block, true, '⛔ 损坏且无审计 ⇒ 本次不扫（唯一的硬拦）')
  assert.match(g2.note, /无法判断/)
})

// ══ 【#7 · 2026-10-14】判定理由：按类计数 + explainDecay（能回答"为什么没退"）══════
test('#7 ① 按类计数：healthy 那一类**必须被数到**（修前裸 continue ⇒ 事后完全看不见）', () => {
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  const mk = (id, ageDays, eff) => ({
    id, layer: 'longterm', status: 'active', fresh: eff, effectiveAge: eff,
    ageDays, decayType: 'recent', accessCount: 0,
  })
  const p = planDecaySweep([
    mk('l_healthy', 40, 0.9),     // 过了地板、有效≥0.5 ⇒ healthy
    mk('l_tooNew', 1, 0.9),       // 位置：地板挡
    mk('l_old', 40, 0.1),         // 该退
    { id: 'h01', layer: 'hot', status: 'active', fresh: 0.1, effectiveAge: 0.1, ageDays: 400, decayType: 'recent' },
    { id: 'l_arch', layer: 'archive', status: 'active', fresh: 0.1, effectiveAge: 0.1, ageDays: 400, decayType: 'recent' },
    { id: 'l_noAge', layer: 'longterm', status: 'active', fresh: 0.1, effectiveAge: 0.1, decayType: 'recent' },
    { id: 'l_super', layer: 'longterm', status: 'superseded', fresh: 0.1, effectiveAge: 0.1, ageDays: 400, decayType: 'recent' },
  ])
  assert.equal(p.classes.healthy, 1, '⭐ 健康条目必须被数到（这一类最多，以前完全不可见）')
  assert.equal(p.classes.floor, 1)
  assert.equal(p.classes['hot-anchor'], 1)
  assert.equal(p.classes['other-layer'], 1)
  assert.equal(p.classes['age-unknown'], 1)
  assert.equal(p.classes.inactive, 1)
  assert.equal(p.moves.length, 1, '只有 l_old 该退')
  // 每条 blocked 都要带分类（不许只给字符串）
  assert.ok(p.blocked.every((b) => typeof b.cls === 'string' && b.cls.length > 0), 'blocked 必须带 cls')
})

test('#7 ② explainDecay：任何 id 都给得出人话答案（含"查不到""不该退"）', () => {
  const entries = [
    { id: 'l_old', layer: 'longterm', status: 'active', fresh: 0.1, effectiveAge: 0.1, ageDays: 40, decayType: 'recent', accessCount: 0 },
    { id: 'l_new', layer: 'longterm', status: 'active', fresh: 0.9, effectiveAge: 0.9, ageDays: 1, decayType: 'recent', accessCount: 0 },
    { id: 'l_healthy', layer: 'longterm', status: 'active', fresh: 0.9, effectiveAge: 0.9, ageDays: 40, decayType: 'recent', accessCount: 500 },
    { id: 'h01', layer: 'hot', status: 'active', fresh: 0.1, effectiveAge: 0.1, ageDays: 400, decayType: 'recent' },
  ]
  const oldOne = explainDecay(entries, 'l_old')
  assert.equal(oldOne.planned, true)
  assert.equal(oldOne.cls, 'planned', '⛔ 会退场的条目不许标成 healthy（语义反了）')
  assert.match(oldOne.verdict, /会退场/)
  const newOne = explainDecay(entries, 'l_new')
  assert.equal(newOne.planned, false)
  assert.equal(newOne.cls, 'floor')
  assert.match(newOne.verdict, /太新/)
  const healthy = explainDecay(entries, 'l_healthy')
  assert.equal(healthy.cls, 'healthy')
  assert.match(healthy.verdict, /不该退/)
  assert.ok(healthy.gapToThreshold > 0, '健康条目要给出"高出阈值多少"')
  const anchor = explainDecay(entries, 'h01')
  assert.equal(anchor.cls, 'hot-anchor')
  assert.match(anchor.verdict, /绝不参与/)
  const missing = explainDecay(entries, 'nope')
  assert.equal(missing.cls, 'not-found')
  assert.match(missing.verdict, /不在本次扫描/)
})

test('#7 ③ GET /decay-why 真 handler：给答案 / 缺 id 400 / 非法 id 400（防注入）', async () => {
  const root = fixture(3)
  const c = open(root)
  const { handler } = createMemoryApi(c, { prefix: '/api/memory', allowEdit: true, containerRoot: root, writer: writer(c), token: 'TK', guardHost: false })
  const call = async (url) => {
    const req = new EventEmitter(); req.method = 'GET'; req.url = url
    req.headers = { host: '127.0.0.1:19387', 'x-memory-token': 'TK' }
    let status = 0; let payload = ''
    const res = { writeHead(x) { status = x }, end(v) { payload = v ?? '' } }
    handler(req, res)
    await new Promise((r) => setImmediate(r))
    return { status, body: payload ? JSON.parse(payload) : null }
  }
  const someId = open(root).getIndex().entries[0].id
  const okRes = await call(`/api/memory/decay-why?id=${someId}`)
  assert.equal(okRes.status, 200)
  assert.equal(okRes.body.ok, true)
  assert.ok(typeof okRes.body.data.verdict === 'string' && okRes.body.data.verdict.length > 0, '必须给结论')
  assert.equal((await call('/api/memory/decay-why')).status, 400, '缺 id ⇒ 400')
  assert.equal((await call('/api/memory/decay-why?id=' + encodeURIComponent('../../etc/passwd'))).status, 400, '非法 id ⇒ 400')
})

// ══ 【#6 · 2026-10-14】每批上限从裸常量改成"库规模的比例 + 上下限"══════════════════
test('#6 ① maxPerSweepFor：比例 + 上下限；小库行为**一字不变**（66 条仍取 20）', () => {
  assert.equal(maxPerSweepFor(66), 20, '⭐ 今天的行为不许变：66 条池 ⇒ 仍 20')
  assert.equal(maxPerSweepFor(100), 20, '恰好 20% = 20 ⇒ 取 20')
  assert.equal(maxPerSweepFor(101), 21, '101 × 0.2 = 20.2 ⇒ 向上取 21')
  assert.equal(maxPerSweepFor(500), 100, '500 ⇒ 100（不再被 20 卡死）')
  assert.equal(maxPerSweepFor(2000), 200, '2000 × 0.2 = 400 ⇒ 撞绝对上限 200')
  assert.equal(maxPerSweepFor(0), 20, '空池 ⇒ 下限（不许返回 0 把自己卡死）')
  assert.equal(maxPerSweepFor(-5), 20)
  assert.equal(maxPerSweepFor(NaN), 20)
})

test('#6 ② 派生上限仍在，但吞吐改由分位窗口定（Breathe 2026-10-16 的语义变更）', () => {
  // ⚠️ 这条判据**改过契约**（Teddy 2026-10-16 拍「甲 · 纯分位」之后）：
  //    修前它验"200 条池 ⇒ 本批动 40（上限定吞吐）"；现在吞吐由**分位窗口**定
  //    （200 × 5% = 10），`maxPerSweepFor` 退成**兜底**（窗口比它大时才轮到它）。
  //    ⇒ 判据跟着改成：① 窗口定吞吐 ② 上限仍然算得对、且没有被绕过。
  const mk = (i) => ({ id: `l${i}`, layer: 'longterm', status: 'active', fresh: 0.1, effectiveAge: 0.1, ageDays: 40, decayType: 'recent', accessCount: 0 })
  // ⛔ 窗口大小**从常量算**，⛔ 不许写死 —— 第一版写死 5%，QUANTILE 改成 3% 之后当场假红。
  const want = (poolSize) => Math.max(1, Math.ceil(poolSize * QUANTILE))
  const big = Array.from({ length: 200 }, (_, i) => mk(i))   // 池 200 ⇒ 窗口 want(200)=6 · 上限 40
  const p1 = planDecaySweep(big)
  assert.equal(p1.moves.length, want(200), `200 条池 ⇒ 分位窗口 ${QUANTILE * 100}% = ${want(200)} 条（上限 40 没被碰到）`)
  assert.equal(p1.classes['rank-above'], 200 - want(200), '没进窗口的记进 rank-above（可见）')
  assert.equal(p1.classes['over-limit'], 0, '窗口比上限小 ⇒ over-limit 必须是 0，⛔ 不许虚报')
  // 显式 limit 仍然优先（且是**真闸门**）
  assert.equal(planDecaySweep(big, 5).moves.length, 5, '显式 limit=5 ⇒ 只动 5 条（上限压得住窗口）')
  assert.equal(planDecaySweep(big, 500).moves.length, want(200), '显式 limit 放大也**不许越过窗口**（⛔ 窗口是判据、上限是兜底）')
  // 小池：走回退支，绝对阈值定吞吐
  const small = Array.from({ length: 30 }, (_, i) => mk(i))
  assert.equal(planDecaySweep(small).moves.length, want(30), '30 条池：eff 全 0.1 < 0.5 ⇒ 全够格，但窗口 = ceil(30×QUANTILE)')
})

// ══ 【#5 可见化】停摆要看得见（⛔ 零行为改变，只加可见性）══════════════════════════
test('#5 ① daysSinceSweep / blockedByClass 必须**真的落盘**（展开语法绕过 TS 检查的坑）', () => {
  // ⛔ 这条测试是为一个真实事故加的：我一开始只在**记录接口**上加了字段、**入参**没加，
  //    而调用方用**展开语法**传 ⇒ **展开绕过 TS 的多余属性检查** ⇒ tsc 全绿、字段根本没落盘。
  //    所以这里必须**从磁盘读回来断言**，⛔ 不信类型、也不信"函数没报错"。
  const root = fixture(1)
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  const out = monitorStartup({
    root, now: T,
    snap: { lastAt: T - 5 * 86400000, lastAutoAt: T - 5 * 86400000, lastDayKey: null },
    sweep: { ran: true, archived: ['l1'], blocked: 3, blockedByClass: { floor: 3 } },
    daysSinceSweep: 5,
  })
  assert.equal(out.ok, true)
  const rows = [...readStartups(root)]
  // ⚠️ 这两个字段落在 **sweep 行**（结果详情行）上，不在 gate 行（判定行）——
  //    第一版断言写成 gate 行 ⇒ 红了。这是"我断言写错"而不是"字段没落盘"，
  //    但**必须读回来验**这一点没变（类型和"函数没报错"都不算证据）。
  const sweepRow = rows.find((r) => r.kind === 'sweep')
  assert.equal(sweepRow.daysSinceSweep, 5, '⭐ daysSinceSweep 必须落盘（读回来的，不是类型说的）')
  assert.deepEqual(sweepRow.blockedByClass, { floor: 3 }, 'blockedByClass 也必须落盘')
  // 不传就不写（⛔ 不许写 undefined/0 冒充"刚从没扫过"）
  const root2 = fixture(1)
  monitorStartup({ root: root2, now: T, snap: { lastAt: T, lastAutoAt: T, lastDayKey: null }, sweep: { ran: false, archived: [], blocked: 0 } })
  assert.equal('daysSinceSweep' in [...readStartups(root2)].find((r) => r.kind === 'gate'), false, '没传 ⇒ 不许凭空写这个字段')
})

test('#6/R3 补充：GET /decay-batches 真 handler（让"按批次撤"真的可用）', async () => {
  // ⛔ 这条是为一次自查加的：`listRollbackBatches` 加了导出、**没有任何生产调用方** ——
  //    正是死代码门禁要拦的那类（"加了能力却没人能用"）。这里把它接上并钉住。
  const root = fixture(3)
  const c = open(root)
  const { handler } = createMemoryApi(c, { prefix: '/api/memory', allowEdit: true, containerRoot: root, writer: writer(c), token: 'TK', guardHost: false })
  const call = async (url) => {
    const req = new EventEmitter(); req.method = 'GET'; req.url = url
    req.headers = { host: '127.0.0.1:19387', 'x-memory-token': 'TK' }
    let status = 0; let payload = ''
    const res = { writeHead(x) { status = x }, end(v) { payload = v ?? '' } }
    handler(req, res)
    await new Promise((r) => setImmediate(r))
    return { status, body: payload ? JSON.parse(payload) : null }
  }
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  const w = writer(open(root))
  const swept = runSweep({ root, entries: sweepEntries(open(root).getIndex().entries, T), relocate: (id, l, o) => w.relocate(id, l, o), now: T })
  assert.ok(swept.archived.length > 0)
  const res = await call('/api/memory/decay-batches')
  assert.equal(res.status, 200)
  const list = res.body.data.batches
  assert.ok(Array.isArray(list) && list.length >= 1, '至少要列出刚跑的那一批')
  const mine = list.find((b) => b.batch === readSweepState(root).lastBatch)
  assert.ok(mine, '刚跑的那批必须在列表里（否则人查不到批次号）')
  assert.equal(mine.count, swept.archived.length, '待撤条数要对得上')
  assert.equal(mine.rolledBack, false)
})

// ══ 【2026-10-14 第三轮对抗验证】C/D 攻破的洞 —— 逐条钉住 ═══════════════════════
test('★D1 core 永不衰减：`decay_type=core` 今天刚写也**不许**被归档（真容器端到端复现过）', () => {
  const now = Date.parse('2026-10-14T12:00:00+08:00')
  // ⚠️ `sweepEntries` 读的是**容器索引的蛇形字段**（`decay_type` / `access_count` / `last_accessed`）——
  //    第一版写成驼峰（decayType/accessCount）⇒ 被当成默认值，测的就不是 core 了（测试自己抓到）
  const mk = (id, decay_type, ageDays, access_count = 0) => ({
    id, layer: 'longterm', status: 'active', decay_type, access_count,
    last_accessed: new Date(now - ageDays * 86400000).toISOString(),
  })
  // 半衰期 ∞ ⇒ 文档语义"永不衰减"。但频率权重对它照样是 1×0.15=0.15<0.5 ⇒ 修前首扫即归档
  const today = sweepEntries([mk('l900', 'core', 0)], now)[0]
  assert.equal(today.effectiveAge < 0.5, true, '先确认"有效年龄确实低于阈值"（否则这条洞不存在）')
  const p1 = planDecaySweep([today])
  assert.equal(p1.moves.length, 0, '⛔ 今天刚写的 core 不许被归档')
  assert.equal(p1.classes['core-anchor'], 1, '要归到 core-anchor 类（可见）')
  // 再老也不许动
  assert.equal(planDecaySweep(sweepEntries([mk('l901', 'core', 9999)], now)).moves.length, 0, '⛔ 再老的 core 也不许动')
  // 地板也独立守着（第二道：非有限半衰期 ⇒ ∞）
  assert.equal(floorDaysFor(Infinity), Infinity, 'floorDaysFor(∞) 必须是 ∞（修前返回 0 = 拆掉护栏）')
  // ⛔ 对照：recent 照旧该退（别矫枉过正）
  assert.equal(planDecaySweep(sweepEntries([mk('l902', 'recent', 40)], now)).moves.length, 1, 'recent 40 天仍该退')
})

test('★C1 回滚**校验**审计的 from：伪造 from:hot / 带空格一律拒绝执行', () => {
  const root = fixture(2)
  const c = open(root); const w = writer(c)
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  const rel = (id, l, o) => w.relocate(id, l, o)
  for (const badFrom of ['hot', 'longterm ', 'pending', 'ARCHIVE']) {
    const root2 = fixture(2)
    const c2 = open(root2); const w2 = writer(c2)
    const before = open(root2).getIndex().entries.map((e) => [e.id, e.layer])
    fs.writeFileSync(path.join(root2, '.decay-audit.jsonl'),
      JSON.stringify({ batch: 'sweep-20261014063122451', id: open(root2).getIndex().entries[0].id, from: badFrom, to: 'archive', fresh: 0.1, at: T }) + '\n', 'utf-8')
    const r = rollbackBatch({ root: root2, batch: 'sweep-20261014063122451', relocate: (id, l, o) => w2.relocate(id, l, o), now: T, readLayer: (id) => open(root2).getIndex().entries.find((e) => e.id === id)?.layer })
    assert.equal(r.rolledBack.length, 0, `⛔ from="${badFrom}" 不许执行任何搬运`)
    assert.deepEqual(open(root2).getIndex().entries.map((e) => [e.id, e.layer]), before, `⛔ from="${badFrom}" 之后层不许变`)
    assert.ok(r.reason || r.rejected?.length, '必须如实报出来（⛔ 静默拒绝 = 藏问题）')
  }
})

test('★C2 回滚幂等：条目**已在目标层** ⇒ 补标记不搬、⛔ 不抛（修前永久 500）', () => {
  const root = fixture(3)
  const c = open(root); const w = writer(c)
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  const rel = (id, l, o) => w.relocate(id, l, o)
  const out = runSweep({ root, entries: sweepEntries(c.getIndex().entries, T), relocate: rel, now: T })
  assert.ok(out.archived.length >= 2)
  const batch = readSweepState(root).lastBatch
  const layerOf = (id) => open(root).getIndex().entries.find((e) => e.id === id)?.layer
  // 模拟"搬完但标记没落"：把其中一条**手工搬回** longterm，但审计里它没标记
  const first = out.archived[0]
  w.relocate(first, 'longterm', { reason: '模拟：搬回但标记没落' })
  assert.equal(layerOf(first), 'longterm')
  let threw = null
  let r = null
  try { r = rollbackBatch({ root, batch, relocate: rel, now: T + 1000, readLayer: layerOf }) } catch (e) { threw = e }
  assert.equal(threw, null, '⛔ 绝不许抛（修前撞「已在 longterm 层」⇒ 永久 500）')
  assert.ok(r.skipped?.includes(first), '已在目标层的要如实记进 skipped')
  assert.equal(layerOf(first), 'longterm')
  // 关键：**整批仍然撤得完**（剩下的都回到 longterm）
  for (const id of out.archived) assert.equal(layerOf(id), 'longterm', `${id} 最终必须都在 longterm`)
  // 再撤一次 = 空操作
  assert.equal(rollbackBatch({ root, batch, relocate: rel, now: T + 2000, readLayer: layerOf }).rolledBack.length, 0)
})

test('★C4 同一 (batch,id) 多行 ⇒ 按 id 去重，⛔ 不许撤两次（修前半程 + 500）', () => {
  const root = fixture(2)
  const c = open(root); const w = writer(c)
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  const out = runSweep({ root, entries: sweepEntries(c.getIndex().entries, T), relocate: (id, l, o) => w.relocate(id, l, o), now: T })
  const batch = readSweepState(root).lastBatch
  const id0 = out.archived[0]
  // 手工再造一行同 (batch,id)
  fs.appendFileSync(path.join(root, '.decay-audit.jsonl'), JSON.stringify({ batch, id: id0, from: 'longterm', to: 'archive', fresh: 0.1, at: T }) + '\n', 'utf-8')
  const layerOf = (id) => open(root).getIndex().entries.find((e) => e.id === id)?.layer
  let threw = null
  try { rollbackBatch({ root, batch, relocate: (id, l, o) => w.relocate(id, l, o), now: T + 1000, readLayer: layerOf }) } catch (e) { threw = e }
  assert.equal(threw, null, '⛔ 两行同 id 不许抛')
  assert.equal(layerOf(id0), 'longterm')
})

test('★C3 闸门兜底只认"像扫描"的行，且**未来行不参与**（修前一行 at=未来 ⇒ 停摆到时间追上）', () => {
  const root = fixture(1)
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  const layerOf = () => 'longterm'
  const cases = [
    ['一行 at=今天但无事务绑定', { batch: 'sweep-20261014063122451', id: 'l1', from: 'longterm', to: 'archive', at: T }, 'none'],
    ['一行 at=未来 10 天', { batch: 'sweep-20261014063122451', id: 'l1', from: 'longterm', to: 'archive', at: T + 10 * 86400000 }, 'none'],
    ['批次格式假', { batch: 'sweep-legacy', id: 'l1', from: 'longterm', to: 'archive', at: T }, 'none'],
    ['from/to 不是那一对', { batch: 'sweep-20261014063122451', id: 'l1', from: 'hot', to: 'archive', at: T }, 'none'],
    ['at 非有限', { batch: 'sweep-20261014063122451', id: 'l1', from: 'longterm', to: 'archive', at: Infinity }, 'none'],
  ]
  for (const [tag, row, expect] of cases) {
    const root2 = fixture(1)
    fs.writeFileSync(path.join(root2, '.decay-audit.jsonl'), JSON.stringify(row) + '\n', 'utf-8')
    const g = resolveGateSnapshot(root2, T)
    const gotNow = g.from === 'audit' ? (g.snap.lastAt != null ? 'audit' : 'none') : g.from
    assert.equal(gotNow, expect, `${tag} ⇒ 期望 from=${expect}，实测 ${gotNow}（⛔ 未来/伪造行不许当"上次扫描"）`)
  }
  // 对照：字段合法还不够；必须存在可信事务中的同批次 moved 事件。
  const root3 = fixture(1)
  const legitBatch = 'sweep-20261014063122451'
  fs.writeFileSync(path.join(root3, '.decay-audit.jsonl'), JSON.stringify({ batch: legitBatch, id: 'l1', from: 'longterm', to: 'archive', at: T - 3600_000 }) + '\n', 'utf-8')
  fs.writeFileSync(path.join(root3, '.sweep-log.jsonl'), [
    JSON.stringify({ txn: legitBatch, seq: 0, phase: 'begin', at: T - 3600_000 }),
    JSON.stringify({ txn: legitBatch, seq: 1, phase: 'step', action: 'moved', id: 'l1', from: 'longterm', to: 'archive', at: T - 3600_000 }),
    JSON.stringify({ txn: legitBatch, seq: 2, phase: 'commit', at: T - 3600_000, moved: 1, blocked: 0, archived: ['l1'], lastAutoAt: T - 3600_000 }),
  ].join('\n') + '\n', 'utf-8')
  assert.equal(resolveGateSnapshot(root3, T).from, 'audit', '可信事务绑定的审计行必须认')
})

test('★C5 极端 auditNewestAt 不许让自检抛（修前报错文案里 new Date(Infinity) 抛 RangeError）', () => {
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  const st = { lastAt: T - 3600_000, lastAutoAt: T - 3600_000, lastCount: 0, lastBatch: 'sweep-20261014063122451', lastDayKey: '2026-10-14' }
  let threw = null
  let issues = null
  try { issues = checkSweepState(st, T, { auditNewestAt: Infinity }) } catch (e) { threw = e }
  assert.equal(threw, null, '⛔ 自检不许抛（抛了 G2 就从"报"退化成"自检坏了"）')
  assert.ok(Array.isArray(issues), '仍要返回问题清单')
})

test('★D3/D4/D5 /decay-why：走 ensureFresh + 锚点说清 + id 放宽到与容器一致', async () => {
  const root = fixture(3)
  const c = open(root)
  const { handler } = createMemoryApi(c, { prefix: '/api/memory', allowEdit: true, containerRoot: root, writer: writer(c), token: 'TK', guardHost: false })
  const call = async (url) => {
    const req = new EventEmitter(); req.method = 'GET'; req.url = url
    req.headers = { host: '127.0.0.1:19387', 'x-memory-token': 'TK' }
    let status = 0; let payload = ''
    const res = { writeHead(x) { status = x }, end(v) { payload = v ?? '' } }
    handler(req, res)
    await new Promise((r) => setImmediate(r))
    return { status, body: payload ? JSON.parse(payload) : null }
  }
  const someId = open(root).getIndex().entries[0].id
  const ok1 = await call(`/api/memory/decay-why?id=${encodeURIComponent(someId)}`)
  assert.equal(ok1.status, 200)
  assert.ok(['last-scan', 'now'].includes(ok1.body.data.anchorKind), '⛔ 必须如实标出锚点种类（修前没有这个字段）')
  assert.equal(typeof ok1.body.data.anchorAt, 'number')
  // ?at=now 切墙钟
  const ok2 = await call(`/api/memory/decay-why?id=${encodeURIComponent(someId)}&at=now`)
  assert.equal(ok2.body.data.anchorKind, 'now', '?at=now 必须切到墙钟')
  // D5：容器允许的 id 形态（含点/冒号/中文/长）不许被 400 打回来
  for (const weird of ['a.b', 'a:b', '中文id', 'x'.repeat(70)]) {
    const r = await call(`/api/memory/decay-why?id=${encodeURIComponent(weird)}`)
    assert.equal(r.status, 200, `⛔ id="${weird.slice(0, 12)}" 是容器合法形态，不该 400（修前一律 400）`)
    assert.equal(r.body.data.cls, 'not-found', '查不到 ⇒ 如实说 not-found（而不是拒绝回答）')
  }
  // 真正危险的仍要挡
  for (const evil of ['../../etc/passwd', 'a/b', 'a\u0000b']) {
    assert.equal((await call(`/api/memory/decay-why?id=${encodeURIComponent(evil)}`)).status, 400, `⛔ 危险 id 必须 400：${evil}`)
  }
})

// ══ 【2026-10-14】意图日志轮转：已确认的可删、未确认的一律留 ══════════════════════
test('性能① listRollbackBatches 必须是 O(行数)：2 万批不许超过 500ms（修前 ~1.8s）', () => {
  // ⚠️ 这是一条**性能回归判据**，阈值刻意选得"离两边都远"：
  //    修后实测 2 万批 ≈ 19ms，修前（O(批数×行数)）≈ 1.8s ⇒ 取 500ms。
  //    ⛔ 它抓的是"平方级回来"，不是抓小抖动 —— 所以阈值不许贴着实测值设。
  const root = fixture(1)
  const lines = []
  for (let i = 0; i < 20000; i++) {
    const batch = `sweep-2026${String(101000000000000 + i)}`
    lines.push(JSON.stringify({ batch, id: `l${i}`, from: 'longterm', to: 'archive', fresh: 0.1, at: 1000 + i }))
  }
  fs.writeFileSync(path.join(root, '.decay-audit.jsonl'), lines.join('\n') + '\n', 'utf-8')
  const logLines = []
  for (let i = 0; i < 20000; i++) {
    const batch = `sweep-2026${String(101000000000000 + i)}`
    const id = `l${i}`
    const at = 1000 + i
    logLines.push(JSON.stringify({ txn: batch, seq: 0, phase: 'begin', at }))
    logLines.push(JSON.stringify({ txn: batch, seq: 1, phase: 'step', action: 'moved', id, from: 'longterm', to: 'archive', at }))
    logLines.push(JSON.stringify({ txn: batch, seq: 2, phase: 'commit', at, moved: 1, blocked: 0, archived: [id], lastAutoAt: at }))
  }
  fs.writeFileSync(path.join(root, '.sweep-log.jsonl'), logLines.join('\n') + '\n', 'utf-8')
  const t0 = performance.now()
  const out = listRollbackBatches(root)
  const dt = performance.now() - t0
  assert.equal(out.length, 20000, '批数要对')
  assert.equal(out.every((b) => b.count === 1), true, '每批剩 1 条')
  assert.ok(dt < 500, `⛔ listRollbackBatches 用了 ${dt.toFixed(0)}ms（>500ms）—— 十有八九退回平方级了（修前 2 万批 ≈ 1.8s）`)
})

// ══ 【goal ④ · 2026-10-14】`runDueSweep`：闸门**唯一权威** + 定时器的安全前提 ══════════
test('④-a 闸门唯一权威：状态损坏时，**手动路径与启动路径结论一致**（修前手动没有审计兜底）', () => {
  // 场景一：状态文件损坏 **且审计为空** ⇒ 真无从得知 ⇒ 必须**拦**
  const r1 = fixture(3)
  fs.writeFileSync(path.join(r1, '.decay-sweep.json'), '{ 这不是 JSON')
  const out1 = runDueSweep({ root: r1, entries: sweepEntries(JSON.parse(fs.readFileSync(path.join(r1, 'index.json'), 'utf-8')).entries), relocate: () => {} })
  assert.equal(out1.ran, false, '⛔ 状态坏了且审计为空 ⇒ 不许当"首次运行"照跑（修前手动路径就是这样）')
  assert.match(String(out1.reason), /不扫/, '要说清是被闸门拦下的')
  assert.equal(out1.gateFrom, 'none', '兜底来源要说得出')

  // 场景二：状态文件损坏 **但审计有货** ⇒ 用审计兜底 ⇒ 审计说今天扫过 ⇒ 同样不跑
  const r2 = fixture(3)
  fs.writeFileSync(path.join(r2, '.decay-sweep.json'), '{ 还是坏的')
  const nowIso = new Date().toISOString()
  const fallbackBatch = 'sweep-20261014120000000'
  const fallbackAt = Date.now()
  fs.writeFileSync(path.join(r2, '.decay-audit.jsonl'),
    JSON.stringify({ batch: fallbackBatch, id: 'l100', from: 'longterm', to: 'archive', fresh: 0.1, at: fallbackAt }) + '\n')
  fs.writeFileSync(path.join(r2, '.sweep-log.jsonl'), [
    JSON.stringify({ txn: fallbackBatch, seq: 0, phase: 'begin', at: fallbackAt }),
    JSON.stringify({ txn: fallbackBatch, seq: 1, phase: 'step', action: 'moved', id: 'l100', from: 'longterm', to: 'archive', at: fallbackAt }),
    JSON.stringify({ txn: fallbackBatch, seq: 2, phase: 'commit', at: fallbackAt, moved: 1, blocked: 0, archived: ['l100'], lastAutoAt: fallbackAt }),
  ].join('\n') + '\n')
  const out2 = runDueSweep({ root: r2, entries: [], relocate: () => {} })
  assert.equal(out2.ran, false, '审计兜底说今天扫过 ⇒ 不跑')
  assert.equal(out2.gateFrom, 'audit', '⛔ 兜底来源必须是 audit（这条就是修前手动路径缺的那条兜底）')

  // 场景三：**同一个闸门**在启动路径也用（传进去的 gate 与自解析等价）
  const g = resolveGateSnapshot(r2, Date.now())
  const out3 = runDueSweep({ root: r2, entries: [], relocate: () => {}, gate: g })
  assert.equal(out3.gateFrom, 'audit', '传入的 gate 与自解析必须同源同判')
  assert.equal(out3.ran, out2.ran)
})

test('④-b 闸门说不跑时**一次盘都不写**（定时器每 10 分钟调它的前提）', () => {
  const root = fixture(3)
  // 造一个"今天已经自动扫过"的状态
  const now = Date.now()
  fs.writeFileSync(path.join(root, '.decay-sweep.json'), JSON.stringify({
    lastAt: now, lastAutoAt: now, lastDayKey: dayKey(new Date(now), getDayTimeZone()), lastCount: 3, lastBatch: 'sweep-x',
  }))
  const statePath = path.join(root, '.decay-sweep.json')
  const before = fs.readFileSync(statePath, 'utf-8')
  const beforeMtime = fs.statSync(statePath).mtimeMs
  const auditPath = path.join(root, '.decay-audit.jsonl')
  const auditBefore = fs.existsSync(auditPath) ? fs.readFileSync(auditPath, 'utf-8') : null

  for (let i = 0; i < 5; i++) {                       // 模拟定时器连问 5 次
    const out = runDueSweep({
      root,
      entries: sweepEntries(JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8')).entries),
      relocate: () => { throw new Error('⛔ 不跑却调了 relocate —— 定时器会因此天天写盘') },
    })
    assert.equal(out.ran, false)
  }
  assert.equal(fs.readFileSync(statePath, 'utf-8'), before, '⛔ 状态文件内容不许变（连问 5 次一个字都不许改）')
  assert.equal(fs.statSync(statePath).mtimeMs, beforeMtime, '⛔ 连 mtime 都不许动')
  const auditAfter = fs.existsSync(auditPath) ? fs.readFileSync(auditPath, 'utf-8') : null
  assert.equal(auditAfter, auditBefore, '⛔ 审计也不许被写')
})

// ══ 【L1 · 2026-10-15】三个状态读函数收成"一个读 + 两个薄适配" ═══════════
test('L1-a 唯一读 = readSweepStateEx：两个薄适配**不许自己读文件**', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src', 'decay-sweep.ts'), 'utf-8')
  // ⛔ 判"薄适配"：它们的函数体内不许出现 `readFileSync`（唯一读在 Ex 里）
  const bodies = []
  for (const name of ['readSweepState', 'readSweepStateCompat']) {
    const i = src.indexOf(`export function ${name}`)
    const j = src.indexOf('\nexport ', i + 10)
    bodies.push(src.slice(i, j === -1 ? src.length : j))
  }
  for (const b of bodies) {
    assert.ok(!/readFileSync/.test(b), '⛔ 薄适配里不该有 readFileSync —— 唯一读是 readSweepStateEx')
    assert.ok(/readSweepStateEx|readSweepState\(/.test(b), '薄适配应经由唯一读')
  }
})

test('L1-b 守卫归一：`lastAt: NaN` 走 Ex 的 Number.isFinite ⇒ 算损坏', () => {
  const root = fixture(2)
  fs.writeFileSync(path.join(root, '.decay-sweep.json'), JSON.stringify({ lastAt: NaN, lastCount: 0, lastBatch: 'x', lastDayKey: '2026-10-14' }))
  const ex = readSweepStateEx(root)
  assert.equal(ex.corrupt, true, '⛔ NaN 的 lastAt 必须算损坏（改前裸读会放过它）')
  assert.equal(readSweepState(root), null, '薄适配继承 Ex 的守卫')
})

test('L1-c 退役条款在位：两个薄适配都写了退役条件', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src', 'decay-sweep.ts'), 'utf-8')
  for (const name of ['readSweepState', 'readSweepStateCompat']) {
    const i = src.indexOf(`export function ${name}`)
    const doc = src.slice(Math.max(0, i - 700), i)
    assert.match(doc, /退役条款/, `${name} 必须写明退役条件（否则薄适配会变成下一层考古层）`)
  }
})

// ══ 【L4 步④c-α】日志写失败必须**传出来**（2026-10-15）═══════════════════════════
//    ⭐ 这条就是 `G3 硬化 F3`（「状态写失败要传出来」）**搬到日志上**的那一版 ——
//    因为停写旧件之后，**日志是唯一真源**：它静默失败 ⇒ 什么都没记下 ⇒ 闸门当"首启" ⇒ 同日重复扫描。
test('⭐ ④c-α：日志写失败**必须被传出来**（⛔ 不许静默；搬运本身不受影响）', () => {
  const root = fixture(3)
  const c = open(root)
  const w = writer(c)
  // ⛔ 把日志路径做成**目录** ⇒ `appendFileSync` 必抛（EISDIR）⇒ appendLog 内部捕获后回报 ok:false
  fs.mkdirSync(path.join(root, '.sweep-log.jsonl'))
  const deps = (now) => ({ root, entries: sweepEntries(c.getIndex().entries, now), relocate: (id, layer, o) => w.relocate(id, layer, o), now, force: true })
  const out = runSweep(deps(Date.parse('2026-10-15T12:00:00+08:00')))
  assert.equal(out.logWriteFailed, true, '⛔ 日志写不进去 ⇒ **必须报出来**（停写后它是唯一真源）')
  assert.ok(out.archived.length > 0, '搬运本身不受影响 —— 日志是**记账**，⛔ 不是搬运')
})

// ══ 【L4 步④c-β · fixture 助手】造"完成批次"的扫描日志（2026-10-15）═══════════════
/**
 * ⭐ **测试合成场景的「新真源」** —— 造一条完整的 `begin` → `commit` 日志。
 *
 * ## ⛔ 为什么需要它（第五次实验读失败信息才看清的）
 * 停写状态文件之后，「上次扫描在什么时候」**不再写在 `.decay-sweep.json` 里**；
 * 而好那些测试**靠写那个文件来构造场景** ⇒ **日志优先会把它们的构造盖住**。
 * 症状：闸门报 `clock-back` / 同日**又跑一遍** ⇒ **行为真的变了**，⛔ 不是"断言过期"。
 * ⇒ 造场景要**按新真源造**。
 *
 * ⛔ 本助手**不含任何对账逻辑**，只写数据（⛔ 不引入新的"第二真源"）。
 */
const mkLog = (root, { lastAt, lastAutoAt = lastAt, batch = 'sweep-20261014000000', moved = 1, archived = [] } = {}) =>
  fs.writeFileSync(
    path.join(root, '.sweep-log.jsonl'),
    JSON.stringify({ txn: batch, seq: 0, phase: 'begin', at: lastAt }) + '\n' +
    JSON.stringify({ txn: batch, seq: 1, phase: 'commit', at: lastAt, moved, blocked: 0, archived, lastAutoAt }) + '\n',
    'utf-8',
  )

test('⭐ fixture 助手 `mkLog`：造出来的日志能被 `replay` 正确读出（⛔ 它自己是判据）', async () => {
  const root = fixture(1)
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  mkLog(root, { lastAt: T, lastAutoAt: T, batch: 'sweep-test0001', moved: 3, archived: ['l1', 'l2'] })
  const { readLog, replay } = await import('../lib/decay-log.js')
  const lg = readLog(root)
  assert.deepEqual(lg.problems, [], '助手造出来的日志**不许有坏行**')
  const p = replay(lg.records).projection
  assert.equal(p.lastBatch, 'sweep-test0001', '批次要读出来')
  assert.equal(p.lastCommitAt, T, '`lastCommitAt` 要等于造的 `lastAt`')
  assert.equal(p.lastAutoAt, T, '⭐ `lastAutoAt` 要带出来 —— 它是闸门「一天一次」的依托')
  assert.equal(p.lastMoved, 3)
  assert.deepEqual(p.archivedAll, ['l1', 'l2'])
  assert.deepEqual(p.incompleteTxns, [], '⛔ 助手必须造**完整**批次（begin+commit），否则闸门会当"崩在中途"')
})

// ══ 【L4 ④ · 2026-10-15】**投影判据**：盘上的状态文件 == 从日志重建的投影 ═════════════
//    ⭐ 这条判据替代了七次尝试的"停写"路线：
//    L4 的目标是「三份真源 → **一份日志 + 一个投影**」—— 而**那个文件就是投影**。
//    ⇒ 判据不是"它有没有被停写"（够不到），而是"**它能不能被日志重建出来**"（当场可验）。
//    ⛔ 这与本仓既有模式一致：`index.json` 就是条目文件的**派生物**（"把投影改回与真源一致是安全动作"）。
test('⭐ 投影判据：从日志重建的状态 **== 盘上那份**（逐字段）', async () => {
  const root = fixture(3)
  const c = open(root)
  const w = writer(c)
  const T = Date.parse('2026-10-15T12:00:00+08:00')
  const out = runSweep({ root, entries: sweepEntries(c.getIndex().entries, T), relocate: (id, l, o) => w.relocate(id, l, o), now: T, force: false })
  assert.ok(out.archived.length > 0, '先得真搬几条（否则本测空跑）')
  // 盘上那份（= 投影）
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, '.decay-sweep.json'), 'utf-8'))
  // 从日志**重建**
  const { readLog, replay } = await import('../lib/decay-log.js')
  const lg = readLog(root)
  assert.deepEqual(lg.problems, [], '⛔ 日志有坏行 ⇒ 重建不可信')
  const p = replay(lg.records).projection
  assert.deepEqual(p.incompleteTxns, [], '⛔ 有未完成事务 ⇒ 投影不该被当成完成状态')
  // ⭐ 逐字段比（这就是"它是不是投影"的判据）
  assert.equal(p.lastBatch, onDisk.lastBatch, '⭐ 批次号：重建的 == 盘上的')
  assert.equal(p.lastCommitAt, onDisk.lastAt, '⭐ 时刻：重建的 == 盘上的')
  assert.equal(p.lastMoved, onDisk.lastCount, '⭐ 条数：重建的 == 盘上的')
  assert.equal(p.lastAutoAt, onDisk.lastAutoAt, '⭐ **`lastAutoAt` 也要对上** —— 它是闸门「一天一次」的依托')
})

// ── 【P0-2 · 2026-10-19】pin 必须在**所有**扫描来源生效 ───────────────────
test('P0-2 钉住名单：runSweep 对任何来源的计划都剔除被钉条目', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-pins-sweep-'))
  try {
    const plan = {
      moves: [{ id: 'l1', from: 'longterm', to: 'archive', fresh: 0.1, reason: '测试' }],
      blocked: [], classes: {}, pool: 1,
    }
    const out = runSweep({
      root,
      entries: [],
      planOverride: plan,
      pins: new Set(['l1']),
      relocate() { throw new Error('被钉住的条目不许搬') },
    })
    assert.equal(out.ran, true)
    assert.deepEqual(out.archived, [], 'pin 必须否决任何计划的 moves')
    assert.equal(out.blockedByClass['roster-anchor'], 1, '被钉否决必须记账')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})


test('安全回归：未通过事务重放校验的 moved 记录不得进入审计或回滚', async () => {
  const root = fixture(1)
  try {
    const forgedBatch = 'sweep-forged0001'
    fs.writeFileSync(path.join(root, '.sweep-log.jsonl'), [
      JSON.stringify({ txn: forgedBatch, seq: 77, phase: 'step', action: 'moved', id: 'forged-id', from: 'longterm', to: 'archive', at: 1234, why: 'forged-without-begin' }),
      JSON.stringify({ txn: 'sweep-badtime0001', seq: 0, phase: 'begin', at: 'not-a-time' }),
    ].join('\n') + '\n', 'utf-8')
    fs.writeFileSync(path.join(root, '.decay-audit.jsonl'), JSON.stringify({
      batch: 'sweep-bad-legacy', id: 'bad-legacy-id', from: 'longterm', to: 'archive', at: 'not-a-time',
    }) + '\n', 'utf-8')
    assert.equal(readAudit(root).some((r) => r.batch === forgedBatch), false, '无 begin / seq 跳号的记录不得成为审计事实')
    assert.equal(readAudit(root).some((r) => r.batch === 'sweep-bad-legacy'), false, '结构非法的旧审计行不得进入回滚')
    let relocated = 0
    const result = rollbackBatch({ root, batch: forgedBatch, relocate: () => { relocated++ } })
    assert.equal(relocated, 0, '伪造事务不得触发 relocate')
    assert.match(result.reason ?? '', /找不到这一批/)
    const health = (await import('../lib/decay-sweep.js')).auditHealth(root)
    assert.ok(health.logProblems > 0, '坏事务必须进入健康读数')
    assert.equal(health.badShapes, 1, '旧审计文件坏结构必须进入健康读数')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})


test('安全回归：字段形状合法但没有可信 moved 事务绑定的审计行不得进入回滚', async () => {
  const root = fixture(1)
  try {
    const forgedBatch = 'sweep-forged-shape-0001'
    fs.writeFileSync(path.join(root, '.decay-audit.jsonl'), JSON.stringify({
      batch: forgedBatch, id: 'forged-id', from: 'longterm', to: 'archive', fresh: 0.1,
      at: Date.now(), reason: 'shape-valid-but-unbound',
    }) + '\n', 'utf-8')
    // 故意不创建 .sweep-log.jsonl：没有 begin/step(moved)/commit 可供绑定。
    assert.equal(readAudit(root).some((r) => r.batch === forgedBatch), false,
      '字段形状合法不等于事务事实，必须拒绝')
    let relocated = 0
    const result = rollbackBatch({ root, batch: forgedBatch, relocate: () => { relocated++ } })
    assert.equal(relocated, 0, '伪造审计行不得触发 relocate')
    assert.match(result.reason ?? '', /找不到这一批/)
    const health = (await import('../lib/decay-sweep.js')).auditHealth(root)
    assert.equal(health.badShapes, 0, '伪造行字段形状本身合法')
    assert.equal(health.unboundRows, 1, '但必须作为未绑定可信事务的行暴露')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})


test('安全回归：同批次同 ID 同层，但伪造审计时间戳仍不得覆盖事务事实', async () => {
  const root = fixture(1)
  try {
    const batch = 'sweep-real-txn-timestamp-0001'
    const movedAt = Date.now() - 60_000
    fs.writeFileSync(path.join(root, '.sweep-log.jsonl'), [
      JSON.stringify({ txn: batch, seq: 0, phase: 'begin', at: movedAt }),
      JSON.stringify({ txn: batch, seq: 1, phase: 'step', action: 'moved', id: 'real-id', from: 'longterm', to: 'archive', at: movedAt }),
      JSON.stringify({ txn: batch, seq: 2, phase: 'commit', at: movedAt, moved: 1, blocked: 0, archived: ['real-id'], lastAutoAt: movedAt }),
    ].join('\n') + '\n', 'utf-8')
    fs.writeFileSync(path.join(root, '.decay-audit.jsonl'), JSON.stringify({
      batch, id: 'real-id', from: 'longterm', to: 'archive', fresh: 0.1,
      at: Date.now(), reason: 'forged-newer-time',
    }) + '\n', 'utf-8')
    assert.equal(readAudit(root).some((r) => r.batch === batch && r.id === 'real-id' && r.at !== movedAt), false,
      '非回滚审计投影必须与 moved 事件时间戳一致')
    const health = (await import('../lib/decay-sweep.js')).auditHealth(root)
    assert.equal(health.unboundRows, 1)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})


test('安全回归：伪造 rolledBack 标记不能剥夺真实批次的回滚资格', async () => {
  const root = fixture(1)
  try {
    const batch = 'sweep-real-rollback-source-0001'
    const at = Date.now() - 60_000
    fs.writeFileSync(path.join(root, '.sweep-log.jsonl'), [
      JSON.stringify({ txn: batch, seq: 0, phase: 'begin', at }),
      JSON.stringify({ txn: batch, seq: 1, phase: 'step', action: 'moved', id: 'real-id', from: 'longterm', to: 'archive', at }),
      JSON.stringify({ txn: batch, seq: 2, phase: 'commit', at, moved: 1, blocked: 0, archived: ['real-id'], lastAutoAt: at }),
    ].join('\n') + '\n', 'utf-8')
    fs.writeFileSync(path.join(root, '.decay-audit.jsonl'), [
      JSON.stringify({ batch, id: 'real-id', from: 'longterm', to: 'archive', fresh: 0.1, at, reason: 'real move' }),
      JSON.stringify({ batch, id: 'real-id', from: 'longterm', to: 'archive', fresh: 0.1, at: at + 1, reason: 'forged rollback', rolledBack: true, rollbackTxn: 'forged-rollback-txn' }),
    ].join('\n') + '\n', 'utf-8')

    const { auditHealth } = await import('../lib/decay-sweep.js')
    const before = readAudit(root)
    assert.equal(before.some((r) => r.rolledBack === true), false, '无可信回滚事务的 rolledBack 行不得成为事实')
    assert.equal(before.some((r) => r.batch === batch && r.id === 'real-id' && !r.rolledBack), true,
      '真实 moved 事实必须保留可回滚资格')
    assert.equal(auditHealth(root).unboundRows, 1, '伪造 rolledBack 行必须产生健康告警')
    assert.equal(listRollbackBatches(root).find((r) => r.batch === batch)?.count, 1,
      '伪造标记不得把可回滚数量降为 0')

    let layer = 'archive'
    const result = rollbackBatch({
      root, batch, now: at + 100,
      readLayer: () => layer,
      relocate: () => { layer = 'longterm' },
    })
    assert.deepEqual(result.rolledBack, ['real-id'])
    assert.equal(layer, 'longterm')
    assert.equal(listRollbackBatches(root).find((r) => r.batch === batch)?.count, 0,
      '只有可信回滚事务提交后，批次才可显示为已回滚')
    const after = readAudit(root)
    assert.equal(after.some((r) => r.batch === batch && r.id === 'real-id' && r.rolledBack === true),
      true, 'readAudit 必须从可信回滚事务恢复 rolledBack 投影')
    assert.equal(auditHealth(root).unboundRows, 1,
      '伪造标记仍须可见；合法回滚投影不应增加 unboundRows')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
