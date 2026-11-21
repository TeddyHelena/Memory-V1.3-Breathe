/** 【P6 门禁 · 2026-10-26】没有冻结基线时 chainRender 必须 fail-closed 退回旧渲染。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { chainRenderBaselineOk } from '../lib/chain-render.js'

const withRoot = (fn) => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-p6-')); try { fn(root) } finally { fs.rmSync(root, { recursive: true, force: true }) } }
const write = (root, obj) => fs.writeFileSync(path.join(root, 'chain-render-baseline.json'), typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf-8')

test('P6 基线门禁：缺文件/未冻结/不足 7 天/全零/坏 JSON 一律拒', () => withRoot((root) => {
  assert.equal(chainRenderBaselineOk(root).ok, false, '缺文件')
  write(root, { frozen: false, days: 7, chars: { p50: 10 } })
  assert.equal(chainRenderBaselineOk(root).ok, false, '未冻结')
  write(root, { frozen: true, days: 6, chars: { p50: 10 } })
  assert.equal(chainRenderBaselineOk(root).ok, false, '不足 7 天')
  write(root, { frozen: true, days: 7, chars: { p50: 0 } })
  assert.equal(chainRenderBaselineOk(root).ok, false, '全零')
  write(root, '{bad')
  assert.equal(chainRenderBaselineOk(root).ok, false, '坏 JSON')
}))

test('P6 基线门禁：冻结 7 天且 p50>0 才放行', () => withRoot((root) => {
  write(root, { frozen: true, days: 7, chars: { p50: 5734 } })
  assert.deepEqual(chainRenderBaselineOk(root), { ok: true, reason: 'ok' })
}))
