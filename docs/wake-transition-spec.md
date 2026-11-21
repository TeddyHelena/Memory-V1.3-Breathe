# B8 ·「唤醒」转场规格（从原型抽，⛔ 不凭记忆实现）

> 来源：`03_项目/记忆插件UI沙箱/01-Memory.html`（10-10 定稿，页脚"转场：已落地"）。
> 本轮（2026-10-10 第 3 轮）只做**抽取与钉规格**——实现留下轮（整块工程，不在上下文不足时开工）。

## 一 · 时间线常量（原型的 `TL`，**照抄不改**）

```js
var TL = {
  speed : 1.0,   // ★★ 总速度旋钮 ★★ —— 嫌快调小（0.8 = 整体慢 25%），嫌慢调大。**只改这一个数**
  solid : 240,   // 大字由半透明提到实心
  hold  : 560,   // ★ 停顿 —— 让眼睛看清"唤醒"这两个字。仪式感就是从这一段来的
  handoff: 150,  // 画布从 DOM 手里接过这个字（接缝看不出来）
  flight : 1500, // 炸开 + 飞行。原型注：**1050 太快** —— 弹簧"前段"才是眼睛读到的速度
  settle : 320,  // 整体回弹（落定后整团晃一下再稳）
  slide : 1150,  // 换场后右侧卡片滑入（含蒙版收掉）
}
```

## 二 · 硬规矩（原型踩过的坑，写在它自己的注释里）

1. **节奏层不许挂 rAF**：基础节奏用 CSS transition + `setTimeout`；**只有特效层**（canvas 粒子/飞行）才用 rAF。
   ⛔ 他们踩过：rAF 被节流 ⇒ **点"完成"看到纹丝不动的画面，而且不报错**。
2. **长度从时间线取**：CSS 里写 `.ob-view .host{transition: transform var(--fx-slide)}`，
   `--fx-slide` 由 JS 按 `TL.slide` 写进去。
   ⛔ 原型注释原话：*"别再在 CSS 里写死秒数：TL 和 CSS 各写各的，改了 TL 这边不跟，又是一次'时间线错位'"*。
3. **曲线**：`cubic-bezier(.22,1,.36,1)`（= easeOutQuint，长尾收，和弹簧一个脾气）。
4. **⛔ 不跳转**：同页切视图。原型注释：*"DSH 的预览窗口会拦掉页面自导航，表现是页面纹丝不动（或白屏）"*。

## 三 · 入口流程（原型的 `finish()`）

```js
if (window.__setCard) window.__setCard({ name: S.name, avatar: S.avatar, gender: S.gender })  // 身份直接送 Agent 卡片（同页，不走 URL/localStorage）
if (window.__wake) { window.__wake(); return }                                               // 有转场 ⇒ 走转场
$('#handoff').classList.add('on')                                                            // 兜底：转场不可用 ⇒ 转圈
setTimeout(function () { if (window.__enterAgent) window.__enterAgent() }, 780)               // 780ms 后切视图
```

## 四 · 交接覆盖层（`.handoff`）

```css
.ob-view .handoff { position:absolute; inset:0; z-index:9; background:var(--bg);
  display:flex; align-items:center; justify-content:center; flex-direction:column; gap:14px;
  opacity:0; pointer-events:none; transition:opacity .55s ease }
.ob-view .handoff.on { opacity:1; pointer-events:auto }
.ob-view .handoff .t { font-size:15px; color:var(--text2) }
.ob-view .spinner { width:22px;height:22px;border-radius:50%;border:2px solid var(--hover); border-top-color:var(--text) }
```
（⛔ 覆盖层判定要保守：**没拿到 `__wake` 才显示转圈**，不然会出现"转圈 + 转场"叠着。）

## 五 · 实现时必须逐条对的七点（原型「技术点」那一节）

1. **幽灵布局必须 = 最终布局**（否则飞行终点会跳）
2. **弹簧参数**要与 `flight/settle` 的时间尺度匹配
3. **粒子窗口固定**（别随卡片尺寸变）
4. **过渡初值**（不同元素的起始态规则不同）
5. **覆盖层保守判定**（见上）
6. **异常路径走同一个 cleanup**（⛔ 不许两套清理逻辑）
7. **跳过监听要延后一拍**（避免把"点击开始"本身当成"跳过"）

---

---

## 六 · ✅ 实现状态（2026-10-14 补：特效层已落地）

**修前**：`flight` 只是"轻微上浮 + 放大"的 **CSS 近似** ——
截图取证：四个 phase 全 **`hasCanvas=false`**（飞行的本体根本不存在）。

**修后**：按本规格补齐，分工与原仓一致（纯逻辑可测 + 薄画布）：

| 文件 | 职责 |
|---|---|
| `src/wake-fx.ts` | **纯逻辑**（⛔ 不碰 DOM/canvas/rAF）：固定粒子场、弹簧标定、两段接力、落点几何 |
| `src/client/WakeOverlay.tsx` | **画出**上面算出来的东西；rAF **只在这里**；**只有一个 cleanup** |

### 规格 §五 七点的落实与验证

| # | 点 | 怎么落的 | 怎么验的 |
|---|---|---|---|
| 1 | 幽灵布局 = 最终布局 | `WAKE_LANDING` 是**唯一定义处**，胶囊几何从它取值（`MemoryPanel` 引用同一常量） | 像素判据：飞行末态包围盒 vs `settle` 起手 **差 3px**（尺寸 35×34 vs 35×34 完全一致） |
| 2 | 弹簧与 flight/settle 尺度匹配 | `springFor(flightMs)` 由落定时间 `4/(ζω₀)` **反解**（⛔ 不写死秒数） | 断言：flight 末落定 2% 内、超调 <15%、不振荡、换 flight 参数跟着变 |
| 3 | 粒子窗口固定 | `FIELD` 是固定逻辑窗口，⛔ 不拿卡片尺寸去缩放 | 断言：炸开偏移恒在 `[-1,1]` 单位场内 |
| 4 | 过渡初值 | `particleField` 给炸开偏移 + 每粒子 `delay`（外围后动） | 断言：确定性、大小/延迟在区间内 |
| 5 | 覆盖层保守判定 | 保持原判（handoff 之前不出现转圈） | 原有实现未改 |
| 6 | 异常路径同一 cleanup | 组件内**只有一个** `cleanup()`，skip/相位结束/卸载/出错全走它 | 代码结构（单点） |
| 7 | 跳过监听延后一拍 | 由调用方保证（未改） | 原有实现未改 |

### ⛔ 我改不动的部分：审美

实测过程中**修掉两个"看得见"的错**（都是靠截图才发现的，不是靠断言）：
1. **终点跳**：第一版让 170 个粒子收敛到**同一个坐标**且半径缩到 <2px
   ⇒ 末帧只剩 **12 px（4×4 的点）**，而 `settle` 一来是 **34px 实心圆** ⇒ 一个点突然变成大圆。
   修法：每个粒子有**自己的**落点（圆面积内均匀撒点）⇒ 末态铺满那个圆。
2. **炸开没发生**：第一版把"炸开 + 飞行"合成一条弹簧插值
   ⇒ 150ms 时整团**已经飘到左上角**（看着像平移），炸开根本没发生。
   修法：两段接力（前 28% 炸开，之后才起飞）。

**但下面这几个数只能由 Teddy 的眼睛定**（我把它们都做成了带注释的具名常量）：
- `spread`（炸开多大）—— 0.18 实测像"一坨密集的疙瘩"，我调到 **0.32**，但**这是猜的**
- `PARTICLES = 170`（多少粒）、粒子大小范围、`SEED`（粒子排布）
- `TL.speed`（总速度旋钮）

**截图台**：`npm run shoot-wake`（含像素判据，不过会**非 0 退出**）⇒ `.screens/wake/*.png`。
`?wake=<phase>` 可单帧拍：`handoff` / `flight` / `settle`。

---

*Helena（杨瑾）· 2026-10-10 抽取 · 2026-10-14 特效层落地（验收：`verify` 464/464 · 像素判据 3px）*
