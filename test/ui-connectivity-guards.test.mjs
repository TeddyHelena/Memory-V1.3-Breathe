/**
 * 前端连通性红测：这轮实际修过的连接点，缺一个就红。
 * 只做源码级守卫，补端到端测试之前先保证不回退。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

test('exact UI：保存走 bridge，且失败可见', () => {
  const s = read('src/ui-html.ts')
  assert.match(s, /closest\('#d-save'\)/)
  assert.match(s, /__MEMORY_BRIDGE__\.save/)
  assert.match(s, /保存失败：/)
})

test('exact UI：身份面板读取 + 即时头像保存 + 失败回滚', () => {
  const s = read('src/ui-html.ts')
  assert.match(s, /getIdentity/)
  assert.match(s, /identity\?ts=/)
  assert.match(s, /identity\(\{avatar:/)
  assert.match(s, /身份保存失败：/)
})

test('exact UI：人工提及 / 过期 / 取代都有真实 HTTP 出口', () => {
  const b = read('src/ui-html.ts')
  const h = read('src/client/ui/01-Memory.html')
  assert.match(b, /entry-activate/)
  assert.match(b, /entry-expire/)
  assert.match(b, /entry-supersede/)
  assert.match(h, /人工提及保存失败/)
  assert.match(b, /标记过期失败/)
  assert.match(b, /取代失败/)
})

test('后端：entry-activate 路由与 writer.activate 存在', () => {
  assert.match(read('src/api.ts'), /path: '\/entry-activate\/'/)
  assert.match(read('src/api.ts'), /rest\.startsWith\('\/entry-activate\/'\)/)
  assert.match(read('src/writer.ts'), /activate\(id: string\)/)
})

test('版本身份：0.16.3+breathe.1226 / Memory-V1.3-Breathe（1226）', () => {
  assert.match(read('src/index.ts'), /package: '0\.16\.3\+breathe\.1226'/)
  assert.match(read('src/index.ts'), /productVersion: 'Memory-V1\.3-Breathe（1226）'/)
})

test('分位口径：QUANTILE 5%', () => {
  assert.match(read('src/decay.ts'), /QUANTILE = 0\.05/)
})
