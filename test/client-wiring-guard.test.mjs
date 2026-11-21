/**
 * **接线类判据（便宜版，`npm test` 里就跑）**：不许对 `apiFetch` 的返回**再剥一层**。
 *
 * ## 为什么要有两套
 * 深的那套是 `scripts/check-client-wiring.mjs`（真 HTTP + 真注入面，端到端）。
 * 但它要编译 + 起服务，重；而且**只有 CI/手动跑**。
 * 这一套是**源码级**的：一秒钟，天天跑，专门盯"二次解包"这一个形状。
 *
 * ## 那个 bug 长什么样（2026-10-14 对抗验证 E）
 * `apiFetch` 已经返回 `body.data`，而 `decayState/decaySweep/decayRollback`
 * 又读一层 `r.data` ⇒ 恒 `undefined` ⇒ 全取兜底零值 ⇒
 * **衰减那行 UI 与撤销按钮从来没工作过**，而九张沙箱截图全绿（**桩绕过了 `apiFetch`**）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const ROOT = path.resolve(import.meta.dirname, '..')
const SURFACE = path.join(ROOT, 'src', 'client', 'api-surface.ts')
const CLIENT_DIR = path.join(ROOT, 'src', 'client')

test('接线 ① `api-surface.ts` 里不许出现"对 apiFetch 结果再取 .data"', () => {
  const src = fs.readFileSync(SURFACE, 'utf-8')
  // 去掉注释再查（注释里会讨论这个 bug，不该被判据误伤）
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const offenders = [...code.matchAll(/await\s+apiFetch[^\n]*\n?[^\n]*\.data/g)].map((m) => m[0].split('\n')[0])
  // 也查一行式：`(await apiFetch(...)).data`
  const inline = [...code.matchAll(/apiFetch[^\n)]*\)\)\s*\.data/g)].map((m) => m[0])
  assert.deepEqual(
    [...offenders, ...inline], [],
    '⛔ `apiFetch` 已经剥过 `{ok,data}` 外壳（返回的就是 data）——再取 `.data` 会恒 undefined 并静默取兜底值。'
    + '实测后果：衰减 UI 全死、撤销按钮永不出现，而沙箱截图全绿（桩绕过了 apiFetch）。',
  )
})

test('接线 ② 客户端里**只有一处** HTTP 出口（不许有人自己 fetch 拼前缀）', () => {
  const files = fs.readdirSync(CLIENT_DIR).filter((f) => /\.(ts|tsx)$/.test(f))
  const stray = []
  for (const f of files) {
    if (f === 'api-surface.ts') continue          // 唯一合法出口
    const src = fs.readFileSync(path.join(CLIENT_DIR, f), 'utf-8')
    for (const line of src.split('\n')) {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue
      if (/\bfetch\(/.test(line) && !/fetchImpl/.test(line)) stray.push(`${f}: ${line.trim().slice(0, 80)}`)
    }
  }
  assert.deepEqual(stray, [],
    '⛔ 客户端只许通过 `api-surface.ts` 发请求（前缀/token/剥壳只有那一处）——'
    + '自己 fetch 会绕过前缀与 token 注入，且各自剥壳口径不一：\n' + stray.join('\n'))
})

test('接线 ③ `index.ts` 确实用的是抽出后的注入面（防"抽了却没用"）', () => {
  const src = fs.readFileSync(path.join(CLIENT_DIR, 'index.ts'), 'utf-8')
  assert.match(src, /createApiSurface\(\{/, 'index.ts 必须调 createApiSurface')
  assert.match(src, /panelInjected\s*=\s*\(\)\s*:\s*MemoryPanelInjected\s*=>\s*injected/, 'panelInjected 必须直接返回注入面')
  assert.ok(!/const apiFetch/.test(src), '⛔ index.ts 里不该再有本地 apiFetch（那是第二份剥壳口径）')
})
