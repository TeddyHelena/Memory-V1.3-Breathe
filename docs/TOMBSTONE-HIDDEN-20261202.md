# 墓碑不进面板（2026-12-02）

> 一句话：**删除的条目后台留档，面板不再展示。**
> 数据一个字没动 —— 只改了「给谁看」。

## 一 · 触发

Ryan 截图里，三条已删除的条目（l17 / l18 / l19）仍以卡片形式出现在列表：
标题「2026-11-23 l17」、绿标「完整」、灰标「已过期」、摘要「（已删除：仅保留元数据）」、还挂着标签与「1 条连线」。
作者当场裁定：**后台留个记录，面板上不要展示。**

## 二 · 我们容器里的同一现象（2026-12-02 实测）

204 条里 **17 条是墓碑**：14 条 longterm、3 条 pending。

- 特征：`status=expired`、摘要「（已删除：仅保留元数据）」、标题 `[已遗忘] <日期> <id>`、
  不在 `hot_order`、连线 0 条、被 `isInjectable` 挡住（不会注入）。
- 来源全部是 `memory_forget` 的 tombstone 模式。原因六类：
  discarded 8（候选过期/测试残留）、AUTO-SMOKE 部署验证 3、opinion 型改口径 3、
  重复合并 1、顺位改判 1、候选转正 1。
- 判定：**数据侧是干净的**（该抹的抹了、该留的留了）；问题全在展示侧。

## 三 · 根因（两处）

1. **面板 DATA 全量注入索引条目** ⇒ 墓碑照常出卡、计入「全部（204）」与「我的记忆」总数。
2. **档位判据**：`src/chain.ts` 对所有非 active 条目判 `tier='full' + guarded='inactive'`（本意是防止进入遗忘搬运）。
   副作用是：`chainJudge` 打开时 `/tiers` 会把墓碑标成「完整」——Ryan 截图那张**绿标「完整」+ 灰标「已过期」**就是它。
   （我们这台 `chainJudge=false` ⇒ `/tiers` 空表 ⇒ UI 走 `isTombstone` 兜底显示「遗忘」，所以一直没露馅。）

## 四 · 改动

- 新增 `src/tombstone.ts`：墓碑判据的**唯一实现**（标题前缀 / 摘要哨兵二选一）。
  ⚠️ 判据不看 `status` —— `l2-contract` 规定「判到期」只准走 `temporalState`，墓碑认的是抹除痕迹，不是日期状态。
- `src/ui-html.ts`：在 **DATA 装配处**剔除墓碑条目与其连线；`total` 改为活条目数。
  为什么在这里过滤：列表、搜索、计数、链镜头全吃这份 DATA —— 只在列表里藏会变成「屏上少 17 条、总数还是 204」。
- `src/client/entry-text.ts`：改为 import 共享判据（React 半身同口径；线上当前走 iframe HTML）。
- 顺带修的阻塞项（都是 `npm run verify` 红的原因）：
  - `persona-seed.ts` 原是无类型的裸 JS ⇒ 18 条 typecheck 红；补类型，种子改调新增的公开出口 `writer.seedHotAnchor()`（原来直接调 private 方法，TS 约束必然红）。
  - `api.ts` 的 `opts.log` 只存在于调用处、契约里没有 ⇒ 首装种锚点失败被静默吞；补契约并把 `logger` 接进去。
  - 4 条链测试仍在断言「发行版预置 6 条链」，与 1124「发行版默认链清空」冲突 ⇒ 改测新口径。

## 五 · 验证

- `npm run verify` = **0**（build + typecheck + 686 测试 + 死导出扫描 + 文档引用检查）。
- 真实容器：`buildExactUiHtml` 输出的 `total` 从 204 → **187**，DATA 内零墓碑 id；
  盘上 17 个墓碑文件与索引元数据**原样保留**（改了「给谁看」，没改「存了什么」）。
- 新增 `test/tombstone-hidden.test.mjs`：既断言「面板里没有」，也断言「文件与索引里还在」。

## 六 · 未做 / 待拍

- `chain.ts:148` 非 active 判 `full` **未改**：面板已不展示墓碑，眼下不显形；将来开 `chainJudge` 并接别的视图时要重议。
- `/list`、`/entries`、CLI 仍能看到墓碑（有意：后台留档）。

## 七 · 回滚

`git revert` 本次提交；或只删 `ui-html.ts` 里的 `tombstones` 过滤器即恢复展示。
数据侧从未改动，回滚不涉及任何迁移。
