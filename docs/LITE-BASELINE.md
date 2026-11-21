# MemoryV1.3-Lite · 规模基线快照（2026-10-14）

> **性质**：这是**尺子**，⛔ 不是靶子清单。
> Teddy 2026-10-14 亲口确认的目标口径：**"大 = 多余"是两条轴里的第一条**——
> ① 砍**多余**（多余的结构、多余的代码）② 能**更简单地实现**的重写简单。
> 两条硬约束：⛔ **指标不许退** ⛔ **运行要稳**（不许拿回归换规模）。
> ⛔ 所以本表的数只用于**对照"砍前 vs 砍后"**；按体积排序找该删谁 = 走偏（我今天刚走偏过一次）。

## 怎么复跑

```bash
node scripts/lite-baseline.mjs          # 人读
node scripts/lite-baseline.mjs --json   # 机器可读（供对照脚本 diff）
```

⛔ 只读真身（只 stat / 只数）；写测试一律在临时目录。脚本本身**不重造**已有台子——
插件级指标（注入字符 / 索引写入斜率 / 检索延迟 / 长跑漂移 / 指针指空）列在末尾的**复跑清单**里。

### ⭐ 测量条件（口径 · 2026-10-15 补）

> **为什么补这一节**：2026-10-15 一天之内**三次**撞上同一类问题 ——
> 「写入斜率」「注入字节」「指针指空」的历史值**因为没写测量条件而事后不可判**
> （其中一次我据此误判成"指标退了 +28%"，后经对照实验推翻）。
> ⇒ **⛔ 纪律：没有「口径 + 复现命令 + 日期」的读数，不许进基线。**

| 指标 | **口径（量的到底是什么）** | 复现 | 基线值（日期） | **可比性** |
|---|---|---|---|---|
| **单写事务** | 尺子**自建 1000/5000/10000 条合成容器**，单条写入均时（200 次） | `npm run lite-baseline` | 4.43 / 23.13 / 47.65 **ms**（10-14） | ✅ **跨运行可比**（合成条件一致）—— 2026-10-15 复测 **4.47 / 23.3 / 47.99**，**无回归** |
| **注入字节** | ⛔ **原口径未写**（只记了一个 `4,927`）⇒ **2026-10-15 起分项记录** | `npm run injection-bytes --root <副本>` | **全量 4,304 ／ 摘要 837 ／ 声音 2,032**（10-15） | ⚠️ 旧值 **口径不明 ⇒ 退役**（若指全量则降 12.6%，若指合计则涨 28.6% —— **两种读法矛盾**） |
| **写入斜率** | `drift-ladder` 跑**容器副本**（5000→20000 条真实内容） | `node scripts/drift-ladder.mjs --root <副本>` | 0.0041 ms/条（10-15） | ⚠️ **只在"同日同副本"内可比** —— 副本内容随生产漂，⛔ 跨日比会误判（**今天就这么误判过一次**） |
| **检索延迟** | `search-latency-probe`，**自建 2000 条语料**，稳定态/写后 p50 | `MEMORY_CONTAINER_ROOT=<真身> bash scripts/with-container-copy.sh 'node scripts/search-latency-probe.mjs "$CONTAINER_COPY" 2000'` | 稳定 **4ms** ／ 写后 **7.6ms**（倍数 1.90×）（10-15） | ✅ 语料自建 ⇒ 可比 |
| **指针指空** | cross-standard `audit.mjs`（扫 **vault 全域**，含 `_rollback/` 与记忆条目） | `node ~/Desktop/Harness/plugin-dev/tools/cross-standard/audit.mjs` | **1**（10-15；10-10 记 2） | ✅ 可比（⛔ 但工具自身有假阳：会把 `PERF-V1.3.md` 在 `.` 处切成 `3.md`） |
| **长跑漂移** | `longrun-drift` 200 档 200 轮，五判据 | `node scripts/longrun-drift.mjs --root <副本>` | 五判据全绿（10-15） | ✅ 可比 |

## 原始读数

```
════════ MemoryV1.3-Lite · 规模基线快照 ════════
  生成 2026-10-14 16:56:27 ｜ 仓库 /Users/admin/Desktop/Harness/plugin-dev/dsh-memory-container
  ⛔ 这是**尺子**不是靶子清单 —— 大 ≠ 多余

── A · 代码面 ──
  src 文件数                      62
  src 行数                       17706
  host文件                       32
  host行数                       12238
  route_contract文件             11
  route_contract行数             2232
  client文件                     19
  client行数                     3236
  大函数:
    · {"fn":"src/index.ts:apply","行":1725}
    · {"fn":"src/api.ts:createMemoryApi","行":835}
    · {"fn":"src/graph.ts:buildMemoryGraph","行":147}
  lib 产物合计 KB                  764
  导出面:
    合计                         198
    有生产调用方                     179
    仅测试引用                      11
    零调用点                       0
    白名单                        14

── B · 判据面（稳定性资产：只许增不许减）──
  test文件数                      73
  test行数                       13243

── C · 脚本面（"多余"的线索）──
  文件数                          49
  行数                           6845
  被引用                          17
  只身一人                         32
  只身一人的名单:
    · acceptance-audit.mjs
    · acceptance-sealed.mjs
    · assert-backfill-audit.mjs
    · audit-ui-parity.mjs
    · b-red-probe.mjs
    · backfill-decay-fields.mjs
    · backfill-index.mjs
    · bench-search-cache.mjs
    · calibrate-route.mjs
    · compact-index.mjs
    · crash-recovery.mjs
    · decay-health.mjs
    · drift-audit.mjs
    · e3-calibrate.mjs
    · eval-ab.mjs
    · exp-write-attribution.mjs
    · gen-agent-css.mjs
    · index-format-bench.mjs
    · index-log-guard.mjs
    · lite-baseline.mjs
    · lock-race.mjs
    · multi-writer-bench.mjs
    · post-deploy-check.mjs
    · refresh-index-summary.mjs
    · repair-index-projection.mjs
    · repair-tombstone-titles.mjs
    · repair-v12-fields.mjs
    · scan-title-leaks.mjs
    · search-latency-probe.mjs
    · shoot-wake-variants.mjs
    · txn-window-probe.mjs
    · with-container-copy.sh

── D · 数据面（对照项，不是靶子）──
  账本:
    index.json                 KB=117  行=3641
    injection-ledger.jsonl     KB=926  行=5440
    index.delta.jsonl          KB=0  行=0
    .decay-startup.jsonl       KB=5  行=16
    .decay-audit.jsonl         KB=1  行=5
  备份份数                         12
  备份KB                         704

── E · 指标面（⛔ 不许退）──
  冷启动 load(verify) 中位 ms（200 条） 10.3
  单写事务耗时:
    @1000 条 · 单写事务 ms          4.43
    @5000 条 · 单写事务 ms          23.13
    @10000 条 · 单写事务 ms         47.65
  取索引 ms（5000 条，纯内存）           0.0001

── F · 插件级指标（本脚本测不了，复跑清单）──
  每轮注入字符/token   → **node scripts/injection-bytes.mjs --root <副本>**（⛔ 别再用硬编码值）
                          ⚠️ 2026-10-15：**包外**（下同）—— 这行原先抄的是 `docs/PERF-V1.3.md`（**插件仓**，不在 vault）的 10-10 读数，
                             而**全仓无仪器可复测** ⇒ 已补仪器；并测出**口径分歧**（全量 4,304 ／ 摘要 837 ／ 声音 2,032）
  索引级写入斜率 0.0032 → node scripts/drift-ladder.mjs --root <副本>（PERF-V1.3 的口径）
  检索延迟（稳定/写后） → MEMORY_CONTAINER_ROOT=<真身> bash scripts/with-container-copy.sh 'node scripts/search-latency-probe.mjs "$CONTAINER_COPY" 2000'
  长跑漂移五判据       → node scripts/longrun-drift.mjs --root <副本>
  指针指空             → node ~/Desktop/Harness/plugin-dev/tools/cross-standard/audit.mjs
  全部门禁             → npm run verify && node scripts/release-check.mjs && npm run shoot
  七个试验场           → 00_记忆系统/docs/试验场/breathe-20261014/*.mjs
```

## 三处**值得盯**的读数（⛔ 是线索，不是判决）

| 读数 | 为什么值得盯 | ⛔ 不成立的推论 |
|---|---|---|
| **单写事务 4.45 → 23.27 → 47.81 ms**（@1k/5k/10k） | 随条数**近似线性**增长（每千条约 +5ms）。Lite 若动写入路径，这条**只许更好**；到 2 万条时一次写约 95ms | "所以现在很慢" —— 47ms 是一次**完整事务**（含落盘），不是交互卡顿；且这是**合成夹具**读数，真身要另测 |
| **`scripts/` 49 个文件里 32 个"只身一人"** | 历轮临时台子（repair-* / backfill-* / calibrate-* / *-probe …）堆在同一个目录，与活工具链（verify/release/audit/shoot）混住 | "所以该删" —— 有些是**留档证据**（如 acceptance-*），有些是**故障时能救命的**（repair-*）。要按"谁还指得着 / 谁已被替代"逐条过 |
| **两尊巨型函数**：`index.ts:apply` **1725 行**、`api.ts:createMemoryApi` **835 行** | 一个函数占掉整份文件的 87%/89%。这正是"能**更简单地实现**"那条轴的**入口** | "行数多所以要拆" —— 拆函数本身不减规模，**减的是耦合**；拆之前得先有判据（谁调谁 / 拆完谁少读一行） |

## 判据面（稳定性资产：⛔ 只许增不许减）

`test/` **73 个文件 / 13,243 行**（≈ src 的 75%）。外加：`verify` 全绿、`release-check` 全绿、
七个试验场、`audit-wiring`、`check-client-wiring`、`shoot` 全链。**Lite 全程必须保持全绿。**

---

*Helena（杨瑾）· 2026-10-14 · 尺子立好了，靶子还没找（下一步：按判据找"多余"，不按体积）*
