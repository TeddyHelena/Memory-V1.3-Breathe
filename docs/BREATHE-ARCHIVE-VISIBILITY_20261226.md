# Breathe · 归档可见性「降权乘系数」落地与标定（2026-12-26）

> 依据：Teddy 2026-10-16/17 拍板——**归档仍可搜到、只降权，不是默认搜不到**（`docs/BREATHE-WORKORDER.md` 口径5；`docs/ROADMAP.md` 口径一）。  
> 范围：只补原立项欠账；不动衰减判定、不改数据、不删条目。  
> 状态：**源码仓库已实现并全量通过；未部署，生产配置仍显式 `searchArchive:false`。**

## 一、修前缺口（证据）

- `src/index.ts` 只有布尔开关 `searchArchive`（默认/生产显式 false）；true 时把 `longterm+archive` 混进同一检索，false 时归档从默认工具面消失。
- `src/route/recall.ts` 写死 `searchLongterm` 不传层过滤 ⇒ 动态注入面永远只搜 longterm；工具开了注入也不会开（双口径）。
- `src/search.ts` 没有任何归档降权系数；10-16 机制审计第8条已写「口径拍了降权，待落地」。
- 生产 12-26 只读数据：活跃 archive 146 条，longterm 活跃61条；归档里仍有大量有价值旧结论。

## 二、实现（四处同源 + 一个纯函数）

1. `src/search.ts`
   - 新增 `DEFAULT_ARCHIVE_PENALTY = 0.25`、`archivePenalty?: number`，非法/缺省回落默认，出界夹到 `[0,1]`。
   - **长期层和归档层分开建语料、分开打分，再合并一次 topK。** 不是把两层混进一个 BM25 语料。
     真实容器标定时先试过混语料：即使归档乘 0，长期层的 df/平均长度被归档文档改变，12 条探针里最多 7 条长期层相对名次漂移。分开后长期层得分/相对顺序与关归档逐字一致。
   - 归档命中在自己语料里打 BM25，最后乘 `archivePenalty`（**截断前**），命中理由带「归档条目，检索得分×系数」。
2. `src/route/types.ts`：`RouteConfig` / `DEFAULT_ROUTE_CONFIG` 增加 `searchArchive:true`、`archivePenalty:0.25`，默认即符合新口径。
3. `src/index.ts`
   - 插件 `Config` 新增 `archivePenalty`（默认同常量）；`searchArchive` 默认由 false 改 true（新装/未显式配置即降权可见）。
   - 构造 `Router` 的 `routeConfig` 显式带入两项；`memory_search` 工具传同一组值；`selftest.config_effective` 暴露两项，关闭/改系数可见。
4. `src/route/recall.ts`：动态召回传同一 `layerFilter` 与 `archivePenalty`；工具面/注入面同源。

## 三、真实容器副本标定（只读，不改生产）

脚本：`node scripts/archive-visibility-probe.mjs <容器副本> 12`（已入仓，只读）。  
材料：生产容器 2026-12-26 副本（260 条；活跃 archive146、活跃 longterm61）。取 archive 活跃条目 priority 最高12条，用其标题作强匹配探针，`topK=5`；原行为=只搜 longterm，所以归档找回基线 **0/12**。

| 降权系数 | 归档探针 top5 找回 | 长期层原 top5 被挤出条次（合计12探针） | 长期层内部相对顺序改变条数 |
|---:|---:|---:|---:|
| 0（等价隐藏） | 0/12 | 0 | 0 |
| 0.05 | 3/12 | 3 | 0 |
| 0.10 | 8/12 | 8 | 0 |
| 0.15 | 11/12 | 11 | 0 |
| 0.20 | 11/12 | 13 | 0 |
| **0.25** | **12/12** | **15** | **0** |
| 0.30 | 12/12 | 17 | 0 |
| 0.40 | 12/12 | 20 | 0 |
| 0.50 | 12/12 | 25 | 0 |
| 1.00（回滚不降权） | 12/12 | 47 | 0 |

**取值依据**：0.20 及以下会把强匹配归档（l61 等）压出默认 top5；**0.25 是全部12条强匹配探针可找回的最小档**，取它作默认。它是离线候选默认，不是 Teddy 逐数拍过的值；上线前可调高更保守或改回只搜 longterm。

**必须说清的边界**：纯「乘系数」不能同时做到“归档永远不占长期层位置”和“强匹配归档找得回”。0.25 下长期层**分数与相对顺序不变**，但强匹配归档可进 top5，会挤掉原本排尾的长期条目——12探针合计15条次，这是“仍可搜到”的自然代价（超强匹配归档甚至 rank1，如精确标题；此时它确实是最相关资料）。R2 决策包原拟的「只补位档」能保证零挤出，但 Teddy 10-16/17 已选降权档，本轮不改口径；若要求绝对零挤出，需要重新拍板改只补位或改 topK/展示分层。

## 四、验证

- 新单测 `test/archive-visibility.test.mjs` 4/4：默认配置真降权、同等相关归档得分=原始×0.25且长期在前、长期层分数不被归档语料污染、强匹配找得回、关开关才隐藏、系数1.0回滚、Router 与 searchLongterm 同源。
- `npm run verify`：**exit 0；build/typecheck/manifest(61)/709 tests全过/dead-export/文档引用全过**（改前基线705，本项+4）。
- 原始标定表：`~/.dsh/backups/breathe-opt-20261226-baseline/archive-visibility-calibration-20261226.txt`。

## 五、回滚与未验

- **主回滚**：`searchArchive:false` 或配置删键前显式设 false ⇒ 只搜 longterm，归档重新不可见（旧行为）。
- **次回滚**：`archivePenalty:1.0` ⇒ 仍可搜到但完全不降权。
- 两个开关都只是读时检索参数，不改容器文件、不动衰减/索引/条目；无需数据迁移。
- **未验证**：未部署到运行中 DSH；生产配置仍显式 `searchArchive:false`，所以现网行为没变。上线前需隔离副本/profile 实跑两口径同答案、延迟、UI；并在获得部署授权后把生产 profile 的旧显式 false 一并改成新口径（只改源码默认不够，旧显式值会覆盖）。
- 标定用的是标题强匹配探针，不是全量真实查询分布；上线后应用真实注入样本复核归档占比与主观噪声，再决定是否调系数。
