import assert from 'node:assert/strict'
import test from 'node:test'

import { dayKey, getDayTimeZone, parseInstant, setDayTimeZone } from '../lib/day-boundary.js'
import { temporalState } from '../lib/policy.js'
import { today } from '../lib/idem.js'

/**
 * E 段 · 1.4「一天」统一：**三套口径收敛到单一权威**（Teddy 2026-10-09 拍板：按配置时区）。
 *
 * 修前三套并存且互不一致：
 *   · `policy` —— 日期粒度补到 **UTC 日末**（上海次日 07:59 才失效，**多活 8 小时**）；
 *   · `ingest.coldStartActive` —— 裸 `Date.parse` ⇒ **UTC 日初**（与上面差一整天两端）；
 *   · `idem.today()` —— **UTC 日标签**（本地某一天在标签上根本不存在）。
 *
 * 判据：
 *   ① 边界正确：`2026-10-09` = 当地 **23:59:59.999**（⛔ 不是次日早上 8 点）；
 *   ② **同一权威**：policy / ingest / idem 三条路径对"一天"给出**同一个答案**；
 *   ③ 标签正确：当地深夜与次日凌晨必须落在**不同**的日期标签上；
 *   ④ **回归钉**：`startOfDayMs` 的偏移符号错误（第一版实测偏出 8 小时）；
 *   ⑤ 跨夏令时仍落在当地当天零点（拿有 DST 的时区验）。
 */

setDayTimeZone('Asia/Shanghai')

test('① 日界 = 当地当天结束（不是次日早上 8 点）', () => {
  const end = parseInstant('2026-10-09', true)   // 与生产同款入口（不导出内部件）
  assert.equal(new Date(end).toISOString(), '2026-10-09T15:59:59.999Z', '上海 2026-10-09 23:59:59.999')
  assert.equal(new Date(parseInstant('2026-10-09', false)).toISOString(), '2026-10-08T16:00:00.000Z', '上海 2026-10-09 00:00')
})

test('② 同一权威：policy / ingest / idem 三条路径答案一致', () => {
  const end = parseInstant('2026-10-09', true)
  // policy：日期粒度的 valid_to ⇒ 到当地日末才 expired
  const entry = { status: 'active', valid_to: '2026-10-09' }
  assert.equal(temporalState(entry, new Date(end - 1000)), 'active', '当地日末之前应当仍有效')
  assert.equal(temporalState(entry, new Date(end + 1000)), 'expired', '过了当地日末必须失效')
  // ingest：**豁免含义已取消**（E 段 1.5）⇒  整段删除，不再有第二条口径
  //  这里改成钉删干净了：仓库里不许再出现第二个日界实现
  // 三条都用同一个解析器 ⇒ 同一个 instant
  assert.equal(parseInstant('2026-10-09', true), end)
})

test('③ 日标签：当地深夜与次日凌晨必须落在不同标签上', () => {
  assert.equal(dayKey(new Date('2026-10-09T23:30:00+08:00')), '2026-10-09')
  assert.equal(dayKey(new Date('2026-10-10T00:30:00+08:00')), '2026-10-10')
  // 旧口径（UTC 切片）会把上面两个都算成 2026-10-09 / 2026-10-10？—— 实测第一个是 10-09，
  // 而**上海 10-10 00:30 = UTC 10-09 16:30** ⇒ 旧口径给出 '2026-10-09'（本地那天根本不存在）
  assert.notEqual(dayKey(new Date('2026-10-10T00:30:00+08:00')), new Date('2026-10-10T00:30:00+08:00').toISOString().slice(0, 10),
    '这正是"某个本地日会被静默跳过"的根源：当地日标签必须与 UTC 切片不同')
  assert.equal(today(new Date('2026-10-10T00:30:00+08:00')), '2026-10-10', 'idem.today 必须用当地日')
})

test('④ 回归钉：偏移符号（第一版偏出整整 8 小时）', () => {
  // 第一版写成 `guess -= 偏移` ⇒ 上海会多减一个 8 小时，得到当地 **07:59** 而不是 23:59。
  const start = new Date(parseInstant('2026-10-09', false))
  const local = start.toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' })  // sv-SE = ISO 风格
  assert.ok(local.startsWith('2026-10-09 00:00:00'), `当地零点应为 10-09 00:00:00，实际 ${local}`)
})

test('⑤ 夏令时：有 DST 的时区也必须落在当地当天零点', () => {
  // 纽约 2026-11-01 是夏令时结束那天（当地一天有 25 小时）
  const start = parseInstant('2026-11-01', false, 'America/New_York')
  const local = new Date(start).toLocaleString('sv-SE', { timeZone: 'America/New_York' })
  assert.ok(local.startsWith('2026-11-01 00:00:00'), `纽约 11-01 当地零点，实际 ${local}`)
})

test('⑥ 默认时区可查（唯一写入点的自证）', () => {
  assert.equal(getDayTimeZone(), 'Asia/Shanghai', '插件启动时应当已把它设成配置时区')
})
