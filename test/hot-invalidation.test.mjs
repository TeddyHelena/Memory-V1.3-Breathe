import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { boundaryPassed, computeNextBoundary, makeRevisionProbe } from '../lib/hot-invalidation.js'

/**
 * D2 · hot 段的**非写入型失效触发**。
 *
 * 两条触发都不是我们自己的写入造成的：
 *   ① **时间到了**：常驻记忆带 `valid_to`/`expires`，到点就该从系统提示词消失，而**没有写入发生**
 *      —— 此前要等"下一次别的写入"顺带置脏（真身实测：a36 过期 14 天仍 active）；
 *   ② **盘被外部改了**：`index.json` 被脚本重写（真身**发生过 11 次**），进程内毫无察觉。
 *
 * 判据：
 *   ① 边界取**最早的那个未来时刻**（不是任意一个）；过去的边界不算；
 *   ② 日期粒度 `YYYY-MM-DD` = **当天结束**（与 policy.parseTime 同口径，别自己发明）；
 *   ③ 已废弃/已失效条目不参与（那归 temporalState 管，别重复判）；
 *   ④ **阳性对照**：边界未到 ⇒ 不触发（别写成永远 true，那会让 hot 每轮重算）；
 *   ⑤ 修订探针：没动盘 ⇒ 不变；动过盘 ⇒ 变（且首次只登记基线，不误报）。
 */

const b = (iso) => Date.parse(iso)

test('① 取最早的那个未来边界（不是任意一个，也不是最晚的）', () => {
  const now = b('2026-10-09T12:00:00Z')
  const entries = [
    { valid_to: '2026-12-01' },
    { valid_to: '2026-10-20' },
    { valid_to: '2026-11-01' },
  ]
  const next = computeNextBoundary(entries, now)
  assert.equal(next, b('2026-10-20') + 86400000 - 1, '应当取最近的那个边界（含日期粒度补到当天结束）')
})

test('② 日期粒度 = 当天结束（与 policy.parseTime 同口径）', () => {
  const now = b('2026-10-09T12:00:00Z')
  const next = computeNextBoundary([{ valid_to: '2026-10-10' }], now)
  // 2026-10-10 23:59:59.999 —— 不是 10-10 00:00:00
  assert.equal(new Date(next).toISOString(), '2026-10-10T23:59:59.999Z')
})

test('③ 已废弃/已失效条目不参与；过去的边界不算', () => {
  const now = b('2026-10-09T12:00:00Z')
  assert.equal(computeNextBoundary([{ valid_to: '2026-10-20', status: 'superseded' }], now), null, '废弃条目不该产生边界')
  assert.equal(computeNextBoundary([{ valid_to: '2026-10-01' }], now), null, '过去的边界不是"下一个"')
  assert.equal(computeNextBoundary([{ expires: '不是时间' }], now), null, '解析不了的不许当成边界')
})

test('④ 阳性对照：没有边界 ⇒ 永不触发；边界未到 ⇒ 不触发', () => {
  const now = b('2026-10-09T12:00:00Z')
  assert.equal(boundaryPassed(null, now), false, '没有边界却报"到了" —— hot 会每轮重算')
  const next = computeNextBoundary([{ valid_to: '2026-10-20' }], now)
  assert.equal(boundaryPassed(next, now), false, '边界还没到就触发')
  assert.equal(boundaryPassed(next, b('2026-10-21T00:00:00Z')), true, '边界过了必须触发')
})

test('⑤ 修订探针：首次只登记基线；没动盘不变；动过盘要变', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-rev-'))
  const p = path.join(dir, 'index.json')
  fs.writeFileSync(p, '{"a":1}')
  const probe = makeRevisionProbe(p)
  assert.equal(probe.changed(), false, '首次探测不许误报（否则每启动都重算一次）')
  assert.equal(probe.changed(), false, '没动盘却报变了')
  assert.ok(probe.stamp(), '必须留下登记的修订')
  fs.writeFileSync(p, '{"a":2}')
  assert.equal(probe.changed(), true, '盘上被改了却没察觉 —— 这就是"外部改盘 11 次都没发现"')
  assert.equal(probe.changed(), false, '变更只该报一次（之后又稳定了）')
})

test('⑦ 修订探针必须能被"自己销账"（⛔ 不许把自己的写当成外部改盘）', () => {
  // 外审第 4 条点名过：`saveIndex()` **自己**会改 (mtimeMs, size)；
  // 不销账 ⇒ 下一次装配把"我们的写"误判成"外部改盘"，白跑一次 load + hot 重算。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-rev2-'))
  const p = path.join(dir, 'index.json')
  fs.writeFileSync(p, '{"v":1}')
  const probe = makeRevisionProbe(p)
  assert.equal(probe.changed(), false, '首次只登记基线')

  // 我们自己的写盘 + 销账
  fs.writeFileSync(p, '{"v":2}')
  const stamp = probe.rebaseline()
  assert.ok(stamp, '销账后必须有新基线')
  assert.equal(probe.changed(), false, '自己写完又销账了，却还报"变了" ⇒ 每写一次白跑一次重算')

  // 真正的外部改盘（不销账）必须仍然报得出来
  fs.writeFileSync(p, '{"v":3}')
  assert.equal(probe.changed(), true, '外部改盘必须仍能被发现（别把哨兵销睡着了）')
})

// ══ 【2026-10-14】探针盲区修复：写入只落**增量日志**时，`ensureFresh` 必须也认得出 ══
test('探针① 只有**增量日志**变了 ⇒ changed() 必须为真（修前只盯 index.json ⇒ 永远 false）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'))
  const idx = path.join(dir, 'index.json')
  const delta = path.join(dir, 'index.delta.jsonl')
  fs.writeFileSync(idx, '{"a":1}')
  fs.writeFileSync(delta, '')
  const probe = makeRevisionProbe(idx, [delta])
  assert.equal(probe.changed(), false, '第一次只是登记基线，不算"变了"')
  assert.equal(probe.changed(), false, '没动 ⇒ 不许报"变了"（否则每次读都白跑一次 load）')
  // ⭐ 只写增量日志（这正是 relocate 的行为）
  fs.writeFileSync(delta, JSON.stringify({ op: 'relocate', id: 'l1' }) + '\n')
  assert.equal(probe.changed(), true, '⛔ 增量日志变了必须认出来（修前这里恒 false ⇒ 读路径拿旧索引应答）')
  assert.equal(probe.changed(), false, '认出一次之后要重新登记（不许反复报）')
  // index.json 自己变了也认
  fs.writeFileSync(idx, '{"a":2}')
  // 显式推进 mtime，避免测试依赖文件系统在同一毫秒内的时间戳精度。
  const bumped = new Date(Date.now() + 2_000)
  fs.utimesSync(idx, bumped, bumped)
  assert.equal(probe.changed(), true, 'index.json 变了照样要认（别修一个坏一个）')
  // rebaseline 之后回到"没变化"
  probe.rebaseline()
  assert.equal(probe.changed(), false, '销账之后不许再报')
})

test('探针② 增量日志不存在 ⇒ 不许当成"变了"（首启/还没建日志的常见态）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe2-'))
  const idx = path.join(dir, 'index.json')
  fs.writeFileSync(idx, '{"a":1}')
  const probe = makeRevisionProbe(idx, [path.join(dir, 'index.delta.jsonl')])
  assert.equal(probe.changed(), false)
  assert.equal(probe.changed(), false, '⛔ 日志不存在不许反复报"变了"')
})
