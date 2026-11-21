/**
 * **L4 全量 · 步 ① 的判据**（施工单 §三：只增 —— 建日志 + 重放器，⛔ 不改旧件）
 *
 * 本文件的判据按施工单原文写，⛔ 一条都不许省：
 *   ① 手工日志重放 ⇒ **投影 == 期望**（**含 `begin` 无 `commit` 的崩溃场景**）
 *   ② **篡改一行 ⇒ 报出不一致**（⛔ 不许静默吞）
 *   ③ 幂等：同输入重放两次 ⇒ 同指纹
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseLog,
  projectionFingerprint,
  replay,
  serializeRecord,
} from '../lib/decay-log.js'

const T = (o) => ({ txn: 'sweep-1', seq: 0, phase: 'begin', at: 1000, ...o }) 

/** 一个完整批次：begin → 1 个 move + 1 个 block → commit */
const FULL = [
  T({ seq: 0, phase: 'begin', dayKey: '2026-10-16', plan: { pool: 103, cap: 20 } }),
  T({ seq: 1, phase: 'step', id: 'l12', action: 'moved', from: 'longterm', to: 'archive', why: '有效年龄 0.19 < 0.5' }),
  T({ seq: 2, phase: 'step', id: 'l73', action: 'block', cls: 'roster-anchor', why: '在册 ⇒ 衰减不动它' }),
  T({ seq: 3, phase: 'commit', at: 2000, moved: 1, blocked: 1, archived: ['l12'] }),
]

test('① 完整批次：投影对上，且 problems 为空', () => {
  const { projection, problems } = replay(FULL)
  assert.deepEqual(problems, [], '干净的日志不该报问题')
  assert.equal(projection.lastBatch, 'sweep-1')
  assert.equal(projection.lastCommitAt, 2000)
  assert.equal(projection.lastMoved, 1)
  assert.deepEqual(projection.archivedAll, ['l12'])
  assert.equal(projection.layers['l12'], 'archive', 'move 要推进层归属')
  assert.equal(projection.layers['l73'], undefined, 'block 不推进层归属')
  assert.deepEqual(projection.incompleteTxns, [])
})

test('⭐ ② 崩在中途（begin 无 commit）：step 照样生效，但事务被标出、lastBatch 不动', () => {
  const crashed = FULL.slice(0, 3) // begin + 两条 step，没有 commit
  const { projection, problems } = replay(crashed)
  assert.deepEqual(problems, [], '崩溃不是"日志坏了"，⛔ 不该报成 problems')
  // ⭐ 关键：条目在盘上**真的搬了** ⇒ ⛔ 不假装没发生
  assert.equal(projection.layers['l12'], 'archive', '崩在中途也搬了 ⇒ step 必须生效')
  // ⭐ 但"这批成没成"必须读得出来
  assert.deepEqual(projection.incompleteTxns, ['sweep-1'], '未完成事务必须报出')
  assert.equal(projection.lastBatch, null, '⛔ 未完成的批次不许推进 lastBatch')
  assert.equal(projection.lastCommitAt, null)
})

test('⭐ 只有 intent 没有 moved（崩在"想搬→没搬成"之间）⇒ **不推进层归属**', () => {
  const half = [
    T({ seq: 0, phase: 'begin', at: 1000 }),
    // 写了"我要搬它"，但 relocate 抛了 ⇒ **没有 moved**
    T({ seq: 1, phase: 'step', id: 'l12', action: 'intent', from: 'longterm', to: 'archive', why: '打算搬' }),
    T({ seq: 2, phase: 'abort', at: 1500, reason: 'relocate 抛错' }),
  ]
  const { projection, problems } = replay(half)
  assert.deepEqual(problems, [], '这不是"日志坏了"')
  assert.equal(projection.layers['l12'], undefined, '⛔ 没 moved ⇒ 不许当成搬成了（旧设计在这里撒谎）')
  assert.equal(projection.lastBatch, null, 'abort 不推进批次')
})

test('② abort：显式关闭 ⇒ 不再算未完成，但同样不推进 lastBatch', () => {
  const aborted = [...FULL.slice(0, 3), T({ seq: 3, phase: 'abort', at: 2000, reason: '闸门拦下' })]
  const { projection, problems } = replay(aborted)
  assert.deepEqual(problems, [])
  assert.deepEqual(projection.incompleteTxns, [], 'abort 是显式关闭')
  assert.equal(projection.lastBatch, null, '"这批没成" ⇒ 不推进')
})

test('⭐ ③ 篡改一行必须报出（四种改法都不许静默）', () => {
  // (a) seq 跳号
  const gap = [FULL[0], FULL[1], { ...FULL[2], seq: 9 } ]
  assert.ok(replay(gap).problems.some((x) => /跳号/.test(x)), 'seq 跳号必须报')
  // (b) 未知 phase
  const badPhase = [FULL[0], { ...FULL[1], phase: 'whatever' }]
  assert.ok(replay(badPhase).problems.some((x) => /未知 phase/.test(x)), '未知 phase 必须报')
  // (c) 没有 begin 就先出现 step
  assert.ok(replay([FULL[1]]).problems.some((x) => /没有 begin/.test(x)), '缺 begin 必须报')
  // (d) 重复 begin
  assert.ok(replay([FULL[0], FULL[0]]).problems.some((x) => /重复的 begin/.test(x)), '重复 begin 必须报')
  // (e) move 缺 from/to
  const noLayer = [FULL[0], { ...FULL[1], to: undefined } ]
  assert.ok(replay(noLayer).problems.some((x) => /缺 from\/to/.test(x)), 'move 缺层必须报')
})

test('③ 坏 JSON 行：parseLog 报出来，⛔ 不吞', () => {
  const text = [
    serializeRecord(FULL[0]),
    '{半截JSON',
    serializeRecord(FULL[1]),
  ].join('\n')
  const { records, problems } = parseLog(text)
  assert.equal(records.length, 2, '好行照收')
  assert.equal(problems.length, 1, '坏行必须报出')
  assert.match(problems[0], /第 2 行/, '要指到行号才叫可读')
})

test('② 安全回归：事务记录 at 必须是有限的 Unix 毫秒时间戳', () => {
  const bad = [
    T({ seq: 0, phase: 'begin', at: 1000 }),
    T({ seq: 1, phase: 'step', at: 'not-a-time', id: 'l12', action: 'moved', from: 'longterm', to: 'archive' }),
  ]
  assert.ok(replay(bad).problems.some((x) => /at 必须是有限的/.test(x)))
})

test('② 安全回归：step id 必须是非空字符串', () => {
  const bad = [
    T({ seq: 0, phase: 'begin', at: 1000 }),
    T({ seq: 1, phase: 'step', at: 1100, id: 99, action: 'moved', from: 'longterm', to: 'archive' }),
  ]
  assert.ok(replay(bad).problems.some((x) => /有效字符串 id/.test(x)))
})

test('② 安全回归：事务日志只允许 longterm → archive 的衰减跃迁', () => {
  const bad = [
    T({ seq: 0, phase: 'begin', at: 1000 }),
    T({ seq: 1, phase: 'step', at: 1100, id: 'l12', action: 'moved', from: 'archive', to: 'longterm' }),
  ]
  assert.ok(replay(bad).problems.some((x) => /层跃迁非法/.test(x)))
})

test('③ 幂等：同输入重放两次 ⇒ 同指纹（"逐字节一致"的基础）', () => {
  const a = replay(FULL).projection
  const b = replay(FULL).projection
  assert.equal(projectionFingerprint(a), projectionFingerprint(b))
})

test('③ 指纹能分出差异（⛔ 不是永远相等）', () => {
  const a = replay(FULL).projection
  const b = replay([...FULL, T({ txn: 'sweep-2', seq: 0, phase: 'begin', at: 3000 })]).projection
  assert.notEqual(projectionFingerprint(a), projectionFingerprint(b), '多一个未完成事务 ⇒ 指纹必须变')
})

test('③ 多批次：lastBatch 取最近一次**完成**的，且 archived 累积去重', () => {
  const t2 = [
    T({ txn: 'sweep-2', seq: 0, phase: 'begin', at: 3000 }),
    T({ txn: 'sweep-2', seq: 1, phase: 'step', id: 'l15', action: 'moved', from: 'longterm', to: 'archive', why: 'x' }),
    T({ txn: 'sweep-2', seq: 2, phase: 'commit', at: 4000, moved: 1, archived: ['l15', 'l12'] }),
  ]
  const { projection, problems } = replay([...FULL, ...t2])
  assert.deepEqual(problems, [])
  assert.equal(projection.lastBatch, 'sweep-2')
  assert.equal(projection.lastCommitAt, 4000)
  assert.deepEqual(projection.archivedAll, ['l12', 'l15'], '去重且保序')
  assert.equal(projection.layers['l15'], 'archive')
})

test('⭐ ④a：`commit` 带上 `lastAutoAt` ⇒ 投影里拿得到（闸门「一天一次」的依托）', () => {
  // ① 记了 ⇒ 必须拿得到
  const withIt = [
    ...FULL.slice(0, 3),
    T({ seq: 3, phase: 'commit', at: 2000, moved: 1, blocked: 1, archived: ['l12'], lastAutoAt: 1500 }),
  ]
  assert.equal(replay(withIt).projection.lastAutoAt, 1500, '日志记了 ⇒ 投影必须拿得到')
  // ② ⛔ **能红那一面**：没记 ⇒ 如实 `null`
  //    —— 而 `null` **正是闸门会失明的样子**（`autoKey=null` ⇒ 同日判据整条失效 ⇒ 每 6h 可跑一次）
  assert.equal(replay(FULL).projection.lastAutoAt, null, '⛔ 没记不许编一个 —— 编了就是把"闸门会失明"这件事藏起来')
})
