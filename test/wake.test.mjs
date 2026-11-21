/** 「唤醒」转场的**节奏层**（纯逻辑）—— ⛔ 不含任何 DOM / canvas */
import { test } from 'node:test'
import { FIELD, WAKE_LANDING, burstAt, flightProgress, landingOffsets, landingRect, particleField, settleBump, springFor, travelAt } from '../lib/wake-fx.js'
import assert from 'node:assert/strict'
import { TL, ms, wakeSchedule, wakeDuration } from '../lib/wake.js'

test('① 时间线常量照抄原型（改它们 = 改仪式感）', () => {
  assert.equal(TL.solid, 240)
  assert.equal(TL.hold, 560)
  assert.equal(TL.handoff, 150)
  assert.equal(TL.flight, 1500)
  assert.equal(TL.settle, 320)
  assert.equal(TL.slide, 1150)
})

test('② speed 只缩放时长（唯一总旋钮）', () => {
  assert.equal(ms('flight', 1.0), 1500)
  assert.equal(ms('flight', 0.8), 1875)   // 0.8 = 整体慢 25%
  assert.equal(ms('flight', 2.0), 750)
})

test('③ 顺序：solid → handoff → flight → settle → slide（且 switch 落在 slide 起点）', () => {
  const s = wakeSchedule(1).map((x) => x.what)
  assert.deepEqual(s, ['solid', 'handoff', 'flight', 'settle', 'switch', 'slide'])
})

test('④ 时刻是累加的（间隔就是规格里的数）', () => {
  const by = Object.fromEntries(wakeSchedule(1).map((x) => [x.what, x.at]))
  assert.equal(by.solid, 0)
  assert.equal(by.handoff, 240 + 560)                       // solid + hold
  assert.equal(by.flight, 240 + 560 + 150)                  // + handoff
  assert.equal(by.settle, 240 + 560 + 150 + 1500)           // + flight
  assert.equal(by.slide, 240 + 560 + 150 + 1500 + 320)      // + settle
  assert.equal(by.switch, 240 + 560 + 150 + 1500 + 320)     // 与 slide 同一时刻（切过去再滑入）
})

test('⑤ 总时长含 slide 本身（⛔ 别把 slide 的起点当终点）', async () => {
  const { wakeDuration } = await import('../lib/wake.js')
  const end = 240 + 560 + 150 + 1500 + 320     // switch 时刻
  assert.equal(wakeDuration(1), end + 1150)
})

// ══ 【2026-10-14 特效层】wake-fx 纯逻辑：把"手感"变成可断言的数 ══════════════════
test('fx ① 弹簧按 flight 时间尺度标定：落定、超调有界、不振荡', () => {
  const flight = 1500
  const k = springFor(flight)
  const at = (t) => flightProgress(t, flight, k)
  // 落定：flight 那一刻进入 2% 带
  assert.ok(Math.abs(at(flight) - 1) < 0.02, `flight 末应落定，实测 ${at(flight).toFixed(4)}`)
  // 超调有界（原型注："弹簧的前段才是眼睛读到的速度" ⇒ 允许轻微超调，但别晃）
  let maxOver = 0
  for (let t = 0; t <= flight + 320; t += 10) maxOver = Math.max(maxOver, at(t) - 1)
  assert.ok(maxOver >= 0 && maxOver < 0.15, `超调应在 [0,15%)，实测 ${(maxOver * 100).toFixed(2)}%`)
  // 起点为 0、单调推进过半
  assert.equal(at(0), 0)
  assert.ok(at(flight * 0.5) > 0.5, '前半段就该走完一半以上（前段快、后段收）')
  // 不同 flight ⇒ 参数真按它推（⛔ 不写死秒数）
  assert.ok(springFor(750).omega > springFor(1500).omega, '更短的 flight 必须换来更硬的弹簧')
})

test('fx ② settle 的"晃一下"：从 0 起、看得见、收干净、只来回一次', () => {
  const settle = 320
  assert.equal(settleBump(0, settle), 0, '起点必须是 0（不许跳变）')
  assert.ok(Math.abs(settleBump(settle, settle)) < 0.001, '末值必须收干净')
  let peak = 0
  for (let t = 0; t <= settle; t += 5) if (Math.abs(settleBump(t, settle)) > Math.abs(peak)) peak = settleBump(t, settle)
  assert.ok(Math.abs(peak) > 0.01 && Math.abs(peak) < 0.06, `幅度要看得见又不夸张，实测 ${(peak * 100).toFixed(2)}%`)
  // 过零次数：晃一下就稳（不是来回振荡）
  let zc = 0, prev = 0
  for (let t = 0; t <= settle; t += 2) { const v = settleBump(t, settle); if (prev !== 0 && Math.sign(v) !== Math.sign(prev) && v !== 0) zc++; if (v !== 0) prev = v }
  assert.ok(zc >= 2 && zc <= 4, `过零次数应 2–4（来回一两次），实测 ${zc}`)
})

test('fx ③ 粒子：确定性 + 固定窗口 + 落点铺满（修"终点跳"的那条）', () => {
  const a = particleField(50, 12345)
  const b = particleField(50, 12345)
  assert.equal(JSON.stringify(a), JSON.stringify(b), '同种子必须完全一致（截图回归的前提）')
  assert.notEqual(JSON.stringify(a), JSON.stringify(particleField(50, 999)), '换种子必须不同')
  // 炸开偏移必须收在单位场内（∈[-1,1] 的"半个场宽/场高"）⇒ 与卡片尺寸无关
  const inField = (p) => Math.abs(p.bx) <= 1 && Math.abs(p.by) <= 1
  assert.ok(a.every(inField), `粒子炸开偏移必须收在**固定窗口** ${FIELD.w}×${FIELD.h} 内（⛔ 不随卡片尺寸变）`)
  assert.ok(a.every((p) => p.size > 0 && p.delay >= 0 && p.delay <= 0.3), '大小/延迟要在合理区间')
  // 落点铺满：半径要接近上限（不是全挤在圆心 —— 那就是"一个点突然变成大圆"的终点跳）
  const offs = landingOffsets(200, 20261014)
  const rs = offs.map((o) => Math.hypot(o.dx, o.dy))
  const maxR = Math.max(...rs)
  const midCount = rs.filter((r) => r > 0.3).length
  assert.ok(maxR > 0.7 && maxR <= 0.96 + 1e-9, `落点应铺到接近 0.96，实测 max ${maxR.toFixed(3)}`)
  assert.ok(midCount > 200 * 0.8, `大多数粒子不该挤在圆心附近，实测 ${midCount}/200`)
})

test('fx ④ 落点几何：幽灵布局 = 最终布局（靠**单一定义处**，不是两份各自写）', () => {
  // 数值必须与 MemoryPanel 里 .who 胶囊的几何一致：胶囊 left:14 top:12、padding 5、头像 34
  assert.deepEqual(WAKE_LANDING, { capsule: { left: 14, top: 12 }, pad: 5, avatar: 34 })
  assert.deepEqual(landingRect({ left: 0, top: 0 }), { x: 19, y: 17, r: 17 })
  assert.deepEqual(landingRect({ left: 100, top: 50 }), { x: 119, y: 67, r: 17 })
})

test('fx ⑤ 两段接力：先"炸开"再"飞行"（⛔ 不许合成一段 —— 那会变成整体平移）', () => {
  const flight = 1500
  const k = springFor(flight)
  // 炸开：从 0 起、在 burstFrac 内到 1、之后保持 1（单调不回头）
  assert.equal(burstAt(0, flight), 0, '炸开必须从 0 起')
  assert.ok(Math.abs(burstAt(flight * 0.28, flight) - 1) < 1e-6, 'burstFrac 处应炸到位')
  assert.equal(burstAt(flight * 0.5, flight), 1, '炸开之后不许回头')
  let prev = -1
  for (let t = 0; t <= flight * 0.28; t += 10) { const v = burstAt(t, flight); assert.ok(v >= prev, '炸开必须单调'); prev = v }
  // 飞行：前段延迟（延迟系数内恒为 0），末了落定
  assert.equal(travelAt(0, flight, k), 0, '飞行必须从 0 起')
  assert.equal(travelAt(flight * 0.18, flight, k), 0, '延迟段内不许起飞')
  assert.ok(Math.abs(travelAt(flight, flight, k) - 1) < 0.02, 'flight 末必须落定')
  // ⭐ 两段的分工：炸开主要发生在前 28%，而那时"飞行"几乎还没动 ——
  //    这正是第一版缺的东西（合成一段时，150ms 整团就已经被拉向左上角了）
  const t150 = 150
  assert.ok(burstAt(t150, flight) > 0.5, `150ms 时炸开该过半，实测 ${burstAt(t150, flight).toFixed(2)}`)
  assert.ok(travelAt(t150, flight, k) < 0.06, `150ms 时飞行该几乎没动，实测 ${travelAt(t150, flight, k).toFixed(3)}`)
})

// ══ 【2026-10-14 对抗验证 F】三条护栏：⛔ 不许再有"静默失效" ═════════════════════
test('fx ⑥ speed 收敛：非有限 / 0 / 负数 / 过大 ⇒ 六步 at 必须仍是**有限数**（修前 NaN ⇒ 转场静默消失）', () => {
  for (const bad of [0, -1, NaN, Infinity, -Infinity, 1e9, 1e-9]) {
    const steps = wakeSchedule(bad)
    assert.ok(steps.every((s) => Number.isFinite(s.at)), `speed=${bad} ⇒ 步表出现非有限 at（setTimeout(NaN) 当 0 ⇒ 转场静默消失）`)
    assert.ok(Number.isFinite(wakeDuration(bad)), `speed=${bad} ⇒ 总时长非有限`)
  }
  // 过大要夹住（否则 flight 极短 + 弹簧发散）
  assert.ok(wakeSchedule(1e9)[2].at < 1000, '极大 speed 必须被夹住，不能把时间线压到近乎 0')
  // 正常值不许被夹错（1.0 是基准）
  assert.equal(ms('flight', 1), TL.flight, 'speed=1 必须原样（⛔ 别把正常路径也改了）')
})

test('fx ⑦ springFor 护栏：flightMs 极小/非有限 ⇒ 参数必须有界（修前 ≤15ms 超调 1e+47%）', () => {
  for (const bad of [0, -5, NaN, Infinity, 1, 5]) {
    const k = springFor(bad)
    assert.ok(Number.isFinite(k.omega) && k.omega > 0, `flightMs=${bad} ⇒ ω₀ 非有限/非正`)
    // 用返回值推进一次，确认不发散
    const flight = Number.isFinite(bad) && bad > 0 ? bad : 1500
    let p = 0
    for (let t = 0; t < 200; t += 4) p = flightProgress(t, flight, k)
    assert.ok(Number.isFinite(p) && Math.abs(p) < 10, `flightMs=${bad} ⇒ 弹簧发散（末值 ${p}）`)
  }
  assert.ok(springFor(10).omega <= springFor(50).omega, '过小的 flightMs 必须被夹到下限（ω₀ 不许无限大）')
})
