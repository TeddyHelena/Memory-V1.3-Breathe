# 「认识一下」的配置没进 hot 层（2026-12-02）

> 作者当场报的大问题：1124 首装用户走完 10 题向导，身份写进了 `identity/profile.json`，
> **hot 层一条锚点都没有**。

## 一 · 三条根因（一层套一层）

1. **触发点错位**：种锚点只挂在 `POST /onboarding` 上；
   而线上面板走的是 iframe HTML（`ui-html.ts` 的 bridge），向导最后只调 `PUT /identity`，
   bridge 里**连 `markOnboarded` 都没有**。`POST /onboarding` 是 React 老半身的路径，线上从不触发。
2. **只送 4 个字段**：向导明明问了 10 题，`handoff()` 只发 `name / callName / gender / relation`。
   位置、说话方式、性子、怎么想、怎么共事、底线、四轴、成长 —— 全部丢弃。
   ⇒ 就算锚点种上了，内容也只能是模板默认值。
3. **服务端不知道"认识过了"**：`DSHOnboard.mark()` 只写 localStorage；
   而向导该不该弹取的是服务端 `DATA.onboardingNeeded`（首装恒 true）⇒ 每次打开都弹
   （此条由代码判据推出，未单独实测）。
4. **判空口径太窄**：种子只认「容器为空」。已经用过插件的用户 longterm 里有数据，
   升级后重走向导也补不回来。

## 二 · 修法

| 位置 | 改动 |
|---|---|
| `src/api.ts` `PUT /identity` | 身份落盘后收尾：① `markOnboarded` 记下这个版本已认识；② hot 层为空时种 9 条锚点。失败写宿主日志，**不再静默** |
| `src/client/ui/01-Memory.html` `handoff()` | 把 10 题全量映射成身份字段（见下表），不再只发 4 个 |
| `src/persona-seed.ts` | 判空口径从「容器为空」改为「**hot_order 为空**」：只加不删，绝不覆盖 |
| `src/persona-seed.ts` + `api.ts` + `index.ts` | 新增 `needsPersonaSeed`：**身份配过、hot 却为空 ⇒ 仍然要认识一遍**（`reason: 'seed-missing'`）。这是 1124 老用户重走向导的入口 |
| ~~启动补种~~ | **取消**。先补种 ⇒ hot 不再空 ⇒ 向导永远不弹 ⇒ 那 6 题再也问不回来。宁可弹一次向导，也不静默补个残缺人格 |

### 向导答案 → 身份字段

| 向导题 | 字段 |
|---|---|
| 称呼 / 我的名字 / 不要怎么叫 / 性别 / 关系 | `callName` / `name` / `notCallName` / `gender` / `relation` |
| 位置 | `role` |
| 怎么说话 | `tone` |
| 什么性子 | `traits` |
| 怎么想（最多 3） | `thinking` |
| 怎么共事（三问） | `teamwork1` / `teamwork2` / `teamwork3` |
| 底线（多选） | `redlines` |
| 四轴 | `axisIE` / `axisNS` / `axisTF` / `axisJP` |
| 要不要自己长 | `selfGrow`（`on` → true） |

`seedHotAnchors` 本来就会把这些字段写进 9 条锚点（身份/性格/说话/思考/协作/底线/输出/环境/成长）。

## 三 · 验证

- 新增 `test/onboard-seed.test.mjs` 7 条：
  空容器保存身份 ⇒ 9 条 hot + 进 hot_order + 内容来自配置；重复保存幂等；
  hot 已有锚点不种；longterm 有数据而 hot 为空 ⇒ 补种且原有记忆不动；
  身份配过 + hot 空 ⇒ `/onboarding` 返回 needed=true / reason=seed-missing；
  补完 ⇒ needed=false；hot 有锚点 ⇒ 不弹。
- 真实容器：`needsPersonaSeed` = false（hot 非空），204 条不变；向导不会弹。
- `npm run verify` = **0**（693/693）。

## 四 · 边界

- 用户跳过向导（没有身份）⇒ 不种。没有配置就不该生成人格，这是设计。
- React 半身（`ExactUi`）的向导仍按选项 key 落字段（如 `role:'peer'`），当前**未上线**；
  哪天真切回 React 面板，`toContract()` 必须改成落文案，否则锚点会变成"peer 型人格"。
- 版本号与出包：等作者统一拍（同一条未发版线）。

## 五 · 让 Ryan 重走向导（作者 2026-12-02 拍板）

**不用手动清 `.onboarded`，也不用改 `PRODUCT.productVersion`。**
判据里多了一条 `needsPersonaSeed`：身份配过、hot 层为空 ⇒ `needed=true`（`seed-missing`）。
Ryan 升级后一开「记忆」面板就会弹向导，答完 10 题 ⇒ 身份全量落盘 ⇒ `PUT /identity` 种 9 条锚点。

老用户（hot 层完整）不受影响：`needsPersonaSeed` 为 false，`onboardingState` 仍是 same-version ⇒ 不弹。
发版时只需确认一件事：**别在安装包里顺手帮用户把 hot 锚点种上**，否则向导又不会弹。
