# RUN-01-R3：Conditional Admission Validation（影子设计，待审）

> 状态：设计 + 验收用例，**未执行**；生产 Router 不修改；RUN-02 继续暂缓。

## 0. 长期原则

> Memory 的增强策略必须尽量可叠加，而不是相互替代：原始 Router 已找到的有效证据，增强策略可以补充、重组、提高覆盖，但不能在没有明确理由时把它丢掉。

R3 先验证 B 是否满足这条原则，再谈任何合并。

## 1. 已拍板范围

| 项 | 决策 |
|---|---|
| B 条件准入 | 下一轮优先验证 |
| B 适用范围 | 仅 L1 已召回、且明确映射到子目标的候选 |
| C 规则版 | 保留研究，暂不合并 |
| C 模型版 | 暂停主线，先补解析完整性与回退 |
| L1 查询解析 | 独立研究，不与 B 混合 |
| 生产 Router | 不改 |
| RUN-02 | 继续暂缓 |

## 2. B 的精确定义

对每个 case：

1. 只处理 `intent_type ∈ {multi_aspect, multi_project, multi_project_compare}` 且 `confidence ≥ 0.7` 的查询。
2. 候选必须同时满足：
   - 在 L1 召回集合里；
   - 属于该 case 的明确子目标/项目范围；
   - 未出现在 A 的 main 中。
3. 不得新增 L1 没召回的目标；不得用 C 的子查询结果。
4. **单调性**：`B.main ⊇ A.main`。B 只能加，不能删 A 已有条目。
5. 相关性底线（防止“多目标”成为放低质量的借口）：
   - `score_ratio = candidate.score / reference.score ≥ 0.35`；
   - `reference.score` = 同一原始查询、同一检索配置下，L1 中映射到**该子目标**的最高有效候选分数；不是全局最高分，也不是 A.main 最高分；分母 ≤0 标记 `ratio_unavailable`；
   - 若某个目标只有低于底线的候选，标记 `uncovered_low_relevance`，不加入。
6. 预算保护：B.main 只追加，不删除 A.main；若追加会突破既有上下文预算，保留 A.main 并记录 `uncovered_budget_constraint`，不得截断 A。
7. 每条新增候选记录：
   `target_id / sub_intent / l1_rank / l1_score / score_ratio / admission_reason`。

阈值 0.35 是本轮实验参数，不是永久产品指标；必须做边界对照。

## 3. B 边界样本（验收用例）

| ID | 场景 | 输入/构造 | 预期 |
|---|---|---|---|
| B-01 | 一高一低两目标 | 目标 H 高分进 L1；目标 L 低分进 L1 | H 可加；L 低于 0.35 不加，记 low_relevance |
| B-02 | 两目标都高分 | H1/H2 均 top5 | 两条都可加；B.main ⊇ A |
| B-03 | 单目标 | 普通事实查询 | B.main == A.main |
| B-04 | 负例 | GT 不存在 | B.main == A.main；不补候选 |
| B-05 | L1 缺失 | 多目标，其中一个目标未召回 | B 不凭空补；记 recall_missing |
| B-06 | 模糊/低置信 | 「上次那个方案」 | 回退 A；不触发 B |
| B-07 | 跨项目隔离 | 查询只允许 Alpha | 不加入 Beta/Gamma 目标 |
| B-08 | A main 为空 | 基线空注入 | 只能加达到 ratio≥0.35 的目标；低相关目标仍拒绝，不能把空上下文当放宽理由 |

## 4. C 的单调性分析（只分析，不合并）

R2 事实：C 规则版补回 `A2-03/l27`，同时丢掉 `A3-12/l25`，总覆盖率相同但组成被替换。

R3 只做分析：
- 对每个多目标 case 计算 `removed_from_A = A.main - C.main` 与 `added = C.main - A.main`；
- 任何 removed 必须给出原因；无原因即违反单调性原则；
- 重跑 C 规则版，确认 l25 丢失是子查询召回空、合并排序、预算还是其他；
- C 模型版不进入本轮主线。

## 5. L1 独立分析（不与 B 混合）

- 对 A3-10 的「缓存」「锁」分别做 query 解析 → L1 召回 → 记录命中/空；
- 对 A3-07a（有上下文）与 A3-07b（无上下文）分开；
- 不改 B，不用 B 的结果解释 L1 缺失；
- 产出：`L1-missing-causes.json`。

## 6. Token 与噪声

- 接入真实 tokenMeter；`input_tokens` 不再为 null；
- 同时记录 `input_chars`，两者分开；
- Token 统计口径：字段明确 Memory 注入、检索/改写、Agent 输入输出分列；
- Noise 分三类：GT 目标、GT 相关辅助、真正无关；不能把所有非 GT 都算噪声；
- B 新增的 token 与 coverage 增益必须同表报告：`coverage_gain_per_added_token`。

## 7. 指标与验收

| 指标 | 要求 |
|---|---|
| 单目标回归 | 37/37 main 不变；Top1 不降 |
| 负例回归 | 13/13 拒答不降；无新增事实断言 |
| B 覆盖 | 六个真实 Injection Gap 的改善可重复 |
| B 单调性 | B.main ⊇ A.main，无删除 |
| B 边界 | 低相关目标不被强行注入 |
| 噪声 | 新增 non-target ≤ 1 条/查询（实验阈值） |
| Token | 平均 +≤15%，单条不超现有硬预算；真实 token 必填 |
| 稳定性 | 同一配置三次回放，结果一致 |
| L1 | A3-10/A3-07 的缺失有明确层位归因 |

## 8. 执行边界

- 全部为影子回放，不改变 Agent 实际输入；
- 固定 53 条 GT/dataset hash/model/config；
- A 是唯一基线；B 不读 C；C 不读 B；
- L3 如做，必须使用对应影子 L2 快照，不能重新检索；
- 不合并生产，不启动 RUN-02。

## 9. 交付物

- `report.md`、`results.jsonl`、`decision-trace.jsonl`
- B 边界样本结果
- C 单调性分析
- L1 独立分析
- token/noise 表
- manifest（dataset hash、execution commit、model、intent mode、3 次回放 hash）

## 10. 待审点

1. B 的 `score_ratio ≥ 0.35` 是否接受为实验阈值？
2. B 只允许“目标候选”，还是也允许“目标相关辅助候选”？
3. tokenMeter 接入后，Token 增幅上限 15% 是否维持？
4. C 单调性分析是否只做规则版，模型版完全搁置？
