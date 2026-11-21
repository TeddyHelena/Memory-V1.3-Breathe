import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

/**
 * C-2 主面板的**加码判据**（源码级守卫）
 *
 * 为什么是源码级：客户端组件脱离宿主 DOM 没法在这个仓里端到端跑，
 * 而这几条恰恰是"改一行就退化、退化后界面看着还挺正常"的东西 —— 本仓既有做法（L-2⑥ / b0-decoupling）同款。
 * 每条都对应一次真实踩坑或一条拍过的裁决，**不是风格检查**。
 */

const DIR = path.join(import.meta.dirname, '..', 'src', 'client')
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
const panel = strip(fs.readFileSync(path.join(DIR, 'MemoryPanel.tsx'), 'utf-8'))
const icon = strip(fs.readFileSync(path.join(DIR, 'MemoryPanelIcon.tsx'), 'utf-8'))
const entry = strip(fs.readFileSync(path.join(DIR, 'index.ts'), 'utf-8'))
// 条目的编辑动作在抽屉里 ⇒ 涉及"改不改得动"的判据要**跨文件**判（守卫只盯一个文件会假红）
const drawer = strip(fs.readFileSync(path.join(DIR, 'EntryDrawer.tsx'), 'utf-8'))

test('① "热"必须取 hot_order 名单，⛔ 不许拿 layer==="hot" 当热', () => {
  // 真身实测：名单 11 条 vs layer:hot 10 条（差 p20 = 跨层常驻）。
  // 拿 layer 当"热"会让 UI 少一条、且**看不出少了**。
  assert.match(panel, /hot_order/, '面板没有引用 hot_order ⇒ 它一定在用 layer 当"热"')
  assert.match(panel, /l\.key === 'hot' \? hotOrder\.length/, '热层的计数不是从名单来的')
})

test('② 列表默认必须落在「热」（C-3 第 1 问的直接解药）', () => {
  // 原型默认落"长期(77)" ⇒ **最重要的 11 条打开看不到**。这条是那次评审点名的第一问。
  // ⚠️ 判**初值**，不判类型注解（2026-10-14）：类型从 `MemoryEntryMeta['layer']` 放开成
  //    `... | '__all__'` 之后，原来那条"整行照抄"的判据直接红了 —— 但**初值一直是 'hot'，行为没变**。
  //    ⛔ 这里改成**提取初值再比对**：比原来更强（原来只判"这行长得对"，现在判"值就是 hot"），
  //    也不再因为类型放宽而假红。
  const layerInit = /const \[layer, setLayer\] = useState<[^>]*>\(\s*'([^']+)'\s*\)/.exec(panel)
  assert.equal(layerInit?.[1], 'hot', '默认层不是 hot ⇒ 退回"打开看不到最重要的条目"')
})

test('③ h* 人格锚点只读：有专门分支且不给编辑入口', () => {
  // ⛔ 不绑变量名（重写时改过一次名）—— 按语义判：能识别 h* 且有不给编辑的分支
  assert.match(panel, /id\[0\][^\n]{0,12}===\s*'h'/, '没有识别 h* 人格锚点的判据')
  assert.match(panel + drawer, /人格锚点只读/, '缺少"只读"的明示文案（用户得知道为什么改不了）')
  // 只读分支必须在**真正落笔**的那个文件里（抽屉里），⛔ 不能只在列表页写一句
  assert.match(drawer, /isAnchor/, '抽屉里没有 h* 的只读判据 —— 只读会被绕过')
})

test('④ 读不到 ⇒ 显示"读不到"，⛔ 不许当作"没有"，⛔ 不许弹向导', () => {
  // 需求 §5.5 的同源纪律：白屏事故的根因就是把"读不到"当成"另一个意思"。
  // 文案在重写时改过一次措辞 ⇒ 判"读不到"与"没有"必须**同时出现且相邻**，不绑具体句子
  assert.match(panel, /读不到容器[\s\S]{0,40}没有/, '错误态没有把"读不到"与"没有"区分开')
  assert.ok(!/onboarding\(\)\s*\.then[\s\S]{0,80}(setLayer|setSelected)/.test(panel), '面板不该用首启状态去改视图状态')
})

test('⑤ 面板⛔ 不许有删除入口（架构是自然衰减）', () => {
  const del = /删除|delete|remove/i.test(panel)
  assert.equal(del, false, '面板里出现了"删除"字样 —— 架构是自然衰减，UI 不给删除口子')
})

test('⑥ 侧边栏图标：只出图标内容 + 颜色走 currentColor', () => {
  const brain = strip(fs.readFileSync(path.join(DIR, 'BrainIcon.tsx'), 'utf-8'))
  assert.match(brain, /currentColor/, '大脑图标没有用 currentColor（会跟不上主题与选中态）')
  assert.match(icon, /size = \d+/, '图标没有从宿主给的 size 取尺寸')
  assert.ok(!/#[0-9a-fA-F]{3,6}/.test(icon), '图标里写死了颜色 —— ⛔ 不许自造强调色')
})

test('⑨ 侧边栏图标必须是**描边版**（跟宿主原生图标同一套），实心版只留给独立位', () => {
  // 实测反馈（Teddy 2026-10-10）：实心大脑与上面两个原生图标（插件/订阅，都是描边）"不像原生的"。
  // 规格书 §3.2 也写明：侧边栏条目图标 = Tabler · **描边风格** · 24×24 viewBox。
  const brain = strip(fs.readFileSync(path.join(DIR, 'BrainIcon.tsx'), 'utf-8'))
  assert.match(icon, /BrainIcon/, '侧边栏图标没有用 BrainIcon ⇒ 有人又自己画了一个')
  assert.ok(!/<svg/.test(icon), '侧边栏图标文件里出现了自绘的 <svg> ⇒ 造型脱离了真源')
  // ① 描边版的形状特征：24×24 viewBox + stroke-width 2 + 无 fill
  assert.match(brain, /viewBox='0 0 24 24'|viewBox="0 0 24 24"/, '描边大脑不是 24×24（Tabler 约定）')
  assert.match(brain, /strokeWidth=\{2\}/, '描边大脑的 stroke-width 不是 2（Tabler 约定）')
  assert.match(brain, /fill='none'|fill="none"/, '描边大脑带了 fill ⇒ 会变实心、跟宿主图标不像一套')
  // ② 实心版必须**留着**（那是 Teddy 的定稿，13k+ 字符，⛔ 不许删）
  const d = brain.match(/BRAIN_MARK_PATH = '([^']+)'/)?.[1] ?? ''
  assert.ok(d.length > 10000, `实心定稿的 path 只有 ${d.length} 字符 —— 被删或被换成简笔画了`)
  assert.match(brain, /BrainMarkIcon/, '实心版没有了 —— 那是 Teddy 的定稿，不能丢')
})

test('⑦ 两个座位用同一个 id/key 配对，且都真的注册了', () => {
  // 宿主按 `main` 的 key 选中面板；侧边栏靠 list 的 id 找它。两边不一致 = 点了没反应。
  assert.match(entry, /inject\('sidebar\.panellist'/, '侧边栏座位没注册')
  assert.match(entry, /inject\('main'/, '主面板座位没注册')
  assert.match(entry, /id: 'memory'[\s\S]{0,200}inject\('main'/, '两处 id/key 没有配对成同一个值')
})

test('⑧ 座位类型来自宿主包，⛔ 不是自己手写的一份声明', () => {
  assert.match(entry, /@deepseek-ai\/dsh-client-ui-layout\/client'/, '没引用声明 main 的宿主包')
  assert.match(entry, /@deepseek-ai\/dsh-client-ui-sidebar\/client'/, '没引用声明 sidebar 座位的宿主包')
})

test('⑩ 两种交互必须分开：点行 = 行内展开，点「编辑」= 开抽屉', () => {
  // 第 1 轮对照 A1：原型是两套交互，我第一版只做了"点行开抽屉"，少了一整套。
  const row = strip(fs.readFileSync(path.join(DIR, 'EntryRow.tsx'), 'utf-8'))
  assert.match(panel, /openId/, '面板没有"行内展开"的状态 ⇒ 又退回只有抽屉一种交互')
  assert.match(row, /onToggle/, '行组件没有展开回调')
  assert.match(row, /onEdit/, '行组件没有开抽屉的回调（两种交互要分开）')
})

test('⑪ 可解释三行必须在行内展开里（来源指针 / 这条从哪来 / 读取效果）', () => {
  // 第 1 轮对照 A2：这三行是"用户凭什么信它"的解释，原型里有，我完全漏了。
  const row = strip(fs.readFileSync(path.join(DIR, 'EntryRow.tsx'), 'utf-8'))
  for (const k of ['来源指针', '这条从哪来', '读取效果']) {
    assert.ok(row.includes(k), `行内展开缺少「${k}」这一行`)
  }
  assert.match(row, /originExplain/, '缺少"这条从哪来"的推导')
  assert.match(row, /readEffect/, '缺少"读取效果"的推导')
})

test('⑫ Markdown 渲染只有一份实现（⛔ 不许两处各写一份）', () => {
  const drawer = strip(fs.readFileSync(path.join(DIR, 'EntryDrawer.tsx'), 'utf-8'))
  const row = strip(fs.readFileSync(path.join(DIR, 'EntryRow.tsx'), 'utf-8'))
  assert.match(drawer, /from '\.\/markdown\.ts'/, '抽屉没有共用 markdown 模块')
  assert.match(row, /from '\.\/markdown\.ts'/, '行内展开没有共用 markdown 模块')
  assert.ok(!/function renderMarkdown/.test(drawer) && !/function renderMarkdown/.test(row),
    '有地方自己又写了一份渲染器 —— 两份实现就是"两处要同步"（本仓栽过多次）')
})

test('⑬ 向导必须"不阻塞 + 可跳过 + 不编选项"（第 3 轮的新纪律）', () => {
  const wiz = strip(fs.readFileSync(path.join(DIR, 'OnboardingWizard.tsx'), 'utf-8'))
  // ① 面板内覆盖层，⛔ 不是"必须先过的启动页"（Teddy 裁决：直接进 Agent 页）
  assert.match(panel, /showWizard/, '面板没有向导的开关 ⇒ 要么没接、要么成了阻塞式启动页')
  assert.match(wiz, /onSkip/, '向导没有"跳过"出口 —— 那就成了不让人进主界面的门神')
  // ② 没抽全的选项必须**如实标 TODO**，⛔ 不许编一套出来（编的会看着"完成度很高"）
  assert.match(wiz, /TODO/, '没有对"选项未抽全"的显式标注 ⇒ 很可能自己编了一套题目')
})

test('⑭ 身份与首启状态都走 host 通道（⛔ client 不许直接写文件）', () => {
  const wiz = strip(fs.readFileSync(path.join(DIR, 'OnboardingWizard.tsx'), 'utf-8'))
  assert.ok(!/fs\.|writeFile|localStorage/.test(wiz), '向导里出现了直接落盘/本地存储 —— 状态必须走 host')
  assert.match(panel, /saveIdentity/, '「完成」没有把填的东西存进 host（那就白填了）')
  assert.match(panel, /markOnboarded/, '没有记下"这一版走过了" ⇒ 下次还会弹')
})
