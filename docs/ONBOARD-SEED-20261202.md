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
| `src/persona-seed.ts` + `src/index.ts` | 新增启动补种 `repairPersonaSeed`：给**已经装过 1124 的用户**补一次。条件三条——没补过（`.persona-seeded.json`）、身份配过、hot 为空；⛔ 永不抛到启动路径 |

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

- 新增 `test/onboard-seed.test.mjs` 6 条：
  空容器保存身份 ⇒ 9 条 hot + 进 hot_order + 内容来自配置；重复保存幂等；
  hot 已有锚点不种；longterm 有数据而 hot 为空 ⇒ 补种且原有记忆不动；
  启动补种落标记、二次跳过；身份为空不动手。
- 真实容器：`repairPersonaSeed` 为 no-op（`hot-not-empty`），204 条不变、不落标记。
- `npm run verify` = **0**（693/693）。

## 四 · 边界

- 用户跳过向导（没有身份）⇒ 不种。没有配置就不该生成人格，这是设计。
- React 半身（`ExactUi`）的向导仍按选项 key 落字段（如 `role:'peer'`），当前**未上线**；
  哪天真切回 React 面板，`toContract()` 必须改成落文案，否则锚点会变成"peer 型人格"。
- 版本号与出包：等作者统一拍（同一条未发版线）。

## 五 · 发版时要记得的一件事（作者 2026-12-02 拍板：让 Ryan 重走一遍向导）

向导弹不弹，看的是**服务端 `.onboarded` 里记的版本** vs `PRODUCT.productVersion`
（`MemoryV1.3-Breathe`，与包版本无关）。所以升级包里要让 Ryan 重走，得保证这一条成立：

- 他的容器里**没有** `.onboarded`（他就是被这个 bug 坑的那批：向导从不调 `POST /onboarding`，
  服务端从没记过）⇒ 升级后自动弹，✅ 不用额外动作，但发版前要确认一次；
- 如果他更早的版本被记过 ⇒ 版本字符串没变就不会弹 ⇒ 安装步骤里加一行清掉：
  `rm -f "<容器根>/.onboarded"`，重启后弹。

⛔ 不建议为此去改 `PRODUCT.productVersion`：那会让**所有**老用户（包括我们自己）都重走一遍向导，
而他们的 hot 层本来就完整，纯噪声。
