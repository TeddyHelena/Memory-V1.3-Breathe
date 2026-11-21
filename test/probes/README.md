# test/probes —— 复现探针（取证用，非 CI 测试）

这些脚本**不是** `node --test` 套件的一部分（不计入 67 项），它们是**缺陷复现探针**：
每个脚本对应一条真实 bug，跑一遍就能看到「修之前怎样 / 修之后怎样」。

来源：2026-09-15 收尾轮的对抗性代码审查。这些脚本按「一个 bug 一个探针」写，
**修之前跑一遍能看到复现，修之后跑一遍能看到消失**——比口头描述可靠。

| 探针 | 复现的问题 | 当前状态 |
|---|---|---|
| `p1-hotempty.mjs` | `forget` 唯一常驻条目 → `hot_order` 归零 → 之后每次 load 都抛错，**容器被自己写死** | ✅ 已修（空 hot_order 合法） |
| `p1b-update-empty.mjs` | `update` 后新版本不满足常驻条件 → 同上 | ✅ 已修 |
| `p2-confirm-rollback.mjs` | confirm 回滚后索引/文件/层目录状态 | ✅ 已核 |
| `p3-update-rollback.mjs` | `update` 索引落盘失败 → 旧版文件留在 `superseded` → **索引说 active、文件说 superseded，记忆静默消失** | ✅ 已修（文件一并回滚） |
| `p4-put-stale-index.mjs` | 设置页 PUT 直调无锁无重读的路径 → 静默抹掉外部改动 → 重启 fail-fast | ✅ 入口已改走 `writer.edit`（探针直调 container 的那条路径**故意保留**，注释里已标红警告） |
| `p5-quote.mjs` | `findQuote` 最坏路径计时（30 条 × 2000 字） | ✅ 已修（28.3s → 57ms） |

**跑法**（会写容器，因此只对临时容器跑，绝不碰生产）：
```bash
node test/probes/p1-hotempty.mjs
```
这些脚本自己 `mkdtemp` 造容器，跑完自清，不接触生产容器。

**p4 的注意点**：它调的是 `container.updateEntryAndSaveIndex()`——那条路径**保留着**（writer 事务内部要用），
所以探针仍会复现。**真正修的是入口**（`PUT /entry/:id` 改走 `writer.edit`），
回归测试在 `test/write.test.mjs` 的「edit 必须持锁并重读索引」一项。
