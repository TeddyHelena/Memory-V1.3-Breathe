# B0 连通性验收（2026-11-10 实测）

环境：`memory-ui-preview` 指向 `dsh-memory-container-breathe-final2`；生产 final2 已启动（`/diag` 0.16.0 / 167 / hotOrder 18）。

| 检查项 | 结果 | 证据 |
|---|---|---|
| API | 通过 | `/diag` 200；`/ui` 200（792,833 bytes） |
| UI 三镜头 | 通过 | 真实鼠标点击：球/链/列表；链 `nodes=10`，系统「记忆系统」 |
| 身份页 | 通过 | 真实点击 `.who` 开面板；写入 `B0TEST/B0USER` → `/identity` 读回；已恢复空字段 |
| 链页 | 通过 | 真实点击链 lens + ring；`#ch-detail` 显示「Breathe / 完整 / 整个项目 · 1 个环 · 9 条」 |
| Memory 写入 | 通过 | 抽屉改标题 → 保存 → `/entry/l103` 读回新标题；已恢复「没开工单不写代码」 |
| Memory 检索 | 通过 | `searchLongterm("兄妹排障法 决策树 拖不动")` → `[l49,l47,l50,l48,l-e05]` |
| Context Injection | 通过（路由层） | `Router.route` main → `[l49,l50,l48,l47,l46,l40]`，含目标 l49；注入摘要 713 chars；`sha256=27a69ac2…eeb849c` |
| 隔离 | 通过 | 同样查询，正确 project=dsh-memory-container 时 main 含 p34；换成 `__wrong__` 时 p34 不在 main/candidates |

## 未覆盖/边界
- L3 Agent 实际输入 hash 尚未采（当前 hash 是 Router 注入内容，不是 Agent 会话上下文）。
- 故障注入已有 save 500/坏 JSON/网络断开证据，但不在本表重复。
- 身份保存测试写入了测试值后已恢复；预览 identity 字段当前为空。

**结论：B0 通过（服务端 + 真实点击 + 写入/读取 + 路由注入 + 隔离）。**

## L3 实际输入 Hash（已实现，待重启实采）
- 采集点：宿主 `llm/stream` 最终发送边界；不是 Router 层。
- 文件：`<containerRoot>/llm-receipts.jsonl`；每次模型请求一行。
- 字段：`request_id / session_id / provider / model / agent_input_hash / input_chars / input_tokens / injection_hash / injection_hash_match / injection_snapshot`。
- `agent_input_hash` 覆盖 provider/model/messages/system/tools 的稳定序列化；`injection_hash` 来自本轮路由渲染，二者分开，禁止互相冒充。
- `input_tokens` 当前为 `null`（未接 tokenMeter）；`input_chars` 已记录。
- 单测：`test/llm-receipts.test.mjs`；全量 **646/646**。
- 待办：重启后真实发一轮 Agent 请求，读 `llm-receipts.jsonl`，确认 `injection_hash_match=true`，并把该行贴进 B0 报告。

## L3 实采第一轮：match=false 的根因与修正
- 重启后收到真实 receipt：`agent_input_hash` 正常，`injection_hash_match=false`。
- 根因：`findInjectionInMessages()` 从 `【本轮唤起】` 一直切到消息末尾，把**后续用户问题**也算进注入 hash；不是 L2 内容不一致。
- 修正：只取 `【本轮唤起】` 后连续的 `- ` 行，遇到非 `- ` 行停止；新增 `injection_present`。
- 新增“注入段后追加用户问题仍匹配”红测；全量 **647/647**。
- 冻结 `93cbaae` / `breathe-final4`；需再次重启后实采确认。

## L3 实采第二轮：match=false 的第二个根因
- 新 receipt 仍为 false，但 `injection_present=true`。
- 根因：会话历史里有**多段** `【本轮唤起】`；`routeBlock()` 取第一段（历史旧注入），应取**最后一段**（本轮 L2 注入）。
- 修正：取最后一段；新增“多段历史只取最后一段”红测。
- 全量 **648/648**；冻结 `0adfe1c` / `breathe-final5`；待重启后实采确认。

## L3 实采通过（2026-11-10）
- 重启 final6 后，真实 Agent 请求（含一个子 Agent）写出 receipt：
  - `at=2026-11-10T02:18:31.585Z`
  - `injection_hash=672d8ff1adf79ed3ce6ee49e1b41229a8b0f866af742f7b7cc7e151b270dc6f5`
  - `actual_injection_hash=672d8ff1adf79ed3ce6ee49e1b41229a8b0f866af742f7b7cc7e151b270dc6f5`
  - `injection_hash_match=true`
  - `expected_injection_chars=890` / `actual_injection_chars=890`
  - `agent_input_hash` 独立记录（见 `llm-receipts.jsonl`）
- 另一条子 Agent receipt 同样 `true`，说明不是主会话偶然。
- `input_tokens` 仍为 `null`：未接 `ctx.tokenMeter`；`input_chars` 已记录，不用估算值冒充真实 token。
- 结论：L3 实际输入 hash 采集与 L2/L3 块一致性通过；B0 的遗留项关闭。
