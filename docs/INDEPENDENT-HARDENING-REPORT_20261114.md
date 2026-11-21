> **归档状态**：这是中间审计记录，不是最终发布结论；最终状态见 `RELEASE-ACCEPTANCE.md` / `DEPLOYMENT-RECORD.md`。

# Breathe 0.16.3 独立加固报告

- 基线包：`Breathe-0.16.2-audit-binding-20261114.zip`
- 修复候选：`dsh-memory-container` 0.16.3
- 产品版本：`MemoryV1.3-Breathe`
- baseline：`MemoryV1.3`（未改变）
- 日期：2026-11-14
- 修复范围：回滚事实必须绑定可信事务提交，防止伪造 `rolledBack` 标记静默剥夺回滚资格

## 结论

**0.16.2 最后一条已报告攻击路径已在本地专项测试中修复；0.16.3 仍是待交叉审查的修复候选，不是最终发布版。**

Helena 在 0.16.2 复核中发现：伪造一条 `rolledBack: true` 的合法形状审计行，绑定检查会跳过时间戳校验，导致真实批次被误判为已回滚。0.16.3 将回滚事实从审计投影迁入 `.sweep-log.jsonl` 的完整事务提交。

## 修复设计

### 1. 回滚事务成为唯一事实来源

每个实际回滚条目独立追加一组 `begin → commit`：

- `begin` 建立回滚事务身份。
- `commit.rollbackOf` 指向原扫描批次。
- `commit.rolledBackIds` 只列出本次已完成回滚的条目 ID。
- `replay()` 要求每个 ID 都能匹配原批次中可信的 `moved` 事件（`longterm → archive`），并拒绝重复回滚。
- 只有完整、连续、可重放的回滚事务才更新回滚事实。

逐条提交是有意设计：中途失败时，已完成条目仍有可信回滚提交；未完成条目在重试时通过 `readLayer` 识别已回到目标层，再补交独立事务，不重复搬运。

### 2. `rolledBack` 审计行降级为可重建投影

- `AuditRecord.rollbackTxn` 指向产生回滚事实的事务。
- `readAudit()` 只有在 `rollbackTxn` 与可信回滚 commit 一致、且 `at` 与 commit 时间一致时，才接受回滚标记。
- 缺失、伪造或时间不匹配的标记不会覆盖原始 `moved` 事实。
- 即使审计投影写入失败，`readAudit()` 也能从可信回滚事务重建回滚标记。
- `auditHealth().unboundRows` 将无效回滚标记暴露为未绑定行，不再静默接受。

### 3. 新增反向攻击回归

测试构造：

1. 一条完整可信扫描事务及其真实 `moved` 记录；
2. 一条字段形状合法、但 `rollbackTxn` 伪造的 `rolledBack: true` 审计行；
3. 验证伪造标记不进入 `readAudit()` 的回滚事实；
4. 验证 `auditHealth().unboundRows === 1`；
5. 验证 `listRollbackBatches()` 仍显示 1 条可回滚记录；
6. 执行真实回滚，验证可信回滚 commit 生效，批次剩余数归零，回滚投影可由事务日志恢复。

## 验证结果

| 验证项 | 结果 |
|---|---:|
| `decay-wiring` | **62 / 62 通过** |
| `decay-log` + `decay-monitor` + `decay` + `sweep-lock` + `decay-wiring` | **107 / 107 通过** |
| 修改文件定向严格 TypeScript 检查 | **通过** |
| 全量 `npm test` | **586 / 603 通过；17 项受当前环境阻塞** |
| 完整构建 / 全量 typecheck / `npm run verify` | **未完成**（当前环境没有项目本地 `node_modules`，缺少 `typescript` 与 DSH 宿主依赖） |
| 真实 DSH 宿主 B12 验收 | **未完成，仍为发布阻断项** |

全量测试的 17 项未通过原因：测试环境缺少 `typescript` / `@deepseek-ai/schemastery` 等依赖，以及包外 `tools/cross-standard/audit.mjs` 共享工具。没有把这些项目计为通过，也没有删除或跳过相关测试。另有性能测试在并行运行时存在时间波动；独立运行通过，仍应在完整 CI 环境观察。

## 发布门禁（仍未关闭）

1. Helena 对 0.16.3 的回滚事务实现进行交叉审查，重点攻击伪造 commit、重复 ID、跨批次引用、缺失/损坏 commit 和中途崩溃重试。
2. 在完整依赖环境运行 `npm run verify`。
3. 在真实 DSH 宿主执行 B12：确认 `config_effective.decayDailyCheck === true`，验证启动扫描及 never-delivered dry-run 不变量。
4. 升级前停止写入实例，并检查旧格式 `.memory-write.lock.takeover`；升级后检查 `unboundRows` 与 `logProblems`，不得直接清理历史审计行。

**当前结论：0.16.3 修复候选通过本地衰减/锁专项验证；仍需 Helena 交叉审查、完整 CI 与 B12 宿主验收，不得盖最终发布章。**
