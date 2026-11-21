# RUN-01-R1 报告（统计修正 + 注入 drop trace）

- 环境：`final6`（执行代码 `b175304`），测试/报告仓 `ef86996` 之后 R1 提交
- dataset: `Benchmark-Synthetic v0.2.0`（54 个正例目标）
- model: `deepseek-flash`；L3 为手工 L2 注入，非宿主自动注入
- `input_tokens=null`，未接 tokenMeter

## 1. 修正后的指标（口径固定）

| 指标 | 计算 | 结果 |
|---|---|---|
| Recall Missing | targets - L1.hits | **5** |
| Injection Gap | (targets ∩ L1.hits) - L2.main | **6** |
| End-to-end Missing | targets - L2.main | **11** |
| L1 召回覆盖 | 49/54 | **90.74%** |
| L2 注入覆盖 | 43/54 | **79.63%** |
| 已召回目标注入率 | 43/49 | **87.76%** |

旧报告的 11 个 injection_gap 把 5 个 Recall Missing 重复计入；真正 Injection Gap 为 6。旧报告保留在 `report-legacy.md`。

## 2. L2 逐目标 drop trace

| 用例 | 未进 main 目标 | L1 是否召回 | drop_reason |
|---|---|---|---|
| A2-03 | l27 | no | gate-in |
| A2-04 | l18 | yes | gate-in |
| A2-04 | l24 | yes | gate-in |
| A3-07 | l01 | no | not-recalled |
| A3-10 | l15 | no | gate |
| A3-10 | l16 | yes | gate-in |
| A3-10 | l18 | no | gate |
| A3-10 | l24 | no | gate |
| A3-11 | l17 | yes | gate-in |
| A3-11 | l20 | yes | gate-in |
| A3-12 | l25 | yes | gate-in |

**结论**：6 条真正的 Injection Gap 全部是 `gate-in`（相对门槛）或 `budget-chars` 造成，不是“未召回”；A3-10 的 3 个未召回目标是 `gate`（emergent 硬门禁）。

## 3. 定向验证

### A3-07a / A3-07b

- A3-07a「Alpha 项目上次决定用的锁是什么？」：L1 top8 含 l01（rank4），main 含 l01；提供项目线索后可恢复。
- A3-07b「上次说的那个锁，是哪个项目？」：L1 为空，main 为空。无前序上下文时系统没有猜 Alpha，符合“应追问”的预期；这不是召回缺陷，是夹具缺上下文。

### A3-10 多意图拆分实验

- 原始查询：缓存+锁一起；L1 只召回 l16/l19，L2 只注入 l19。
- 拆 Q1「哪些项目有缓存？」：L1 命中 l16/l19；L2 仍只注入 l19（l16 `gate-in`）。
- 拆 Q2「哪些项目有锁？」：L1 为空（单字“锁”没有有效 query 解析）；拆分本身不是充分修复。
- 结论：多目标需要“意图拆解 + 每意图召回 + 覆盖感知合并”，当前只做单次全局排序，gate-in 会继续丢目标；Q2 还暴露 query 解析问题。

### A2-03 索引重建

- l27 在「Gamma 索引重建耗时」查询中 rank1（score 25.8178）；在 A2-03 的部署/发布查询中 rank7、未进 top5。
- 这不是索引重建数据丢失；是查询语义与 topK 排序问题。**不改索引重建流程。**

### Duplicate Injection Rate（新增观察）

- 数据集 v0.2.0 同时有项目内记录与 `[G]` 全局镜像，A1-01/A1-03 等 main 中出现同一事实两份。
- 这是**测试夹具**的双层设计，不是生产容器实测；不能据此判定生产重复注入。
- 已登记观察项，后续如需做真实重复注入，应另建不含镜像的 v0.3 数据集。

## 4. L3（未重跑）

- 47 pass / 6 partial_l2 / 0 错误编造 / 负例 13/13。
- A3-07a/b 未跑 L3；它们只用于夹具归因。

## 5. 没做的修复

- 未改 `gate_in_keep_fraction`、未改 `max_entries`、未改 Router 排序；需要先由 Teddy 拍“多目标覆盖优先于纯相关性”的策略，再改。
- 未启动 RUN-02。

