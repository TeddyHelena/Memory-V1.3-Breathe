/**
 * ⛔【L3-B3 · 2026-10-15 · Teddy 拍删】**legacy 24h 口径的参照物 —— 归测试自己所有。**
 *
 * ## 为什么在这里
 *
 * `src/decay.ts` 的 `sweepDue` 已删。它**不是独立实现**，只是"用 legacy 输入形状调 `sweepDecision`"
 * 的**第二份门面** —— 同一规则两份门面 = **重复的权威**，正是 Lite 要治的病。
 *
 * 但它钉住的那条判据**必须保住**：
 *   > **"新判据与 legacy 24h 口径必须存在可观测差异"** —— 否则说明改了个寂寞。
 *
 * ⇒ 参照物搬到**调用方**（测试套件），src 里 ⛔ 不再养第二份。
 * ⇒ ⛔ **今后要做"新旧口径对照"，参照物一律写在调用方**（测试 / 试验场）。
 *
 * ## 口径
 *
 * 与删除前的 `sweepDue` **一字不差**：
 *   · `NaN` / `Infinity` / 非数字 ⇒ 折成 `null`（= 没有记录 ⇒ 该跑）
 *   · legacy 没有"自动 / 手动"之分 ⇒ `lastAutoAt === lastAt`
 *   · 无日键（`lastDayKey: null`）⇒ **24h 门槛是唯一判据**
 */
import { sweepDecision } from '../../lib/decay.js'

export const LEGACY_MIN_INTERVAL_MS = 24 * 60 * 60 * 1000

export const legacySweepDue = (lastAtMs, nowMs) => {
  const at = typeof lastAtMs === 'number' && Number.isFinite(lastAtMs) ? lastAtMs : null
  return sweepDecision({ lastAt: at, lastAutoAt: at, lastDayKey: null }, nowMs, LEGACY_MIN_INTERVAL_MS).run
}
