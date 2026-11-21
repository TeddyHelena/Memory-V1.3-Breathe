import assert from 'node:assert/strict'
import test from 'node:test'

import { planDecaySweep, rankLimitFor, SMALL_POOL, QUANTILE } from '../lib/decay.js'

/**
 * Breathe · **池内分位**判据（2026-10-16 · Teddy 拍「甲」+ 三层断点「好」）
 *
 * ## 这套判据要挡住的三件事（每一条都是实测踩出来的）
 *   ① **不可复现**：U4 实测池 87 条 ⇒ 末 5% = 5 条，而这 5 条 count 全是 0、同值 21 条
 *      ⇒ 没有断点规则，**谁退谁留取决于数组顺序**。所以这里有一条**排列不变性**判据。
 *   ② **吃空库**：纯分位会每天砍尾部一批 ⇒ 必须有半衰期下限，健康池**一条不动**。
 *   ③ **回退路径不逐字**：小池（< `SMALL_POOL`）必须逐字回到旧行为，含 `eff = 0.5` **算健康**那个边界。
 *
 * ⛔ 造样本的纪律：`effectiveAge` 由调用方给（`sweepEntries` 才是算它的地方），
 *    所以这里**直接给值**，不去构造"多少天前的 last_accessed" —— 那会变成测 `fresh.ts` 而不是测判据。
 */

const mk = (id, { eff, ageDays, count = 0, type = 'recent', layer = 'longterm', status = 'active' } = {}) => ({
  id, layer, status, fresh: eff, effectiveAge: eff, ageDays, decayType: type, accessCount: count,
})

/** 造一个大到能走分位口的池子：n 条，效能值从 0.01 递增（绝不触发半衰期下限） */
const bigPool = (n, { ageDays = 40 } = {}) =>
  Array.from({ length: n }, (_, i) => mk(`e${String(i).padStart(3, '0')}`, { eff: 0.01 + i * 0.001, ageDays, count: 0 }))

test('① 分位闸门：池 ≥ SMALL_POOL ⇒ 只有末 QUANTILE 进窗口，其余报 rank-above', () => {
  const n = 40
  const p = planDecaySweep(bigPool(n))
  const want = Math.max(1, Math.ceil(n * QUANTILE))   // 40 × 5% = 2
  assert.equal(p.moves.length, want, `池 ${n} ⇒ 末 ${QUANTILE * 100}% = ${want} 条，实际动了 ${p.moves.length} 条`)
  assert.equal(p.classes['rank-above'], n - want, '其余必须**被数到** rank-above（⛔ 不许静默丢）')
  const ids = p.moves.map((m) => m.id)
  assert.deepEqual(ids, ['e000', 'e001'], '窗口内应当是效能值最小的那几条')
  // 排名字段必须落进 move（事后要能答"为什么是它"）
  for (const m of p.moves) {
    assert.ok(Number.isFinite(m.rank) && m.rank >= 1, `move 必须带 rank，实际 ${m.rank}`)
    assert.ok(Number.isFinite(m.rankLimit), 'move 必须带 rankLimit')
    assert.match(m.reason, /池内分位/)
  }
})

test('② ⭐ 排列不变性：同一批条目换顺序 ⇒ 退场名单逐条一致（⛔ 不吃数组顺序）', () => {
  const base = bigPool(40)
  // 三个变体：原序 / 反序 / 固定伪随机洗牌（确定性，不引随机源）
  const reversed = [...base].reverse()
  const shuffled = (() => {
    const a = [...base]
    for (let i = a.length - 1; i > 0; i--) { const j = (i * 7 + 3) % (i + 1); [a[i], a[j]] = [a[j], a[i]] }
    return a
  })()
  const run = (arr) => planDecaySweep(arr).moves.map((m) => m.id).sort()
  const r1 = run(base), r2 = run(reversed), r3 = run(shuffled)
  assert.deepEqual(r2, r1, '反序输入必须给同一份名单')
  assert.deepEqual(r3, r1, '洗牌输入必须给同一份名单')
})

test('③ 并列断点：同效能值时按 count 升序 → id 升序（第③层是兜底，⛔ 不是装饰）', () => {
  // 40 条，全部同 eff 同 age ⇒ 切线处必然并列；只有 count 与 id 能把次序定死
  const arr = Array.from({ length: 40 }, (_, i) => mk(`t${String(i).padStart(3, '0')}`, { eff: 0.3, ageDays: 40, count: i === 39 ? 0 : 5 }))
  const p = planDecaySweep(arr)
  // ⚠️ `moves` 是**输入顺序**（遍历序），⛔ 不是名次序 —— 要名次就显式排。
  //    我第一版在这里把顺序当成了名次，自己写反过一次（判据当场抓到，如实记着）。
  const byRank = p.moves.map((m) => m.id).sort((a, b) => (p.moves.find((m) => m.id === a).rank - p.moves.find((m) => m.id === b).rank))
  assert.deepEqual(byRank, ['t039', 't000'], 'count 最小的 t039 名次第 1（count 是第一层键），其余同 count ⇒ id 升序取 t000 第 2')
  assert.equal(p.classes['rank-above'], 38, '窗口只有 2 名 ⇒ 其余 38 条必须被数到 rank-above')
  // ⭐ 回归钉：**全并列时窗口不许失效**（第一版拿"值"当闸门 ⇒ 40 条里搬了 20 条）
  const same = Array.from({ length: 40 }, (_, i) => mk(`s${String(i).padStart(3, '0')}`, { eff: 0.3, ageDays: 40, count: 5 }))
  const p2 = planDecaySweep(same)
  assert.deepEqual(p2.moves.map((m) => m.id), ['s000', 's001'], '全部同 count 同 eff ⇒ 只能按 id 兜底，取前 2 名（确定性）')
  assert.equal(p2.moves.length, 2, '⛔ 窗口是 2 名就是 2 名 —— 并列不许把它撑开')
})

test('④ 地板是**唯一**的"太新保护"（半衰期下限已按 Teddy「甲」移除）', () => {
  // ⚠️ 这条判据**改过契约**：修前它验的是"半衰期下限"（健康池 ⇒ 0 条）。
  //    Teddy 2026-10-16 拍「甲 · 纯分位」⇒ 下限移除，语义从"陈旧=超过半衰期"改成"陈旧=池内垫底"。
  //    ⇒ 现在这一条守的是**地板**：刚写、还没被想起的一律不判。
  const underFloor = bigPool(40, { ageDays: 1 })   // recent 地板 = 30 × 0.067 ≈ 2.01 天
  const p = planDecaySweep(underFloor)
  assert.equal(p.moves.length, 0, '未过地板的一条都不许动')
  assert.equal(p.classes.floor, 40, '它们必须被数进 floor（⛔ 静默丢弃是禁止的）')
  // 阳性对照：越过地板 ⇒ 同一个池子必须开始动（否则上面那条"0 条"可能只是判据死了）
  const overFloor = bigPool(40, { ageDays: 3 })
  const p2 = planDecaySweep(overFloor)
  assert.ok(p2.moves.length > 0, '过了地板就该动（阳性对照，防"判据死了也报 0"）')
})

test('④b 小池回退之下：绝对阈值仍然管用（纯分位只作用于大池）', () => {
  const arr = [
    mk('x1', { eff: 0.4, ageDays: 40 }),
    mk('x2', { eff: 0.9, ageDays: 40 }),
    mk('x3', { eff: 0.49, ageDays: 40 }),
  ]
  const p = planDecaySweep(arr)
  assert.deepEqual(p.moves.map((m) => m.id).sort(), ['x1', 'x3'], '小池 ⇒ 按 < 0.5 判（0.9 健康）')
  assert.equal(p.classes.healthy, 1)
})

test('⑤ 小池回退：池 < SMALL_POOL ⇒ 逐字回到绝对阈值，含 eff = 0.5 算健康那个边界', () => {
  const small = [
    mk('a', { eff: 0.499, ageDays: 40 }),
    mk('b', { eff: 0.5, ageDays: 40 }),      // ⛔ 旧边界：0.5 **算健康**
    mk('c', { eff: 0.9, ageDays: 40 }),
    mk('d', { eff: 0.1, ageDays: 40 }),
  ]
  assert.ok(small.length < SMALL_POOL, '样本必须小于回退界，否则测的不是回退路径')
  const p = planDecaySweep(small)
  // ⚠️ 顺序 = 输入顺序；这里只关心**名单**（哪两条退），所以排一下再比
  assert.deepEqual(p.moves.map((m) => m.id).sort(), ['a', 'd'], '只有 < 0.5 的两条退（0.499 与 0.1）')
  assert.equal(p.classes.healthy, 2, 'eff 0.5 与 0.9 都算健康')
  for (const m of p.moves) assert.match(m.reason, /小池回退/, '回退路径必须在理由里标明，否则事后分不清哪条口径干的')
})

test('⑥ 在册 / core / hot：不参与排名、也不占分母（分位只在可能退场的池子里算）', () => {
  const arr = bigPool(40)
  const withAnchors = [
    ...arr,
    mk('l_roster', { eff: 0.0, ageDays: 400 }),
    { ...mk('l_core', { eff: 0.0, ageDays: 400 }), decayType: 'core' },
    { ...mk('h01', { eff: 0.0, ageDays: 400 }), layer: 'hot' },
  ]
  withAnchors.find((e) => e.id === 'l_roster').inRoster = true
  const a = planDecaySweep(arr).moves.map((m) => m.id)
  const b = planDecaySweep(withAnchors).moves.map((m) => m.id)
  assert.deepEqual(b, a, '加了三个锚点之后，名单必须一字不变（它们既不参选也不占分母）')
  const p = planDecaySweep(withAnchors)
  assert.equal(p.classes['roster-anchor'] + p.classes['core-anchor'] + p.classes['hot-anchor'], 3)
})

test('⑦ rankLimitFor 纯函数：小池不设窗口，大池给"名次界"（⛔ 不是"值"）', () => {
  const small = rankLimitFor([{ id: 'a', accessCount: 0, effectiveAge: 0.3 }])
  assert.equal(small.usedQuantile, false)
  assert.equal(small.maxRank, Infinity, '小池回退 ⇒ 不看名次（由绝对阈值入场闸门管）')
  const pool = Array.from({ length: 40 }, (_, i) => ({ id: `e${i}`, accessCount: 0, effectiveAge: 0.1 + i * 0.01 }))
  const big = rankLimitFor(pool)
  assert.equal(big.usedQuantile, true)
  assert.equal(big.maxRank, 2, '40 × 5% = 2 ⇒ 窗口是前 2 名')
  // ⭐ 回归钉：**并列时窗口不许失效**（第一版拿"值"当闸门，同值时对全体为真 ⇒ 一次搬满上限）
  const tied = Array.from({ length: 40 }, (_, i) => ({ id: `t${String(i).padStart(2, '0')}`, accessCount: 5, effectiveAge: 0.3 }))
  const tiedLimit = rankLimitFor(tied)
  assert.equal(tiedLimit.maxRank, 2, '并列不改变窗口大小 —— 窗口是名次，不是值')
})

test('⑧ 每批上限仍然是爆炸半径限制器（分位不许绕过它）', () => {
  // 池 500 ⇒ 末 5% = 25 条候选；上限 = clamp(500×0.2, 20, 200) = 100 ⇒ **25 条全部装得下**
  // ⚠️ 我第一版把断言写成 `25 - cap`（= −75），那是我算错了：候选数**小于**上限时 over-limit 就该是 0。
  const n = 500
  const p = planDecaySweep(bigPool(n))
  const want = Math.max(1, Math.ceil(n * QUANTILE))
  const cap = Math.min(200, Math.max(20, Math.ceil(n * 0.2)))
  assert.equal(p.moves.length, want, `候选 ${want} 条，上限 ${cap} ⇒ 应当全部进窗口`)
  assert.equal(p.classes['over-limit'], 0, '候选没超上限 ⇒ over-limit 必须为 0')
  // 阳性对照：**把上限压到候选数以下** ⇒ over-limit 必须被数到（证明这条闸门还活着）
  const p2 = planDecaySweep(bigPool(n), 3)
  assert.equal(p2.moves.length, 3, '显式给 limit=3 ⇒ 只动 3 条')
  assert.equal(p2.classes['over-limit'], want - 3, `其余 ${want - 3} 条必须被数到 over-limit`)
})
