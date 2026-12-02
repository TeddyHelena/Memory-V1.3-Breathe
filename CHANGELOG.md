# Changelog

## 未发版 · 2026-12-02

- **墓碑全链路不展示**（作者拍板「后台留记录，面板不展示」）：面板 DATA、`GET /list`、`GET /graph` 默认都不含墓碑；
  显式 `?includeTombstones=1` 才返回全量（审计/排障用）。盘上文件、索引、审计**原样保留**。详见 `docs/TOMBSTONE-HIDDEN-20261202.md`。
- **档位不再把墓碑标成「完整」**：链级判据新增 `wiped` 输入 —— 墓碑档位如实是「遗忘」，已取代/过期但内容仍在的仍是「完整」；
  `inactive` 护栏（不进搬运）不变。
- 修：`persona-seed.ts` 原是无类型裸 JS（18 条 typecheck 红），且首装种子直调 `MemoryWriter` 的 private 方法；补类型，并新增公开出口 `writer.seedHotAnchor()`。
- 修：`api.ts` 的 `opts.log` 只存在于调用处、契约里没有 ⇒ 首装种锚点失败被静默吞掉；补契约并把 `logger` 接进去。
- 测试：4 条链注册表用例改测「发行版默认链清空」口径（原用例仍断言预置 6 条链）。
