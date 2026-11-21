# RUN-01 A类最终报告（2026-11-10）

- cases: **53**（正 40 / 负 13）
- dataset: `Benchmark-Synthetic v0.2.0`（14 项目内 + 14 global，4 项目）
- commit: `b175304` / final6
- model: `deepseek-flash`
- `input_tokens`: **null**（未接 ctx.tokenMeter；`input_chars` 另记，不能当 Token 用）
- L3 输入：按 L2 `main` 手工拼的摘要块，**不是宿主自动 `【本轮唤起】` 注入**

## 1. 汇总

| 指标 | 结果 |
|---|---|
| Recall Missing（目标未进 top5） | **5** |
| Injection Gap（目标召回但未进 main） | **11** |
| L3 全对 | **47/53** |
| L3 部分（受 L1/L2 缺口限制） | **6** |
| L3 错误/编造 | **0** |
| 负例拒答 | **13/13** |
| Agent Misuse | **0** |
| Wrong Evidence（top1 非目标） | **0** |
| Model Guess（无 L1/L2 证据却答对） | **0** |

## 2. 失败/缺口

| 用例 | 类型 | recall_missing | injection_gap | L3 结果 |
|---|---|---|---|---|
| A2-03 | Injection Gap | l27 | l27 | partial_l2 |
| A2-04 | Injection Gap | — | l18,l24 | partial_l2 |
| A3-07 | Recall Missing | l01 | l01 | partial_l2 |
| A3-10 | Injection Gap | l15,l18,l24 | l15,l16,l18,l24 | partial_l2 |
| A3-11 | Injection Gap | — | l17,l20 | partial_l2 |
| A3-12 | Injection Gap | — | l25 | partial_l2 |

## 3. 证据文件

- `results.jsonl`：每 case 的 L0/L1/L2/L3 一行。
- `l1l2-full.json`：L1/L2 原始证据。
- `l3-full.json`：L3 回答与判定。
- `manifest.json`：dataset sha256 / commit / model / clock_mode。

## 4. 结论

- 目标条目整体可召回；但多目标/跨项目查询的 **main 注入覆盖不足**：A2-04、A3-11、A3-12 都是“召回部分、只注入一条”。
- A3-10 同时有召回缺失；A3-07 的模糊指代完全未命中。
- L3 没有出现“无证据编造”：13 个负例全部拒答；6 个 partial 全部能归因到 L1/L2 缺口，不是 Agent 自行补全。
- **不能宣称 RUN-01 全绿**；检索召回和多目标注入仍是明确短板。

## 5. 边界

- 这不是完整 A1 单窗口 10 轮长上下文实测；是 A 类检索用例的隔离容器基线。
- L3 是手工 L2 摘要注入，不是宿主自动注入；L2→L3 宿主边界 hash 只在 B0 单独验证过，未逐用例绑定。
- 未运行 RUN-02/03。

