/**
 * 源码级判据：**每个注册的路由都必须出现在分发链里**。
 *
 * 为什么必须有（这条坑过两次）：
 *   ① 2026-10-10 之前：`routes` 数组按下标取 ⇒ C-0 插了四条路由后，
 *      `GET /list` 开始返回 onboarding 的数据 —— **端点静默串味，不报错**。
 *   ② 2026-10-10 当天：B6 的 `/decay-state` 等三条**注册了却没加进分发链**
 *      ⇒ 一直 404，而同构建的 `/list` 正常 ⇒ **极易误判成"旧构建没部署"**（我就是这么误判的）。
 * ⇒ 判据：`routes.push({ method, path })` 里的 path，必须在分发链里出现。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const src = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'api.ts'), 'utf-8')
/** 去掉注释：注释里也会写 path，不刨掉会给出**假绿** */
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const registered = [...code.matchAll(/routes\.push\(\{\s*method:\s*'([A-Z]+)',\s*path:\s*'([^']+)'/g)].map((m) => ({ method: m[1], path: m[2] }))

test('① 至少注册了一批路由（判据本身不能空转）', () => {
  assert.ok(registered.length >= 8, `只找到 ${registered.length} 条注册 ⇒ 正则或源码形状变了`)
})

test('② 每个路由 path 至少出现两次（一次注册、一次分发）', () => {
  // ⚠️ 第一版判据写的是 `rest === '<path>'` 字符串比对 ⇒ **前缀路由（/entry-relocate/ 这类）假阳性**，
  //    因为它们分发时用的是 startsWith / 别的形态（和我先前那把 UI 对账的模糊匹配摔的是同一跤）。
  // 换成"数次数"这种**不依赖写法**的判据：只在 `routes.push` 里出现过一次 ⇒ **分发链里没有它**。
  // ⚠️ 第二版把**前缀路由**（`/entry-relocate/` 这类，以 `/` 结尾）也算进来了 ⇒ 又是假阳性：
  //    它们由链尾那段**通用分发**（`r.path === head`，head = 首段 + '/'）兜住，不需要逐条登记。
  //    ⇒ 判据只查**需要逐条登记**的那种（不带尾斜杠、精确匹配的路径）。
  const once = []
  for (const r of registered) {
    if (r.path.endsWith('/')) continue   // 前缀路由：走通用分发，见上
    const hits = code.split(`'${r.path}'`).length - 1
    if (hits < 2) once.push(`${r.method} ${r.path}（只出现 ${hits} 次）`)
  }
  assert.deepEqual(once, [], `以下路由只在注册处出现过 ⇒ 分发链里没有 ⇒ 调用会 404：\n  ${once.join('\n  ')}`)
})
