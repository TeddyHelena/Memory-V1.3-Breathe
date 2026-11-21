# MemoryV1.3-Lite · 候选清单（批次 1）

> **判据式，不按体积**。每条问三句：**谁在用 / 有没有第二条路 / 拆完谁少读一行**。
> ⛔ 本清单**只提候选与证据**，动了代码的必须 Teddy 点头（他 2026-10-14：「找出来的先给你过，你点头我才动代码」）。
> 基线（尺子）见 `MemoryV1.3-Lite-规模基线快照_20261014.md`。

---

## A · 过期承诺（注释写着"留待 X 再删/再接"，而 X 已经过去了）

| # | 位置 | 证据 | 建议 |
|---|---|---|---|
| A1 | `src/ingest.ts:256` `pickPool` | **零引用**（`grep` 全仓只有它自己 + 白名单）。白名单自述理由原文：*"该参数没有任何标定来源；V1.2 不引入拍脑袋的容量阈值…**留待 V1.3 标定后接入，或届时删除**"* —— **V1.3 已发布且过了门禁**（`release-check` 全绿），承诺到期 | **删**（零风险：没人调） |
| A2 | `src/route/score.ts:119` 豁免逻辑 | 注释：*"真正的豁免（对 fresh 的惩罚做减免）**要等 V1.3 有真 fresh 才有意义**"* —— 今天 V1.3 已经**有了真 fresh**（有效年龄） | ⛔ **不归 Lite**：这是算法语义 ⇒ **转 Breathe** |
| A3 | `src/writer.ts:1025` 模糊相似判重 | *"确定性重复才命中，**模糊相似留待标定**"* | ⛔ **不归 Lite** ⇒ **转 Breathe**（与"拿掉人工审核"同一处） |

---

## B · 测试专用导出（11 个）——⛔ **不一律删**，分三类

| 类 | 名单 | 判据 | 建议 |
|---|---|---|---|
| **B1 纯函数/常量** | `wakeSchedule` `wakeDuration` `flightProgress` `HALF_LIFE_BY_DECAY` `FRESH_WHEN_UNKNOWN` `MAX_PER_SWEEP` `maxPerSweepFor` `snapshotOf` `compactIntents` | 直接测纯函数是**最便宜的验证**；强行让判据走公共路径**会把判据变差**（判据的独立性是资产） | **留**（导出即"判据口"，如实标注用途） |
| **B2 第二条门** | `readIntents`（decay-sweep.ts:231） | 生产走 `readJsonlTolerant`，测试走它 ⇒ **同一件事两扇门**。让测试走生产那扇门更好 | **删**（把测试改成与生产同一扇门） |
| **B3 参照物** | `sweepDue`（decay.ts:384） | legacy 24h 判据，**只被测试当 oracle 用**（`decay-monitor.test.mjs:73` 拿它对照新判据） | **要问**：这个 oracle 还在赚钱吗？<br>它的历史使命是钉住"新旧判据分歧"，而那个分歧**已经结案并写进册** |

---

## C · 白名单 14 条

逐条自述了理由（多为"服务单测直连"/"契约表本体"/"对外契约"）。
**本批未逐条核完** ⇒ 放批次 2。已知一条落进 A1（`pickPool`）。

---

## D · 重复概念：同一个文件三种读法（轴②：能更简单地实现）

`src/decay-sweep.ts` 里三个状态读函数，**各自读一遍文件、各自校验**：

| 函数 | 现职责 |
|---|---|
| `readSweepState` | 裸读；**把"没有文件"和"文件坏了"都返回 `null`** |
| `readSweepStateCompat` | 裸读 + 给旧文件补 `lastDayKey` / `lastAutoAt` |
| `readSweepStateEx` | 裸读 + **区分**缺失/损坏/正常（今天对抗验证 B 加的） |

**收法**：`readSweepStateEx` 当**唯一的读**，另两个变薄适配
（`readSweepState = Ex(root).state`；`Compat = withLegacyDefaults(Ex(root).state)`）。
⇒ 校验只有一处、三态信息不丢、**行为等价**（`Ex.state` 在缺失与损坏时都是 `null`，与裸读一致）。

⚠️ 一处**细微差异要如实标**：`Ex` 用 `Number.isFinite(lastAt)`，裸读只判 `typeof === 'number'`
⇒ `lastAt: NaN` 在裸读里会通过、在 `Ex` 里算损坏。下游 `sweepDecision` 本来就 `Number.isFinite` 兜底
⇒ **效果中性**，但这是行为差异，要在改的时候写进提交信息（⛔ 不假装完全等价）。

---

## 本批要 Teddy 拍的（4 件）

1. **A1**：删 `pickPool`？（零引用，承诺到期）
2. **B2**：删 `readIntents`、把测试改成走生产那扇门？
3. **B3**：`sweepDue` 这个 oracle 留不留？
4. **D**：三个读函数收成一个 + 两个薄适配？

*Helena（杨瑾）· 2026-10-14 · 批次 1 · 判据式（不是体积式）*
