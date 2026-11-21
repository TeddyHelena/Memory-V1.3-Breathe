# R3-Final：Host-level Cost & Downstream Validation（设计，待执行）

> 目的：只补 B 的两项验收——宿主实际输入 Token、L3 下游验证。不改生产 Router，不合并 B，不启动 RUN-02。

## 1. 两个计量层

| 层 | 来源 | 用途 | 当前 |
|---|---|---|---|
| Payload estimate | TokenMeter.estimateMessage | A/B 影子内容成本 | 已完成 |
| Host actual input tokens | provider `usage.inputTokens`，经 `llm/stream` 收据 | 完整 Agent 输入成本 | 本轮补 |

- `input_tokens` 只填 provider usage；没有就保留 null，禁止估算冒充。
- A/B 必须在同一模型、系统提示、工具定义、历史上下文快照下比较，只替换 L2 payload。
- 记录 `cacheReadTokens/cacheWriteTokens`，不把缓存命中当上下文缩短。

## 2. L3 定向覆盖

必测场景：
1. B 新增目标的 6 条 case（A2-04/A3-10/A3-11/A3-12 等）。
2. 单目标回归样本。
3. 负例拒答。
4. 多目标比较。
5. 跨项目隔离。
6. 模糊指代/合理追问（A3-07b）。

A/B 各用对应影子 L2 快照，不重新检索；同一模型、Prompt、参数。

## 3. 记录

每条：
- case_id、arm、model、prompt_hash、system_hash、tools_hash
- l2_snapshot_hash
- request_id
- input_tokens / output_tokens / cache_read_tokens / cache_write_tokens
- agent_input_hash（已有）
- answer、verdict、error_class

## 4. 验收

| 项 | 条件 |
|---|---|
| Token 平均 | B 相对 A ≤15% |
| 单条预算 | 不突破既有上下文预算；高增幅 case 必须解释 |
| 成本收益 | 新增目标覆盖 / 新增 Token 报告，不替代 15% |
| L3 | B 不得比 A 产生更多错误引用/跨项目污染/无证据断言 |
| 稳定性 | 同配置三次回放一致 |

## 5. 未完成即不合并

- Host actual token 全部为 null → R3-Final 失败，不进入生产评审。
- L3 未跑 → 不合并。
- C 不参与本轮；RUN-02 暂缓。
