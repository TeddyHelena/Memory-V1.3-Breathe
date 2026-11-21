/**
 * 衰减扫描**监测侧**（V1.3 监测补丁 · 2026-10-12）
 *
 * 判据要能红：下面每条都对着一个真实读数，不是"跑通了就算"。
 * ① 锁定新判据 `sweepDecision` 的结论（**原来的镜像 `decideGate` 与参照物 `sweepDue` 都已删**，
 *    见 ① 那条断言：参照物现由**本测试自持**，⛔ src 里不再养第二份门面）
 * ② 每次启动必落两行（gate + sweep）——修前"归档 0 条"那天零落痕
 * ③ 24h 门槛跳过时，`reason` 必须说得出"配了几小时"
 * ④ 影子判定：同一天 vs 隔天，结论必须相反
 * ⑤ summarize：有效扫描间隔只数"真跑"的相邻两次
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { sweepDecision } from '../lib/decay.js'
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
import {
  STARTUP_FILE,
  monitorStartup,
  readStartups,
  summarizeStartups,
  setMonitorTimeZone,
} from '../lib/decay-monitor.js'

const H = 3600 * 1000
const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mc-decay-mon-'))

setDayTimeZone('Asia/Shanghai')
setMonitorTimeZone('Asia/Shanghai')

/** 上海 2026-10-12 10:00 这个时刻 */
const T_1012_1000 = Date.parse('2026-10-12T10:00:00+08:00')
/** 上海 2026-10-12 23:00 */
const T_1012_2300 = Date.parse('2026-10-12T23:00:00+08:00')
/** 上海 2026-10-13 01:00 */
const T_1013_0100 = Date.parse('2026-10-13T01:00:00+08:00')

test('① 判据唯一：真值 sweepDecision 与 legacy 口径必须分得开（判据不再各写一份）', () => {
  const cases = [
    [undefined, T_1012_1000],
    [T_1012_1000 - 23 * H, T_1012_1000], // 跨日 + 23h：过 6h 守卫 ⇒ 该跑（修前被 24h 拦住）
    [T_1012_1000 - 6 * H, T_1012_1000], // 同日 + 6h：今天扫过 ⇒ 不跑
    [T_1012_1000 - 5 * H, T_1012_1000],
    [T_1012_1000 + H, T_1012_1000], // 时钟回拨
  ]
  for (const [lastAt, now] of cases) {
    const d = dec(lastAt, now)
    assert.equal(typeof d.run, 'boolean')
    assert.equal(typeof d.decidedBy, 'string')
    assert.equal(d.decidedBy === 'first' || d.decidedBy === 'day' || d.decidedBy === 'min-interval' || d.decidedBy === 'same-day' || d.decidedBy === 'clock-back', true, `decidedBy 取值越界：${d.decidedBy}`)
    assert.equal(d.run ? d.reason : d.reason.length > 0, d.run ? '' : true, '跑的时候 reason 必须为空串')
  }
  // 与 legacy 口径**必须分得开**：同一组输入里至少有一个结论不同，否则说明判据没换过来
  const differing = cases.filter(([lastAt, now]) => sweepDue(lastAt, now) !== dec(lastAt, now).run)
  assert.ok(differing.length > 0, '新判据与 legacy 24h 口径必须存在可观测差异（否则改了个寂寞）')
  // 旧状态文件兼容：没有 lastDayKey ⇒ 由 lastAt 现算，同一天照样拦住
  const compatRoot = tmpRoot()
  const compat = monitorStartup({ root: compatRoot, now: T_1012_1000, snap: { lastAt: T_1012_1000 - 5 * H, lastAutoAt: T_1012_1000 - 5 * H, lastDayKey: null }, sweep: { ran: false, archived: [], blocked: 0 } })
  assert.equal(compat.decision.run, false)
  assert.equal(compat.decision.decidedBy, 'same-day')
})

test('② 每次启动必落两行（gate + sweep），归档 0 条也留痕', () => {
  const root = tmpRoot()
  const r = monitorStartup({ root, now: T_1012_1000, snap: { lastAt: null, lastAutoAt: null, lastDayKey: null }, sweep: { ran: true, archived: [], blocked: 0 } })
  assert.equal(r.ok, true)
  const rows = readStartups(root)
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map((x) => x.kind), ['gate', 'sweep'])
  // 同一次启动两行必须可用 decidedAt 配对
  assert.equal(rows[0].decidedAt, rows[1].decidedAt)
  // 归档 0 条 ⇒ archived: 0（而不是缺字段）——这正是修前看不到的那一行
  assert.equal(rows[1].archived, 0)
  assert.equal(rows[1].ran, true)
})

test('③ 门槛跳过后：reason 说得出配了几小时，且 ran=false', () => {
  const root = tmpRoot()
  const lastAt = T_1012_1000 - 9.2 * H // 同日 ⇒ 主判据（自然日）拦下
  const r = monitorStartup({ root, now: T_1012_1000, snap: { lastAt, lastAutoAt: lastAt, lastDayKey: null }, sweep: { ran: false, archived: [], blocked: 0 } })
  assert.equal(r.decision.run, false)
  assert.match(r.decision.reason, /今天已经扫过/, '同日跳过要说得出是"今天扫过"')
  assert.equal(r.decision.decidedBy, 'same-day')
  const rows = readStartups(root)
  assert.equal(rows[0].ran, false)
  assert.equal(rows[0].sinceHours, 9.2)
  assert.equal(rows[0].decidedBy, 'same-day')
  assert.equal(rows[0].byDay, false, '同一天 ⇒ 自然日影子也不跑')
  assert.equal(rows[0].by24h, false, '同日 ⇒ legacy 24h 同样不跑')

  // 跨日但没过 6h 最小间隔 ⇒ 另一类跳过，reason 必须分得出来
  // 当地 10-12 23:00 扫过 ⇒ 次日 10-13 01:00（距 2h，跨日但没过守卫）
  const lastNight = Date.parse('2026-10-12T23:00:00+08:00')
  const root2 = tmpRoot()
  const r2 = monitorStartup({ root: root2, now: T_1013_0100, snap: { lastAt: lastNight, lastAutoAt: lastNight, lastDayKey: null }, sweep: { ran: false, archived: [], blocked: 0 } })
  assert.equal(r2.decision.decidedBy, 'min-interval')
  assert.match(r2.decision.reason, /最小间隔/)
  assert.match(r2.decision.reason, /2\.00h/, '说得出距上次才几小时')
  const rows2 = readStartups(root2)
  assert.equal(rows2[0].minIntervalBlocked, true)
  assert.equal(rows2[0].byDay, true, '这条是**刻意**跳过：自然日口径说该跑')
  assert.equal(rows2[0].by24h, false, '而 legacy 24h 也不跑')
})

test('③b 时钟回拨：跳过并写明原因（与"没过门"要能区分）', () => {
  const root = tmpRoot()
  const r = monitorStartup({ root, now: T_1012_1000, snap: { lastAt: T_1012_1000 + 2 * H, lastAutoAt: T_1012_1000 + 2 * H, lastDayKey: null }, sweep: { ran: false, archived: [], blocked: 0 } })
  assert.match(r.decision.reason, /时钟回拨/)
  const rows = readStartups(root)
  assert.match(rows[0].reason, /时钟回拨/)
  assert.ok(!/门槛/.test(rows[0].reason), `时钟回拨不该写成"没过门槛"：${rows[0].reason}`)
})

test('④ 影子判定：同一当地日 ⇒ 不该跑；跨当地日 ⇒ 自然日说该跑', () => {
  const sameDay = tmpRoot()
  monitorStartup({ root: sameDay, now: T_1012_2300, snap: { lastAt: T_1012_1000, lastAutoAt: T_1012_1000, lastDayKey: null }, sweep: { ran: false, archived: [], blocked: 0 } })
  const a = readStartups(sameDay)[0]
  assert.equal(a.byDay, false, '同为 10-12 ⇒ 自然日影子不该跑')
  assert.equal(a.by24h, false)
  assert.equal(a.lastDayKey, a.todayKey)

  const nextDay = tmpRoot()
  // 当地 10-12 23:00 扫过 ⇒ 本次启动 10-13 01:00：自然日已换，但**距上次只 2h，没过 6h 守卫**
  const lastNight = Date.parse('2026-10-12T23:00:00+08:00')
  monitorStartup({ root: nextDay, now: T_1013_0100, snap: { lastAt: lastNight, lastAutoAt: lastNight, lastDayKey: null }, sweep: { ran: false, archived: [], blocked: 0 } })
  const b = readStartups(nextDay)[0]
  assert.equal(b.byDay, true, '跨到 10-13 ⇒ 自然日口径说该跑')
  assert.equal(b.by24h, false, '而 legacy 24h 也拦住 —— 两个影子在这里恰好一致')
  assert.notEqual(b.lastDayKey, b.todayKey)
  assert.equal(b.ran, false)
  assert.equal(b.minIntervalBlocked, true, '拦它的是 6h 守卫（刻意），不是"今天扫过"')

  // ⭐ 修前真正会漏掉的那种：跨日 + 距上次 15h（**过**了 6h 守卫）
  //    新判据 ⇒ 跑；legacy 24h ⇒ 不跑。两个影子在这里**必须分叉**，那 15h 就是漏掉的一整天。
  const third = tmpRoot()
  monitorStartup({ root: third, now: T_1013_0100, snap: { lastAt: T_1012_1000, lastAutoAt: T_1012_1000, lastDayKey: null }, sweep: { ran: true, archived: [], blocked: 0 } })
  const c = readStartups(third)[0]
  assert.equal(c.byDay, true)
  assert.equal(c.by24h, false, 'legacy 24h 在 15h 处是不跑的 —— 这就是修前的那次静默漏跑')
  assert.equal(c.ran, true, '新判据下它跑了')
  assert.equal(c.minIntervalBlocked, false)
})

test('⑤ summarize：有效扫描间隔只数"真跑"的相邻两次；影子多跑次数单独统计', () => {
  const root = tmpRoot()
  // 第 1 次启动：无上次 ⇒ 跑
  monitorStartup({ root, now: T_1012_1000, snap: { lastAt: null, lastAutoAt: null, lastDayKey: null }, sweep: { ran: true, archived: ['l01'], blocked: 3 } })
  // 第 2 次启动：隔 5 小时 ⇒ 门槛拦下（但同一天，影子也不跑）
  monitorStartup({ root, now: T_1012_1000 + 5 * H, snap: { lastAt: T_1012_1000, lastAutoAt: T_1012_1000, lastDayKey: null }, sweep: { ran: false, archived: [], blocked: 0 } })
  // 第 3 次启动：隔 30 小时 ⇒ 跑
  monitorStartup({ root, now: T_1012_1000 + 30 * H, snap: { lastAt: T_1012_1000, lastAutoAt: T_1012_1000, lastDayKey: null }, sweep: { ran: true, archived: [], blocked: 5 } })

  const s = summarizeStartups(root)
  assert.equal(s.rows, 6)
  assert.equal(s.startups, 3)
  assert.equal(s.ranCount, 2)
  assert.equal(s.gatedCount, 1)
  assert.equal(s.intervalHours.n, 1, '两次真跑之间只有 1 个间隔')
  assert.equal(s.intervalHours.median, 30)
  assert.equal(s.shadowExtraRuns, 0, '被拦的那次同日 ⇒ 影子不额外跑')
  assert.ok(s.from !== null && s.to !== null)
})

test('⑤b summarize：两套影子的分歧分开记（legacy 会漏的那次 ≠ 6h 守卫刻意拦的那次）', () => {
  const root = tmpRoot()
  // ① 首次：跑
  monitorStartup({ root, now: T_1012_1000, snap: { lastAt: null, lastAutoAt: null, lastDayKey: null }, sweep: { ran: true, archived: [], blocked: 0 } })
  // ② 10-12 23:00 启动：同日 ⇒ 拦（两个影子都说不跑）
  const lastNight = Date.parse('2026-10-12T23:00:00+08:00')
  monitorStartup({ root, now: lastNight, snap: { lastAt: T_1012_1000, lastAutoAt: T_1012_1000, lastDayKey: null }, sweep: { ran: false, archived: [], blocked: 0 } })
  // ③ 10-13 01:00 启动：跨日 + 距 23:00 只 2h ⇒ 6h 守卫**刻意**拦（自然日说该跑、legacy 说不跑）
  monitorStartup({ root, now: T_1013_0100, snap: { lastAt: lastNight, lastAutoAt: lastNight, lastDayKey: null }, sweep: { ran: false, archived: [], blocked: 0 } })
  const s = summarizeStartups(root)
  assert.equal(s.ranCount, 1)
  assert.equal(s.gatedCount, 2)
  assert.equal(s.minIntervalExtraRuns, 1, '③ 是 6h 守卫刻意拦下的')
  assert.equal(s.minIntervalCount, 1)
  assert.equal(s.legacyExtraRuns, 0, '两次被拦，legacy 24h 口径下也都不跑 ⇒ 修前不会多漏')
  assert.equal(s.shadowExtraRuns, 0, 'shadowExtraRuns 只数"非刻意"的规则分歧，⛔ 不与 6h 守卫混算')

  // ⭐ 修前真会漏的那种：跨日 + 距上次 15h（过守卫）⇒ legacy 说不跑、自然日说跑，但**真判据已经跑了**
  //    所以它不会出现在"被拦"集合里 —— 这正是本次修复赚到的那一次。用 legacyExtraRuns 对账：
  const root2 = tmpRoot()
  monitorStartup({ root: root2, now: T_1012_1000, snap: { lastAt: null, lastAutoAt: null, lastDayKey: null }, sweep: { ran: true, archived: [], blocked: 0 } })
  monitorStartup({ root: root2, now: T_1013_0100, snap: { lastAt: T_1012_1000, lastAutoAt: T_1012_1000, lastDayKey: null }, sweep: { ran: true, archived: [], blocked: 0 } })
  const s2 = summarizeStartups(root2)
  assert.equal(s2.ranCount, 2)
  assert.equal(s2.legacyExtraRuns, 0, '没被拦 ⇒ 谈不上"多漏"')
  // 对账式读法：把 legacy 影子统计出来，就是"修前这些次会怎样"
  const gates = readStartups(root2).filter((r) => r.kind === 'gate')
  assert.deepEqual(gates.map((r) => [r.by24h, r.byDay, r.ran]), [[true, true, true], [false, true, true]])
})

test('⑥ 硬约束：目录不可写时**不抛**，只回 ok:false', () => {
  const missing = path.join(os.tmpdir(), 'mc-decay-does-not-exist-' + Date.now(), 'nope')
  const r = monitorStartup({ root: missing, now: T_1012_1000, snap: { lastAt: null, lastAutoAt: null, lastDayKey: null }, sweep: { ran: true, archived: [], blocked: 0 } })
  assert.equal(r.ok, false, '写不进去必须如实回 false，而不是抛异常拖垮启动路径')
})

test('⑦ 只追加：同一目录反复调用行数单调增长，且不覆盖既有内容', () => {
  const root = tmpRoot()
  for (let i = 0; i < 3; i++) {
    monitorStartup({ root, now: T_1012_1000 + i * 30 * H, snap: { lastAt: null, lastAutoAt: null, lastDayKey: null }, sweep: { ran: true, archived: [], blocked: 0 } })
  }
  const raw = fs.readFileSync(path.join(root, STARTUP_FILE), 'utf-8')
  assert.equal(raw.trim().split('\n').length, 6)
  assert.equal(readStartups(root).length, 6)
})

// ══ 【2026-10-14】契约判据：`monitorStartup` **永不抛**（它破过自己的契约）════════
test('契约 monitorStartup 永不抛：漏传 snap / snap 非法 ⇒ 退化成首启口径**照常落账**', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-contract-'))
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  const cases = [
    ['漏传 snap（旧 API 形状）', { root, now: T, sweep: { ran: false, archived: [], blocked: 0 } }],
    ['snap 是 null', { root, now: T, snap: null, sweep: { ran: false, archived: [], blocked: 0 } }],
    ['snap 是字符串', { root, now: T, snap: 'nope', sweep: { ran: false, archived: [], blocked: 0 } }],
  ]
  for (const [tag, input] of cases) {
    let threw = null
    let out = null
    try { out = monitorStartup(input) } catch (e) { threw = e }
    assert.equal(threw, null, `⛔ ${tag} ⇒ 绝不许抛（实测它破过这条契约：TypeError）`)
    assert.equal(out.ok, true, `${tag} ⇒ 账还得落`)
    const rows = [...readStartups(root)]
    const gate = rows.filter((r) => r.kind === 'gate').at(-1)
    assert.ok(gate, `${tag} ⇒ "每次启动必落一行"必须成立`)
    assert.match(gate.reason, /记账降级/, `${tag} ⇒ ⛔ 降级要如实标注，不许假装拿到真读数`)
    assert.equal(gate.decidedBy, 'first', `${tag} ⇒ 退化成首启口径`)
  }
})

test('契约 对照组：正常传 snap ⇒ **不许**出现"记账降级"标注（防降级标记烂大街）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-contract2-'))
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  monitorStartup({ root, now: T, snap: { lastAt: T - 3600_000, lastAutoAt: T - 3600_000, lastDayKey: '2026-10-14' }, sweep: { ran: false, archived: [], blocked: 0 } })
  const gate = [...readStartups(root)].find((r) => r.kind === 'gate')
  assert.ok(!/记账降级/.test(gate.reason), '正常路径不许带降级标注（否则这个标记就没意义了）')
})
