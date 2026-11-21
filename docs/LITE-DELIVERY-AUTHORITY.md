# MemoryV1.3-Lite · F 投递权威表（`hot_order`）

> **性质**：L3-F 的交付物。回答 10-09 遗留的「投递资格无权威表」——
> **`hot_order` 是"谁每轮必投"的唯一真源，但它此前没有权威表：写入口不唯一、出口规则没人管。**
> **判据**：三问各只有一处答案（谁写 / 谁读 / 谁投影）；**出口规则能红**。

---

## 一 · 三问（10-09 那三句）

| 问 | **唯一答案** | 证据 |
|---|---|---|
| **谁写** | **`container` 的三个方法**：`appendHotOrder` / `removeFromHotOrder` / `migrateHotSlot`<br>（外加**人工策展**：直接改 `index.json` —— 那是设计的一部分，见 §三） | 代码实测：全仓变异点只有这三处 |
| **谁读** | **注入装配**（`hot_order` → persona / hot 段） | `container.ts` 的 `hot_order` 读取路径 |
| **谁投影** | **`hotOrderConsistency()`**（只读审计，不修） | 单一投影入口 |

⚠️ **两条逻辑入口，一条代码路径**：`appendHotOrder` 的注释写明「**opinion 直写路径与候选转正路径共用**」
⇒ 入口 2 条、**实现 1 处** ✓（不是"两个写入方"）。

---

## 二 · 出口规则（本表的**核心**）

> **`hot_order` 的成员资格 = 「可投递」。可投递层只有 `hot` 与 `longterm`。**
> **⇒ 条目迁出可投递层（进 `archive` / `pending`）⇒ 必须剔名单。**

**谁执行**：`writer.relocate`（**唯一迁层入口**）—— 它已有联动：

```ts
// hot_order 与层联动：迁出 hot 层必须剔名单；迁进 hot 层**不自动常驻**
if (targetLayer !== 'hot' && inRoster) snapshot = this.container.removeFromHotOrder(id)
```

**判据（⛔ 能红）**：`hotOrderConsistency()` 把"已离开可投递层却仍在名单"报为 **problem**。
（修前它**明确允许 `archive`** ⇒ 这类违规**判不出来**。）

### ⭐ 入册规则（同一条规则的另一面）：**在册 > 衰减**

> **名单是「人工策展的必须留」⇒ 衰减不动它。出口是人工从名单移除，⛔ 不是衰减。**

**为什么必须定这条优先级**（实证）：`l73`（V1.3 后四版本的路线图，`memory_type: opinion`
⇒ 按"意见自动常驻"进了名单）**同时**被衰减按年龄判退 ⇒ 10-14 搬进 archive，
而名单仍说"每轮必投" ⇒ **两个机制打架、谁也不知道对方存在**。

**实现**：`planDecaySweep` 拦截类新增 **`roster-anchor`**（`sweepEntries(entries, now, roster)`
把名单折成 `inRoster`）⇒ 在册条目**不进 moves、进 blocked 并说明理由** ⇒ 历史可读。

⚠️ **实现时发现的坑（值得记）**：`writer.relocate` 的守卫是
`if (targetLayer !== 'hot' && inRoster) removeFromHotOrder(id)`
⇒ **把 `l73` 从 archive 迁回 `longterm` 会顺手把它剔出名单**（和新规则正好相反）。
⇒ 正确顺序是**两步**：① `relocate` 迁层 → ② **人工策展** `appendHotOrder` 加回名单。
（这恰好说明"迁层"与"在册"是**两个决定**，不该由一次 `relocate` 一起做掉 —— 见 §五·待办。）

---

## 三 · ⛔ 本轮抓到的真 bug（本表的第一个战果）

### 现象

生产容器里 `l73`：`layer=archive`、`operator=decay-sweep`、`operation=relocate`（**10-14 被衰减搬走**），
**却仍挂在 `hot_order` 里**（"每轮必投"）⇒ **衰减判它退场，名单说它每轮必投 —— 两个权威，名单赢。**

### 根因（不是纪律问题，是**漏写盘**）

```ts
// container.ts:1863（增量日志那条路）
...(this.hotOrderDirty ? { hot_order: index.hot_order } : {}),   // ← 只有标脏才带 hot_order
```

而三个变异方法里，**两个漏了 `markHotOrderDirty()`**：

| 方法 | 标脏？ |
|---|---|
| `migrateHotSlot` | ✅ 有 |
| **`appendHotOrder`** | ⛔ **漏** |
| **`removeFromHotOrder`** | ⛔ **漏** |

⇒ 名单改动**只改内存、进不了增量日志** ⇒ **重载时被旧快照的名单覆盖回来** ⇒ `l73` 复活。

### 判据（修前**必须红**，已实测）

`test/relocate.test.mjs` ⑤⑥：
- ⑤ `relocate(h10,'archive')` → **重载** → 名单**必须仍为空**（修前：退回 `['h10']` ❌）
- ⑥ `appendHotOrder` → 落盘 → **重载** → 必须活

⚠️ **现有测试①只断言内存里的名单**（`c.getIndex().hot_order`）⇒ **在有 bug 时照样绿** ——
这就是"判据的射程决定它能不能红"。

### 修复

两个方法补 `markHotOrderDirty()`（**只在真变化时标**）。实测：⑤⑥ 由红转绿，`verify` 508/508。

---

## 四 · ✅ 已处置（Teddy 拍 **A 名单赢**）

`l73`（V1.3 后四个子版本的路线图条目）现在**仍违规**：它在 `archive` 层，却挂在名单里。

现在**判据能报红**，但**机制不会自动改它**（自动改 = 静默动数据）。两条路：

**Teddy 拍 A（名单赢）**，2026-10-15 已执行并复核：

| 检查 | 结果 |
|---|---|
| `l73.layer` | **`longterm`**（`file: longterm/l73.md`） |
| `inRoster` | **`true`**（名单 12 个） |
| **`hotOrderConsistency()`** | ✅ **`ok = true`（无问题）** |

⚠️ **没有给 `l73` 改 `decay_type`**（原方案里考虑过 `core`）：**不需要了** ——
"在册 ⇒ 不受衰减"现在是**机制**（`roster-anchor`），不是靠给单条扭曲衰减语义。
⇒ **要让它退场时，人工把它从名单移除**（这才是出口）。

---

*Helena（杨瑾）· 2026-10-15 · L3-F 交付 · 三问各一处答案 · 出口规则能红 · 抓到并修掉"漏标脏"*

---

## 五 · 口径与待办

### 5.1 口径变更（Teddy 2026-10-15 拍）

> **"生产容器零写入" ⇒ 精确化为「生产容器零*语义*写入」。**
> **派生索引折平（`load({verify:true})` 发现增量日志需重放时写回整份快照）不算数据写入** ——
> 索引是派生投影，代码注释原文："把投影改回与真源一致是安全动作"。

**为什么必须改口径**：`scripts/v13-backup.mjs:119` 用 `load({ verify: true })` 读生产容器
⇒ **"动刀前必须备份"这条纪律本身会触发折平** ⇒ 两条纪律按字面互相矛盾。
（实测：15:59:56 那次 `index.json` 写入就是备份脚本触发的，**126 条 / 名单 12 个一字未变**。）

### 5.2 待办（下一批）

- ⚠️ **"迁层"与"在册"耦合**：`relocate` 到非 hot 层会**自动剔名单**。
  但"换个层"未必等于"不再每轮投"（`l73` 就是反例）⇒ **要不要把两个决定拆开？**（归 L4 或 Breathe）
- `p20`（`longterm` + 在册）**合规**，但它同样是 `opinion` 自动常驻 ⇒ 与衰减的边界仍需口径（Breathe）
