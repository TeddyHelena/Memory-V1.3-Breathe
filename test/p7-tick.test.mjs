/**
 * 【P7 tick · 2026-11-22】"只消费到期、不占当天闸门"的判据。
 *
 * 背景：`publicNotice=true` 时修前**不注册任何 tick**（due 只由启动路径消费）⇒
 * 宿主长开不重启，公示/到期就停摆。修法是把 tick 走 `force` 路径 ——
 * 而这条修法的全部安全性都压在**一个前提**上：
 *
 *   > `runSweepLocked` 的 `force` 分支**不推进** `lastAutoAt` / `lastDayKey`。
 *
 * 这个文件就是那条前提的护栏。它红了，tick 就会吃掉当天的自动扫描额度，
 * 当天的启动会被判 same-day ⇒ 到期批次被新公示覆盖（到期丢了）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runDueSweep, runSweep } from '../lib/decay-sweep.js'

const STATE = '.decay-sweep.json'
const DAY = 86_400_000

const emptyPlan = () => ({ moves: [], blocked: [], classes: {}, pool: 0 })

function seed(root, lastAutoAt) {
  fs.writeFileSync(path.join(root, STATE), JSON.stringify({
    lastAt: lastAutoAt,
    lastCount: 0,
    lastBatch: 'sweep-seed',
    lastAutoAt,
    lastDayKey: new Date(lastAutoAt).toISOString().slice(0, 10),
  }), 'utf-8')
}

const readState = (root) => JSON.parse(fs.readFileSync(path.join(root, STATE), 'utf-8'))

test('P7 tick：force 扫描不推进 lastAutoAt / lastDayKey（不占当天闸门）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-p7-tick-'))
  try {
    const yesterday = Date.now() - DAY
    seed(root, yesterday)
    const before = readState(root)

    const out = runDueSweep({ root, entries: [], planOverride: emptyPlan(), force: true, relocate() {} })
    assert.equal(out.ran, true, `force 必须真跑：${out.reason ?? ''}`)

    const after = readState(root)
    assert.equal(after.lastAutoAt, before.lastAutoAt, '⛔ force 不许推进 lastAutoAt（否则 tick 吃掉当天额度）')
    assert.equal(after.lastDayKey, before.lastDayKey, '⛔ force 不许改 lastDayKey（否则当天启动被判 same-day）')
    // 反面：这批确实动过账（不是"什么都没写"造成的假绿）
    assert.notEqual(after.lastAt, before.lastAt, 'force 仍要记「扫过一次」的时刻（只是不算自动额度）')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('P7 tick：非 force 扫描**必须**推进 lastAutoAt（阴性对照，防上面那条假绿）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-p7-tick-auto-'))
  try {
    const yesterday = Date.now() - DAY
    seed(root, yesterday)
    const before = readState(root)

    const out = runSweep({ root, entries: [], planOverride: emptyPlan() })
    assert.equal(out.ran, true)

    const after = readState(root)
    assert.ok(after.lastAutoAt > before.lastAutoAt, '⛔ 正常扫描必须推进 lastAutoAt —— 否则闸门形同虚设')
    assert.notEqual(after.lastDayKey, before.lastDayKey, '正常扫描必须把 lastDayKey 写成今天')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
