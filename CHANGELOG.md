# Changelog

## Memory-V1.3-Breathe（1226） · 2026-12-26

- **自动转正不再「说明撒谎」+ R6 可观测补齐**：`memory_propose` 的说明原先无论 `autoPromote` 开关都写「必须由人确认」；现按真实开关切换：开时说明只有非 opinion、具备 about（≥1 非空）或 project+scope_id 的候选可能自动转 longterm（日≤3/标题不撞/来源真实），其余留 pending；about 字段也明确这点。`/selftest.auto_promote` 新增只读摘要：当日转正/拦截数、拦截原因分布、配额 cap/used/remaining、最近批次及逐条 before/after、审计有效行/坏行/最后写入/读错误（损坏不伪装成0）。不改自动转正资格/门槛。`npm run verify`712/712。真实14条 blocked 属设计内 `missing-chain-fields`（R1/R2），不是 bug；本轮只修信息与观测，不擅自从会话主事推断链归属。
- **归档可见性补回原立项（降权乘系数）**：归档不再默认搜不到。`search.ts` 长期层/归档层分开打分（长期层 BM25 分数与相对顺序不受归档语料污染），归档命中乘 `archivePenalty`（默认0.25）后再合并 topK，理由里带降权说明；`Config`/`RouteConfig`/`memory_search`/动态 recall 四处同源，`selftest` 暴露两开关。`searchArchive:false` 回旧隐藏行为；系数1.0 回不降权。真实容器副本12探针：0.25 时强匹配归档找回0/12→12/12，长期层内部相对序0改变；绝对槽位会被强匹配归档挤出（15条次/12探针，纯降权固有取舍）。详见 `docs/BREATHE-ARCHIVE-VISIBILITY_20261226.md`。⚠️ 生产配置仍显式 `searchArchive:false`，未部署，现网行为未变。
- **V1.4-P0 路由观测按会话移植**：把无版本 Codex P0 旁支的 `route/observation.ts`、`route/terms.ts`、质量报告脚本及测试纳入主仓；观测改吃真实 `AssembleContext.session`，显式取 per-session `RouteState`，不恢复 GPT 已移除的进程级路由全局。新增真实形状、多会话归属、写失败不干扰注入测试。验证705/705，详见 vault 长任务单。
- 同期保留 GPT 多会话隔离/receipt 修复为基线提交 `f46ee56`。

## 未发版 · 2026-12-02

- **「认识一下」的配置必须真的进 hot 层**（1124 大问题：向导答完 10 题、hot 层却是空的）。
  根因三层：线上向导只调 `PUT /identity`（种锚点只挂在从未被调用的 `POST /onboarding` 上）；
  向导 10 题只送 4 个字段；种子判空口径是"容器为空"，老用户补不回来。
  修法：`PUT /identity` 收尾（记版本 + hot 空则种 9 条）、向导全量映射答案、判空改看 hot_order、
  再加一条「身份配过但 hot 为空 ⇒ 仍然要认识一遍」（`reason: seed-missing`，1124 老用户重走的入口）。
  ⛔ 不做启动补种：先补种 ⇒ hot 不空 ⇒ 向导永不弹 ⇒ 缺的答案补不回来。详见 `docs/ONBOARD-SEED-20261202.md`。
- **墓碑全链路不展示**（作者拍板「后台留记录，面板不展示」）：面板 DATA、`GET /list`、`GET /graph` 默认都不含墓碑；
  显式 `?includeTombstones=1` 才返回全量（审计/排障用）。盘上文件、索引、审计**原样保留**。详见 `docs/TOMBSTONE-HIDDEN-20261202.md`。
- **档位不再把墓碑标成「完整」**：链级判据新增 `wiped` 输入 —— 墓碑档位如实是「遗忘」，已取代/过期但内容仍在的仍是「完整」；
  `inactive` 护栏（不进搬运）不变。
- 修：`persona-seed.ts` 原是无类型裸 JS（18 条 typecheck 红），且首装种子直调 `MemoryWriter` 的 private 方法；补类型，并新增公开出口 `writer.seedHotAnchor()`。
- 修：`api.ts` 的 `opts.log` 只存在于调用处、契约里没有 ⇒ 首装种锚点失败被静默吞掉；补契约并把 `logger` 接进去。
- 测试：4 条链注册表用例改测「发行版默认链清空」口径（原用例仍断言预置 6 条链）。
