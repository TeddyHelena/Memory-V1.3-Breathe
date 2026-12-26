# dsh-memory-container

DeepSeek Harness 的本地记忆容器插件。产品名 **Memory-V1.3-Breathe（1226）**，包版本 `0.16.3+breathe.1226`。

一句话：把「记忆」落成**可读可审的 md 文件 + 派生索引**，写入走单写者事务，衰减走「链级判据 + 档位渲染」。
索引是派生物，**文件才是唯一真源** —— 这句话是后面所有修复的判据。

## 一 · 开发环境（踩过坑，照做）

```bash
npm install --legacy-peer-deps
```

**为什么必须 `--legacy-peer-deps`**：这几个包是宿主侧的 peer，不走 npm 的自动安装，
而 npm 7+ 默认会对缺失 peer 做严格校验 ⇒ 直接 `npm install` 会失败或装不全。

必须能解析到的 peer（版本见 `package.json`）：

- `@deepseek-ai/cordis`（插件宿主框架）
- `@deepseek-ai/dsh-tools`（工具定义 / 类型）
- `@deepseek-ai/schemastery`（配置 schema）

> 2026-11-21 的真实故障：本地 `node_modules` 是**软链**指向一个已删除的目录，
> 且上述 peer 一个都没装 ⇒ `api/p7/route/s1/token/voice` 六个用例文件直接
> `ERR_MODULE_NOT_FOUND`，而全量跑出来的数字看着又"差不多绿"。
> 判断办法：随便引一个 `lib/api.js` 并 `node -e "import('./lib/api.js')"`，报找不到就是环境坏了。

## 二 · 常用命令

| 命令 | 作用 |
|---|---|
| `npm run build` | 清 `lib/` 后重编 host + client 类型 + UI 资源 |
| `npm test` | `node --test test/*.test.mjs`（`package.json` 里已固定 `--test-concurrency=1`） |
| `npm run typecheck` | host 与 client 两套 tsc |
| `npm run verify` | build + typecheck + test + `scan:dead` + `check-doc-refs` |
| `npm run probe` | 运行 Breathe 探针（矩阵覆盖 / 观测基线） |
| `npm run e2e:decay` | 衰减端到端 |

⚠️ **性能用例受机器负载影响很大**：同一用例空闲机 ~476ms、带载（load 6–14）能到 800–1600ms，
门槛是 500ms。判"是不是真回归"看 `user+sys` 时间：`real` 远大于 CPU 时间 ⇒ 是争抢，不是平方级回归。

## 三 · 容器目录

```
<containerRoot>/
  hot/ longterm/ archive/ pending/   # 条目文件（frontmatter + 正文）
  index.json                        # 派生索引（整份快照）
  index.delta.jsonl                 # 增量日志：快照 + 日志 = 当前索引
  subjects/                         # 记忆链（项目 / 对话）
  pins.json                         # 钉住名单（永不遗忘）
  active-days.jsonl                 # 活跃日账本（只记"哪天有真人说话"）
  events/                           # render / mention / publication / candidates 等事件账
  .sweep-log.jsonl                  # 衰减扫描的可信事务日志
  chain-render-baseline.json        # P6 渲染基线（闸门文件）
```

**索引与日志是两份文件**：`index.json` 落快照、`index.delta.jsonl` 追加增量，
`load()` 时重放。任何一方被回滚到旧配对都会让重放判"基线哈希不符"⇒ 隔离整份日志。
（2026-11-22 D21 就是这条链坏掉的表现，见 §五。）

## 四 · 四个功能开关（默认全 `false`）

| 开关 | 语义 | 打开前必须满足 |
|---|---|---|
| `chainRender` | P6：按档位渲染（full / snapshot / outline / forget） | `chain-render-baseline.json` 已冻结、`days ≥ 7`（**活跃日**）、`chars.p50 > 0`；否则启动时自动退回旧渲染并 error |
| `chainJudge` | P7 判据：链级判据接管遗忘 | P6 稳定 |
| `publicNotice` | P7 公示：先公示、到期才忘（沉默=同意） | **P6 稳定 + tick 能消费到期**（`86188eb` 起 tick 只消费到期、不推进当天闸门） |
| `autoPromote` | P8：候选按规则自动转正（每活跃日 ≤3、真会话 id、链归属） | 三天演练（pending 恒空、启动不抛）+ 30 活跃日新增孤儿=0 |

⛔ 四个开关**互不连锁自动打开**：每个都要单独拍板、单独验证。开关关闭时代码路径不执行。

## 五 · 三条结构性纪律（都是踩过的坑）

1. **写事务：先拿跨进程锁，再 `load()` 重读，再干活。**
   `persistBefore`（增量日志 / 脏集合）的现场必须在 `load()` **之后**取 ——
   取早了，失败方回滚会把别人已提交的增量写回旧状态（D21）。
2. **`load()` 的自愈落盘必须持锁。**
   索引是派生物，自愈可以放弃落盘（下次重算），但不能在锁外写 `index.json` ——
   4 个进程同时 `writeSnapshot` 会互相覆盖并把增量日志的 `base` 弄坏（D21 第二条）。
3. **状态文件推进口径唯一。**
   `runSweepLocked` 的 `force` 路径**不推进** `lastAutoAt` / `lastDayKey` ——
   这条是"手动强制跑不占当天自动扫描额度"的依托，也是 P7 tick 能安全消费到期的前提。
   护栏：`test/p7-tick.test.mjs`（含阴性对照）。

## 六 · 已知边界（诚实清单）

- **P7 公示模式**：tick 只消费到期，但"新批公示"仍发生在启动路径 —— 长开时批次是靠到期 tick 推进的，不是靠重启。
- **半批中断**（`incompleteTxns`）：只告警 + `orphan-report`，不自动补 commit，需要人工判断。
- **坏 `index.json`**：启动 fail-fast，宿主表现为"插件不见了"，没有面板降级提示。
- **P8 相似度闸**：仍是死代码，多实例配额可超 —— P8 真要长期开，这条得先接线。
- **观测缺口**：`pin` 丢更新没有磁盘分母；鉴权/访问日志宿主不落盘。

## 七 · 相关文档

- 激活契约：`docs/BREATHE-P6-P8-ACTIVATION.md`（本仓）
- 收口记录与取证：vault `00_记忆系统/docs/Breathe-收口-20261122-D21与P6.md`
- 技术债清单：vault `00_记忆系统/docs/Memory-V1.3-Breathe-技术债清单_20261121.md`
