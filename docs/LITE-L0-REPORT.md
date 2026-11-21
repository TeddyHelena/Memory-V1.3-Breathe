# MemoryV1.3-Lite-L0 · 普查报告（0.1–0.15，逐项累积）

> **性质**：L0-b 的**逐项普查产出**（⛔ 全部只读，零代码改动）。
> **判据**：每项交「产出物 + 能红的断言」；⛔ **每格必须标来源**（`代码实测` / `文档声明` / `未核`）。
> **⛔ 注意**：本报告是**唯一普查载体**，⛔ 逐项另开文件。

---

## 0.1 · 字段盘点扩谱（✅ 已完成）

| 字段 | **谁写** | **谁读** | **来源** | 判定 |
|---|---|---|---|---|
| **`expires`** | `/entry-expire` → `w.edit({expires})`（**唯一写入口**）+ `container.ts:1699`（`patch.expires`） | `api.ts:330` · `container.ts:805` · `temporalState(valid_to ?? expires)` | **代码实测** | ⛔ **红 1**：与 `valid_to` 同义 |
| **`valid_to`** | **无写入口**（只从 frontmatter 透传：`container.ts:1362/1614`） | 同上 | **代码实测** | ⛔ **红 1**：**"正"的那个（`expires`）反而有写入口，"别名"（`valid_to`）只能手改** |
| **`cold_start_until`** | `container.ts:1380`（frontmatter 读回）· `2030`（push） | `contract/fields.ts:138`（**只认溯源标记**）· `route/score.ts:118`（同） | **代码实测** | ✅ **不是红项**：`contract/fields.ts:138` 明写「**溯源标记，⛔ 不是豁免开关**；豁免那一义 2026-10-09 **已取消**（只写不读、从未生效）」 |
| **`access_count`** | `container.ts:1378`（frontmatter）· `1656`（Number 归一化）· `decay.ts:76`（`accessCount` 进 `effectiveAge`） | `decay.ts` / `explainDecay` | **代码实测** | ⛔ **红 2**：**两代语义并存**（实测 65 条 ≥500、p50 695、max 2915；新条目 0） |
| **`checksum`** | `container.ts:1342/1704` + `writer.writeEntryFile`（`contentChanged` **必填**） | `checksum.ts:64` + `/selftest` 报 `verified/mismatch/unverifiable` | **代码实测** | ✅ **不是红项**：重算路径 10-09 已收口（漏写编译不过） |

**0.1 结论**：⛔ **红 2**（`expires`/`valid_to` 同义 · `access_count` 两代语义）｜ ✅ **2 已收口**（`cold_start_until` · `checksum`）

⚠️ **过程中的自我纠正**：我先前把 `cold_start_until` 和 `checksum` 当红项，是**拿 10-09 的旧诊断当现状**——
它们已经修了。**这正是 L0"看清楚"的价值：把"未结"与"已结"分开。**

---

## 0.2 · 写路径普查（✅ 已完成）

**问**：每条改写**条目文件**的路径 × 各自重算哪些不变量。
**断言**：存在"改正文却不算校验和"的路径 ⇒ **红**。

| 写路径 | 重算 `checksum`？ | **来源** | 判定 |
|---|---|---|---|
| `writer.writeEntryFile`（**5 调用点唯一漏斗**） | ✅ `contentChanged` **必填**（漏写编译不过） | **代码实测** | ✅ |
| `container.updateEntry`（`container.ts:1708`） | ✅ `patch.content` 变才重算（注释明写"只在正文变才重算"） | **代码实测** | ✅ |
| `container.addEntryFile`（`container.ts:2065`） | ✅（`fm` 已带正确 checksum）+ **序列化往返自检**（id/layer） | **代码实测** | ✅ |
| 回滚还原（`container.ts:1761-1762`） | ✅ 原样写回原字节 | **代码实测** | ✅ |
| 索引 / 三个账本 / identity | n/a（非条目文件） | **代码实测** | ✅ |

⛔ **无 rogue 写**：`fs.writeFileSync` 全部在 `atomicWrite` 内部或 tmp-then-rename。

**0.2 结论**：⛔ **红 0** —— 校验和重算路径**已收口**（10-09 修的 `contentChanged` 必填 + 3 处重算）。
⇒ **0.9 冻结清单的输入齐了**：写者 = 上面 5 条（`writeEntryFile` 漏斗 + 3 个 container 路径 + 回滚还原）。

---

## 0.3 · 时钟语义总表 + `t` 下界（✅ 已完成）

| 钟 | 权威 | **来源** | 判定 |
|---|---|---|---|
| **轮次钟**（turn） | 宿主 `turn` 号 → `InjectionLedger.recordDelivery({turn})` | **代码实测** | ✅ |
| **墙钟**（wall） | `Date.now()` / `new Date()` | **代码实测** | ✅ |
| **有效期钟**（validity） | `temporalState(valid_to ?? expires)` | **代码实测** | ✅（但 `expires`/`valid_to` 双义 ⇒ 见 0.1 红 1） |
| **`cold_start` 钟** | 已收口（只溯源，10-09 修） | **代码实测** | ✅ |

**`t` 有下界** ✅：`route/fresh.ts:141`：`const days = Math.max(0, (nowMs - t) / 86_400_000)`。

⚠️ **但记一条轻形态**（10-09 那条红项的严重形态已修、轻形态仍在）：

| 形态 | 10-09 说法 | **今天** |
|---|---|---|
| **严重** | `t` 无下界 ⇒ 回拨 ⇒ **fresh 远超 1、排序顶穿** | ✅ **已修**（夹 `days >= 0` ⇒ fresh ≤ 1） |
| **轻** | — | ⚠️ **仍在**：回拨 ⇒ `days` 被夹到 0 ⇒ **条目变新鲜**，**且无告警** |

**0.3 结论**：⛔ **红 0**（四钟各有权威、`t` 不可负）｜ ⚠️ **轻形态记入无主清单**（"时钟回拨会变新鲜且无告警" —— 无告警 = 观测缺口，属 10-09 ④ 失败域无观测）

---

## 0.4 · `hot_order` 入口/出口审计（✅ 已完成）

**断言**：名单成员不在 hot 层 / 写入方 > 1 ⇒ **红**。

| 层 | 结论 | **来源** |
|---|---|---|
| **代码写入方** | **只有 1 处**：`container.ts` 三个方法（`migrateHotSlot` / `appendHotOrder` / `removeFromHotOrder`） | **代码实测** |
| **逻辑入口** | **2 条**（opinion 直写 + 候选转正）—— **共用同一代码路径** | **代码实测**（`appendHotOrder` 注释："opinion 直写路径与候选转正路径共用"） |
| **人工绕过** | 人可直接改 `index.json` 的 `hot_order` | **代码实测**（`container.ts:1901` 从增量日志回放） |
| **出口** | `removeFromHotOrder`（**注释明写"forget 与 discard 必须调用，不能只靠 temporal 过滤"**） | **代码实测** |

**⛔ 真红项（1 条）**：`hotOrderConsistency()`（`container.ts:1490`）**允许 archive 层留在名单**——
只拦「`pending` / 条目不存在 / `superseded`」。

**活证据**：`hot_order` 里有 **`p20`(longterm) 与 `l73`（今天刚被衰减搬进 archive）**
⇒ **衰减的退场被名单静默推翻**：`l73` 被衰减认为"该退场"，而名单说"每轮必投"。

⚠️ **我先前说"两个写入方"不够准** —— 不是两条代码路径，是**两条逻辑入口（共用代码）+ 一条人工绕过**。
**真红在出口规则**：名单不随衰减收口。⇒ **红 1**（对应 10-09 ②「投递资格无权威表」的活体）。

---

## 0.5 · 作用域边界只读审计（✅ 已完成）

**断言**：任一 selector/写入口**无 scope 强制** ⇒ **红**。

| 侧 | 结论 | **来源** |
|---|---|---|
| **读侧** | ✅ **3 处强制**：`api.ts:346`（`visible_in_current_scope`）· `index.ts:993`（注入前过滤）· `persona.ts:162` | **代码实测** |
| **写侧** | ⛔ **无守卫**：只有 `writer.ts` 的 `scope_collision` **去重检测** + `policy.ts` 的"跨 scope 不合并"**合并策略**；`assertScope`/`guardScope`/`checkScope`/`scopeMismatch` 全仓 **0 处** | **代码实测** |

**⛔ 红 1**：**跨作用域写盘无拦截** —— 10-09 架构合成稿（安全镜头）记载"读写两侧已修（S-1/S-2/S-7）"，
**但今天实测：写侧只有去重与合并策略，没有"拦"**。
⚠️ **"过滤"与"拦截"不是一回事**：读侧过滤 = 不放行（✅），写侧去重 = 只是发现重复（⛔ 不阻止写）。

⇒ 这正是 RGL-d 说的"**记载已修但无实测复现**"—— **实测结果：写侧确实没拦**。

---

## 0.6 · 真源启用状态普查（✅ 已完成）

**断言**：① 休眠真源无人知 ⇒ 红 ② **活跃写入但无读取方** ⇒ 红 ③ 两个 n 须注明差集构成

| 真源 | 读 | 写 | 判定 | **来源** |
|---|---|---|---|---|
| `.decay-audit.jsonl` | 6 | 0 | ✅ | 代码实测 |
| `.decay-intent.jsonl` | 4 | 2 | ✅ | 代码实测 |
| `.decay-startup.jsonl` | 1 | 1 | ✅ | 代码实测 |
| `.decay-sweep.json` | 1 | 2 | ✅ | 代码实测 |
| `profile.json`（identity） | ✅（`readIdentity` 间接读） | ✅ | ✅ | 代码实测 |
| `.memory-write.lock` | ✅（`lock.ts` 经 `openSync`） | ✅ | ✅ | 代码实测 |
| **`index.delta.jsonl`** | **0** | **0** | ⚠️ **休眠路径**（10-09 已记"增量半边休眠、没被演练过"） | 代码实测 |
| **`injection-ledger.jsonl`** | **0** | **0** | ⛔ **活跃写入但零读取方** | **代码实测**（今天实测 926KB / 5,440 行 / 1,116 行每天） |

**⛔ 红 1**：`injection-ledger` **活跃写入、全仓零读取方**（对应**施工稿第五节**的 over-claim 更正 + 10-09 ②）。
**⚠️ 1 条休眠**：`index.delta.jsonl` 0 行（风险低，但**恰好意味着没被演练过** —— 记入无主清单）。

**③ 112/125 差集构成已注明**（断言③ 满足）：
| 口径 | 数 | 说明 |
|---|---|---|
| **盘上今天** | **126** | `index.json` 实数 |
| **10-09 记载** | 112 | 那次的全库数 |
| **评测池**（施工稿第六节口径） | 125 | `sweepEntries` 过滤后 |
⇒ **差集 = 6 天里新增 14 条**（今天我自己进了 `p33/p34/p35/p36` 等）+ **池口径差 1 条**
⛔ **不是语义差** —— 先前那个"神秘 13 条"其实是**时间差 + 口径差**。

⚠️ **普查的自我纠正**：第一版普查**漏报 3 个真源**（`profile.json` / `.memory-write.lock` / `injection-ledger`）——
它们通过**间接引用**（`fileOf()` / `this.filePath`）读写，我的行级正则抓不到。
⇒ **普查也要防"字面量"盲区**（同 RGL-c 的教训：只有字面量会骗人）。

---

## 0.8 · 门禁故障注入演习（✅ 已完成 · **拍板当天做**）

**断言**：故意弄坏一个夹具 ⇒ 门禁**不红** ⇒ **红**。

**做法**：造一份临时文档，**故意注入三种坏形状**（落空引用 / 孤儿表行 / 叠 ID），跑 `check-doc-refs`。

| 注入的坏形状 | 门禁抓到？ | **来源** |
|---|---|---|
| **落空引用**（`§九` 不存在的节） | ✅ 抓到 | **实跑** |
| **孤儿表行**（空行断表后表尾悬空） | ✅ 抓到（"第 142 行…上一行不是表行 ⇒ 空行断表"） | **实跑** |
| **叠 ID**（`RQW-c（RQW-c）`） | ✅ 抓到（"批量替换撞上下文的产物"） | **实跑** |

**0.8 结论**：⛔ **红 0** —— **门禁 3/3 抓到** ⇒ **演习通过**。
⚠️ **过程中的自纠**：第一遍我只 grep `落空引用` 前缀，把后两种前缀（`孤儿表行（`/`叠 ID「`）漏了，
**以为门禁只抓 1/3** —— 是**我的 grep 锅，不是门禁**。（今天"工具误报"第 3 次，记下。）

---

## 0.7 装配字节快照（待跑 · 依赖一次真实装配）

*（下一项）*

---

## 0.9 · 迁移窗口冻结清单（✅ 已完成 · 依赖 0.2 的输出）

**断言**：清单**漏掉任一会写者** ⇒ **红**。⛔ **迁移窗口停的是"普查点名的全部写者"，不是只停 sweep**
（RMM-d 抓到的坑：`hot_order` 有两个写入方 ⇒ 停 sweep ≠ 冻结全部）。

| # | 写者 | 作用对象 |
|---|---|---|
| 1 | `writer.writeEntryFile`（5 调用点唯一漏斗） | entry 文件 + 校验和 |
| 2 | `container.updateEntry`（`container.ts:1708`） | entry 文件 + 校验和 |
| 3 | `container.addEntryFile`（`container.ts:2065`） | entry 文件 + 往返自检 |
| 4 | `container` 回滚还原（1761-1762） | entry + index 原样写回 |
| 5 | `container.writeSnapshot`（1833） | `index.json` |
| 6 | `decay-sweep.atomicWrite`（664/771/321） | `.decay-sweep.json` / `.decay-intent.jsonl` |
| 7 | `identity.writeIdentity`（`identity.ts:108`） | `profile.json` |
| 8 | `InjectionLedger.recordDelivery` → `appendFileSync` | `injection-ledger.jsonl` |
| 9 | `container.hot_order` 三方法（`migrateHotSlot`/`appendHotOrder`/`removeFromHotOrder`） | `index.hot_order` |
| 10 | `container.setHotOrder`（1475） | `index.hot_order` |

**0.9 结论**：⛔ **红 0**（清单 10 条齐；与 0.2 的写者普查一一对应）

---

## 0.10 · 层迁移制度（✅ 已完成）

**断言**：**结论已登记**（写进 0.12）才绿 —— ⛔ 断言主体是"登记了没有"，不是"现状对不对"（RMM-c 第 8 条）。

**现状**（登记进 0.12）：
- **迁移能力有**：`writer.relocate(id, targetLayer)` + `migrateHotSlot` + `removeFromHotOrder`
- **⛔ 制度没有**：**谁有权迁**（`relocate` 没有授权检查）· **迁移留痕怎么读**（`writeEntryFile` 记 `operator`/`operation: 'relocate'`，但**没有"迁移审计"的读取端**）
⇒ **登记：层迁移 = "有能力、无制度"**（对应 10-09 所有权表第⑤行）

---

## 0.11 · `lifecycle: archived` 出口（✅ 已完成）

**断言**：**结论已登记**才绿。

**现状**（登记进 0.12）：
- **写**：`container.ts:2030` `push('lifecycle', fm.lifecycle)`（序列化）+ `types.ts:61`
- **读**：**全仓 0 处读取方**（`lifecycle` 只在序列化/类型里出现）
⇒ **登记：`lifecycle` = "写了没人读"**（对应 10-09 所有权表第⑦行）

---

## 0.13 · 部署状态动作权威（✅ 已完成）

**断言**：`stale:true` 却无人负责 ⇒ **红**。

**现状**（登记进 0.12）：
- **报告**：`/selftest → build`（`loadedHash` / `diskHash` / `stale`）—— **只是报告**
- **⛔ 动作权威没有**：`stale:true` 时**谁负责重启、谁阻断验收**，全仓无规定
⇒ **登记：部署状态 = "有报告、无动作权威"**（对应 10-09 所有权表第①行）

---

## 0.15 · 「一天」只读盘点（✅ 已完成）

**断言**：仓里存在**第二个"日"的定义** ⇒ **红**。

**现状**：
- **权威**：`day-boundary.dayKey`（11 处调用）✅
- **⛔ 第二个"日"**：`container.ts:1700` `fm.updated = new Date().toISOString().slice(0, 10)`（**UTC 切片**）
⇒ **红 1**：仓里有两个"日"（一个决策口径 `dayKey`、一个元数据口径 UTC 切片）
（⚠️ 需确认 `updated` 是否参与任何决策 —— 若只做元数据展示，则红降为 ⚠️；**待 0.12 登记时定**）

---

## 0.12 · 所有权表 v2 + 盖哈希（待跑 · 收拢 0.1–0.15 全部产出）

*（最后一项：收拢 + 盖哈希 + 记基线红项数）*

## 0.14 · `injection-ledger` 轮转（⚠️ 默认关闭 · 需 Teddy 单独授权）

*（⛔ 不在本轮只读范围；脚本可建，执行挂首测签字）*
