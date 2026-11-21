# RUN-01-R3 B 条件准入影子验证

- dataset: Synthetic v0.2.0 / 53 cases / 54 targets
- execution: exact test harness, no production Router change
- L3: not run
- Token: **payload Token 由 DSH tokenMeter.estimateMessage 计算**（启发式 chars/4+overhead），不是 provider usage；`input_tokens` 仍为 null

## 1. B 结果

| 指标 | A | B |
|---|---:|---:|
| Target Coverage | 79.63% | 90.74% |
| 平均注入字符 | 100.8 | 105.2 |
| 新增目标 | — | 6 |
| 删除 A 目标 | — | 0 |
| B.main ⊇ A.main | — | 53/53 |

B 新增的 6 条全部是 L1 已召回、映射到目标、ratio≥0.35 的候选；A.main 一条未删。

## 2. 逐 case 新增

| case | intent | A main | B main | added |
|---|---|---|---|---|
| A2-04 | multi_project | l15 | l15,l18,l24 | l18,l24 |
| A3-10 | multi_project | l19 | l19,l16 | l16 |
| A3-11 | multi_project | l28 | l28,l17,l20 | l17,l20 |
| A3-12 | multi_project | l27 | l27,l25 | l25 |

## 3. Token / 预算

| 指标 | A | B |
|---|---:|---:|
| 平均 payload Token | 52.4 | 54.3 |
| P95 payload Token | 76 | 76 |
| 最大 payload Token | 77 | 77 |

- 平均增幅：**8.30%**（正例）；P95 增幅 59.09%，最大增幅 108.70%。
- 平均增幅 ≤15%：**通过**；但 4 条多目标查询单条增幅 >15%（基数小），必须报告，不能只看平均。
- 所有 B payload 字符未超现有 hard_cap（本轮 0 条预算超限）。
- token 来源是 tokenMeter 启发式，**不能冒充 Agent 实际输入 Token**；后者仍缺。

## 4. 边界检查

- 空 A（B-08）：策略仍先算 `ratio≥0.35`；低分目标会落到 `uncovered_low_relevance`，不会因为 A 为空就全放行。
- 单目标 37/37、负例 13/13 与 R2 一致；B 对非多目标不触发。
- 预算：B 只追加，不删 A；若超预算记 `uncovered_budget_constraint`（本轮未触发）。

## 5. C 单调性

- C 规则版相对 A **没有删除 A.main**（A2-04/A3-11/A3-12 的 A 条目都保留）。
- “C 丢 l25”是相对 B 的目标覆盖差异：C 子查询没有召回 l25；l25 从未进入 A.main，不是 C 删了 A 的证据。
- C 仍不作为生产候选；模型版完全搁置。

## 6. L1 独立观察

- A3-07a（带 Alpha 线索）：l01 在 L1 top8（rank4），可召回。
- A3-07b（无上下文）：L1 为空，系统不猜项目；这是合理追问场景。
- A3-10「锁」子查询：L1 为空；这是 query 解析/召回问题，不是 B 能修的。

## 7. 未通过项

- Token 验收只完成 **payload token**（tokenMeter 启发式）；Agent 实际输入 token 仍为 null，不能当生产成本结论。
- B-08 高/低边界已有自动红测：`b-boundary.test.mjs` 4/4（低相关拒绝、达标准入、预算保护、阈值边界）。
- 不启动 RUN-02，不合并生产。

