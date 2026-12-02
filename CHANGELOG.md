# Changelog

## 未发版 · 2026-12-02

- **面板：墓碑不再展示**（作者拍板「后台留记录，面板不展示」）。删除后只留元数据的条目不进列表、不进计数、不带连线；盘上文件、索引、审计**原样保留**。详见 `docs/TOMBSTONE-HIDDEN-20261202.md`。
- 修：`persona-seed.ts` 原是无类型裸 JS（18 条 typecheck 红），且首装种子直调 `MemoryWriter` 的 private 方法；补类型，并新增公开出口 `writer.seedHotAnchor()`。
- 修：`api.ts` 的 `opts.log` 只存在于调用处、契约里没有 ⇒ 首装种锚点失败被静默吞掉；补契约并把 `logger` 接进去。
- 测试：4 条链注册表用例改测「发行版默认链清空」口径（原用例仍断言预置 6 条链）。
