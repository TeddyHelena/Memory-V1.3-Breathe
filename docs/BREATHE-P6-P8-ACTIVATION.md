# Breathe P6–P8 激活契约（2026-10-19）

> 状态：**P4/P5 已实现（影子，不改线上）；P6–P8 未激活。**
> 本文件是激活条件与回滚路径的唯一清单；未满足前，任何 P6–P8 行为都不许打开。

## 一 · 为什么现在不能开

| 阶段 | 开启前的硬条件 | 现状（2026-10-19） |
|---|---|---|
| **P6 渲染接管** | ① P5 连续 14 个活跃日 **unexplained=0**（guarded 差异不算冲突）② `assembly-ledger` 缓存基线已测 7 活跃日并冻结 ③ 翻转次数 ≤1/天 | B1 后需按新代码重攒 14 活跃日；render 基线仍有效 |
| **P7 判据接管** | ① P6 稳定 ② 公示 N 已拍（max(3 活跃日, 7 日历日)）③ 真实公示周期已跑通（2026-10-26：due 20/20、archive 20、新批 10、幂等）④ P0-1 已按 A 验证（见 §四之二） | **P7 内部条件已满足；仍被 P6 卡，生产禁开** |
| **P8 拆门** | ① P7 稳定 ② 三天演练：pending 恒空、启动不抛 ③ 30 活跃日新增孤儿=0 | 未开始 |

**B1 追加（2026-10-26）**：池内分位已并入链级（`quantileMoves`）；到期批次对“排名变化掉出当前 moves”的条目补 synthetic move，p43/p44 不再算未解释分歧、也不会静默留库；P7 计划来源变了 ⇒ P5 14 活跃日与真实 P7 周期需按新代码重跑。

**结论：P6–P8 的代码可以写，但默认必须关；打开的动作由 Teddy 在条件满足后单独拍。**

## 二 · 开关设计（默认全 false）

```yaml
chainJudge: false        # P7：链级判据接管（单生产者 + 公示）
chainRender: false       # P6：档位渲染（full→summary→title）
publicNotice: false      # P7：公示制（沉默=同意）
autoPromote: false       # P8：候选自动转正
```

⛔ 四个开关**互不连锁自动打开**；每个都必须单独拍板、单独验证。
⛔ 任何开关打开后，`runSweep` 的写入路径只允许一个来源（单生产者）。

## 三 · P6 最小实现范围（开关关闭时不执行）

1. 从 `planChainSweep` 拿每个条目的 `tier`；
2. `tier → 注入形态`：`full→正文`、`snapshot→摘要`、`outline→标题`、`forget→不注入`；
3. 只在 `chainRender=true` 时覆盖 `persona.ts` 的 `hotMode`；
4. 翻转记账：`events/tier-change.jsonl`（from/to/reason），**每天 ≤1 次**；
5. 缓存基线：**源是 `events/render.jsonl` 的 `section==='hot'` 字符数**（`AssemblyLedger` 只在内存，没有 `assembly-ledger.jsonl` 产者）；先测 7 个活跃日，`chars>0` 且 p50>0 才冻结为 `chain-render-baseline.json`；无基线不许开。
   - 2026-10-19 修复：`scripts/chain-render-baseline.mjs` 已改为读 `events/render.jsonl` 并加 `chars>0 && p50>0` 冻结条件。
   - **2026-10-26 加闸门**：`apply` 启动时 `chainRenderBaselineOk()` 校验 `chain-render-baseline.json`（`frozen=true`、`days>=7`、`chars.p50>0`）；不满足 ⇒ `chainRender` 本次强制退回旧渲染并 error，不再靠人工。

## 四 · P7 最小实现范围

1. **单生产者**：`runDueSweep` 的 `moves` 只来自 `planChainSweep`；旧 `planDecaySweep` 降为 `blocked` 前置（never-delivered 位）；
2. **公示**：濒死清单写入 `events/publication.jsonl`（**字段是** `batch/ids/publishedDay/expireDay`，空清单也落「今日无」）；到期重读 `pin` 后消费；`N` 当前实现写死 3，契约值是 `max(3 活跃日, 7 日历日)`，**未参数化前不许开**；
   - **P0-1 已按 A 修复（2026-10-19 晚）**：同一时刻只允许一个未结批次（prev 未到期不落新行）；N=max(3 活跃日,7 日历日) 两个时钟取较晚者。**仍需真实周期验证**，未验证前 `publicNotice` 不开。详见 vault 内 2026-10-19 修复单第十节。
3. **钉住**：`pin` 写旁挂 `pins.json`；被 pin 的条目**永不遗忘**（2026-10-19 起 `runSweep` 对所有来源的计划统一过滤 pins，legacy 路径也生效；`memory_pin` 仍需 `allowWrite=true` 才注册）；
4. **空清单也要落一行「今日无」**（否则“漏一天重置”会让健康系统永远过不了）。

## 五 · P8 最小实现范围

1. 只拆「进候选区」：候选自动转正，**保留配额**（每活跃日 ≤3、真会话 id、相似度闸门）；
2. 保留拒绝权（`pin` 与人工 reject）；
3. 孤儿检测：`scripts/orphan-report.mjs` 每日跑，30 活跃日新增孤儿=0 才允许继续。

## 六 · 回滚（任一阶段）

| 阶段 | 回滚动作 |
|---|---|
| P6 | `chainRender=false` ⇒ 恢复全 full（渲染只读，不动数据） |
| P7 | `chainJudge=false` ⇒ 回条目级判据；已归档批次按 batch 回滚 |
| P8 | `autoPromote=false` ⇒ 重开人工门（拒绝权保留） |

## 七 · 当前可验证的部分

- `node scripts/chain-shadow.mjs "<容器根>"` —— P5 影子 + 新旧分歧（只读）
- `node scripts/p0-acceptance.mjs "<容器根>"` —— P0 五项（已全绿）

## 八 · 单生产者的当前边界（2026-10-19 · 第三轮审核后更正）

`chainJudge=true` 且 `publicNotice=false` 时：启动 / 定时 / 手动三路都用 `planChainSweep`（启动与定时走 `chainPlanForToday`，手动每次**重算**，不复用缓存）。

`publicNotice=true`（P7 公示）时**不是三条路**，而是：

| 路径 | 行为 |
|---|---|
| 启动 | 唯一 mover：只搬 `plan.moves ∩ due`；先落公示、扫描后落 due 账 |
| 定时自检 | **不注册**（tick 会先吃掉当天闸门；长开不重启时 P7 衰减停摆——已知边界） |
| 手动 `/decay-sweep` | 直接返回 `ran:false + reason`，**不跑 runSweep、不碰闸门**（点一次不等于“沉默 N 天”的同意） |

`publicNotice=true` 但 `chainJudge=false` ⇒ 本次扫描给**空计划**（fail-closed），不会退回 legacy 立即遗忘。

⚠️ 还要依赖 `decayDailyCheck=true`：它关着时启动块不跑，公示与 due 都不会发生。
