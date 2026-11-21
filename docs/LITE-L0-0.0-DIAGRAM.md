# MemoryV1.3-Lite-L0 · 0.0 全程图（一张图讲清一条记忆的全程）

> **性质**：`§〇.1「能看懂」判据`的**第一份交付物**（L0-a，纯只读）。
> **判据**：**任一箭头指不到 / 指到两处 ⇒ 红**；来源标「文档声明」的必须已登记进无主清单才绿；⛔ 每格必须标来源。
> **产出时间**：2026-10-15 ｜ **基线红项数**见文末（记入 0.12）

---

## 一 · 那张图

```mermaid
flowchart TB
    A["① 写入<br/>writer.writeEntryFile"] --> B["② 落层<br/>⚠️ pickPool(死代码) / confirm(targetLayer)"]
    B --> C{"③ 注入"}
    C -->|"hot 面<br/>⚠️ hot_order 双写方"| D["④ 唤起记账<br/>⚠️ ledger 零读取方 ⇒ router 内存"]
    C -->|"route 面"| D
    D --> E["⑤ 衰减扫描<br/>planDecaySweep / sweepDecision / runSweep"]
    E --> F["⑥ 降层 / 归档<br/>writer.relocate(targetLayer)"]
    F --> G["⑦ 归档层<br/>⚠️ expires vs valid_to 双义"]
    F --> H["⑧ 回滚<br/>rollbackBatch / rollbackLastBatch"]
    H -.->|"回到 longterm"| F
    D -.->|"last_accessed / access_count"| E
    style D fill:#fff3f3
    style B fill:#fff3f3
    style G fill:#fff3f3
```

---

## 二 · 箭头 → 实现对照表（**带来源列**）

| # | 箭头 | 唯一落点（实现 / 权威） | **来源** | 判定 |
|---|---|---|---|---|
| **①** | 写入 → 条目文件 | `writer.writeEntryFile`（**5 个调用点的唯一漏斗**；`contentChanged` 必填 ⇒ 校验和只在此重算） | **代码实测** | ✅ 指到唯一 |
| **②** | 落层（`layer` 谁定） | `ingest.pickPool`（⚠️ **全仓零引用**，疑死代码）+ `writer.confirm(targetLayer)` | **代码实测**（但落点存疑） | ⛔ **红**：主判定函数**没人调**，层的实际归属不明 |
| **③** | 注入（hot 面） | `injection.CHANNEL_CONTRACT`（13 段声明）+ **`hot_order` 名单** | **代码实测** | ⛔ **红**：名单有**两个写入方**（人工策展 + 自动晋升），按 §一 自身规则 = **0.5 ⇒ 无权威** |
| **③** | 注入（route 面） | 同上（`runtimeContext` 通道） | **代码实测** | ✅ |
| **④** | 唤起记账 → `last_accessed` | **`injectionLedger.recordDelivery`（2 处）→ `router.touchEntries`** | ⚠️ **文档声明 vs 代码实测不一致** | ⛔ **红**：账本**零读取方**（实测）⇒ 真在被消费的是 **router 内存**；按 §一.2「未落盘内存参与决策 = 0.5 ⇒ 无权威」 |
| **⑤** | 衰减扫描 | `decay.planDecaySweep` + `decay.sweepDecision` + `decay-sweep.runSweep` | **代码实测** | ✅ 指到唯一 |
| **⑥** | 降层 / 归档 | `writer.relocate(id, targetLayer)` | **代码实测** | ✅ 指到唯一 |
| **⑦** | 归档层的"失效"判据 | `route/fresh.temporalState(valid_to ?? expires)` | **代码实测** | ⛔ **红**：**两个字段表达同一件事**（`expires` / `valid_to`）⇒ 指到两处 |
| **⑧** | 回滚 | `decay-sweep.rollbackBatch` / `rollbackLastBatch`（`ROLLBACK_TARGETS = {'longterm'}`） | **代码实测** | ✅ 指到唯一 |

---

## 三 · 旁支（不在八个箭头里，但影响它们）

| 旁支 | 落点 | **来源** | 判定 |
|---|---|---|---|
| **日界**（"今天该不该扫"） | `day-boundary.dayKey`（11 处调用）+ ⚠️ `container.ts` 的 **UTC 切片**（写 `updated`） | **代码实测** | ⛔ **红**：**两个"日"的定义**（0.15 要盘的那个） |
| **衰减闸门** | `decay-sweep.runDueSweep`（**启动 / 定时 / 手动三条路共用**，10-15 已收口） | **代码实测** | ✅ 指到唯一 |
| **写入后的索引同步** | `container.syncEntryMeta` + `hot-invalidation`（revision probe） | **代码实测** | ✅ |

---

## 四 · 红项清点（这就是 0.12 的**基线红**）

| # | 红项 | 类型 | owner | 归期 |
|---|---|---|---|---|
| 1 | **② 落层**：`pickPool` 零引用，层的判定归属不明 | 指不到主人 | **Teddy 拍**（给值 or 删） | 0.1 盘点后 |
| 2 | **③ `hot_order`**：两个写入方 | 指到两处 | **Teddy 拍**（建表归 L3？） | 待 L3 |
| 3 | **④ 唤起**：账本零读取方 ⇒ 真源是 router 内存 ⇒ 无权威 | 指到两处 + 未落盘 | **主线三 / Breathe** | 下一版 |
| 4 | **⑦ `expires` vs `valid_to`**：同义字段 | 指到两处 | **主线二**（裁决序：`valid_to` 为正） | L2 |
| 5 | **日界双定义**（`dayKey` vs UTC 切片） | 指到两处 | **0.15 盘点** | 本批 |

**基线红 = 5**（⛔ 记入 0.12 的改前基线，**此后只许减不许增**）

---

## 五 · ⛔ 判据说明（防误读）

- **红图 = 诊断，不是失败**（GLM 的提醒）：0.0 先看一遍，本来就要看到这些
- **来源列是硬要求**：⛔ 标「文档声明」而无实测复现的（如墓碑指纹已修但无复现用例），
  **必须已登记进无主清单**（有 owner、有归期）才绿
- **⑤ 可理解性**：本图 before 版已出；**收口时再画一次 after**，**三类红项数须降为 0**；
  **签字人 = Teddy**（兜底）+ **一双 fresh eyes**（⛔ 读过十几轮审稿的 Teddy 是最没资格判"一眼能看懂"的人）

---

*Helena（杨瑾）· 2026-10-15 · L0-a 交付 · 基线红 5 · 纯只读，零代码改动*
