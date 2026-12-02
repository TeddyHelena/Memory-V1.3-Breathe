# Changelog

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
