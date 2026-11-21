import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

/**
 * 「该开的开了没」判据的**判别力**证明（2026-10-16 · 事故'dyn-recall-off'的收口件）。
 *
 * ## 为什么要有这一支
 * 本仓纪律：判据必须**能红**才算证据，"我跑了一遍没报错"不算。而这条判据特别容易写坏：
 *   · 写成**永远红**（只要基线要求 true、环境恰好 false 就红）⇒ 证明不了它抓的是病；
 *   · 写成**永远绿**（把"盘上没声明"当豁免）⇒ 2026-10-15 那次正是这样，事故藏了一天。
 * ⇒ 四个象限都跑：**对照**（现状红 / 宽基线绿）+ **注入**（修好绿 / 反方向红）+ 配对判据。
 *
 * ## 与 `scripts/post-deploy-check.mjs` 是**刻意同构**的
 * 这里复制的是**判据逻辑**，证明的是逻辑本身的判别力；真身读数由那一支脚本给。
 * ⚠️ 两边逻辑若分叉，这一支会绿着骗人 ⇒ 改任一边必须同步改另一边（见下"同构"注释）。
 */
const repo = path.join(import.meta.dirname, '..')
const baseline = JSON.parse(fs.readFileSync(path.join(repo, 'config', 'memory-baseline.json'), 'utf8'))

/** 同构：post-deploy-check.mjs 的 `mustBe` 段 */
function judgeMustBe(cfg, base) {
  const violations = []
  for (const [k, spec] of Object.entries(base.mustBe ?? {})) {
    const has = Object.prototype.hasOwnProperty.call(cfg, k)
    const v = cfg[k]
    if (spec.expect === false) {
      if (has && v !== false) violations.push(`${k}（不该开却开着：${JSON.stringify(v)}）`)
      continue
    }
    if (v !== spec.expect) violations.push(`${k}（该开没开：进程内 ${JSON.stringify(v)}，期望 ${JSON.stringify(spec.expect)}）`)
  }
  return violations
}

/** 同构：post-deploy-check.mjs 的配对段 */
function judgeWeights(cfg, weights, base) {
  const wired = cfg.freshFromTurnClock === true
  const want = wired ? base.weightSets.whenFreshWired : base.weightSets.whenFreshFrozen
  return Object.entries(want).filter(([k, v]) => weights[k] !== v)
}

/** 真身 2026-10-16 的读数（面②关着；见 docs/INCIDENT-route-off_20261016.md） */
const LIVE_BROKEN = { enableRoute: false, freshFromTurnClock: false, verifyUserQuote: true }
/** 修好之后应有的读数 */
const LIVE_FIXED = { enableRoute: true, freshFromTurnClock: true, verifyUserQuote: true }

test('① 对照：现状（面②关）vs 部署决定 ⇒ 红（判据抓得住本次事故）', () => {
  const v = judgeMustBe(LIVE_BROKEN, baseline)
  assert.equal(v.length, 2, `两个开关都应报：${v.join(' ｜ ') || '(没报)'}`)
  assert.ok(v.some((s) => s.startsWith('enableRoute')), 'enableRoute 必须被点名')
  assert.ok(v.some((s) => s.startsWith('freshFromTurnClock')), 'freshFromTurnClock 必须被点名')
})

test('② 对照：把基线改成"期望关" ⇒ 绿（证明它不恒红）', () => {
  const lenient = { mustBe: { enableRoute: { expect: false }, freshFromTurnClock: { expect: false } } }
  assert.deepEqual(judgeMustBe(LIVE_BROKEN, lenient), [])
})

test('③ 注入：开关补回来后 ⇒ 绿（证明它抓的是病，不是"跑一次就红"）', () => {
  assert.deepEqual(judgeMustBe(LIVE_FIXED, baseline), [])
})

test('④ 反方向：不该开的开了 ⇒ 红（10-09 那次旧配置残留的样子）', () => {
  // ⚠️ 第一版我把样本写反了（`enableRoute:false` 配"期望 false"⇒ 正确地没报）——
  //    那是**测试数据的错**，不是判据的错。如实留在这里。
  const residual = { enableRoute: true, freshFromTurnClock: false, verifyUserQuote: true }
  const v = judgeMustBe(residual, { mustBe: { enableRoute: { expect: false } } })
  assert.equal(v.length, 1, v.join(' ｜ ') || '(没红 ⇒ 方向二失效)')
})

test('⑤ 配对：开接线却带冻结权重 ⇒ 红（禁配组合不许上盘）', () => {
  const frozen = baseline.weightSets.whenFreshFrozen
  const bad = judgeWeights({ freshFromTurnClock: true }, frozen, baseline)
  assert.ok(bad.some(([k]) => k === 'w2_pri'), `应当报 w2_pri 不符：${bad.map(([k, v]) => `${k}=${v}`).join(' ')}`)
})

test('⑥ 配对：开接线 + 标定权重 ⇒ 绿', () => {
  assert.deepEqual(judgeWeights({ freshFromTurnClock: true }, baseline.weightSets.whenFreshWired, baseline), [])
})

test('⑦ 配对：关接线 + 冻结权重 ⇒ 绿', () => {
  assert.deepEqual(judgeWeights({ freshFromTurnClock: false }, baseline.weightSets.whenFreshFrozen, baseline), [])
})
