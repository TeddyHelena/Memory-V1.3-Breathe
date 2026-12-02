/**
 * 向导交棒：10 题的答案必须**全量**送给服务端（2026-12-02）
 *
 * 为什么单独立一条：1124 的「认识一下」答完 10 题，hot 层却一条锚点都没有 ——
 * 因为 handoff() 只发了 4 个字段（name/callName/gender/relation），
 * 位置/说话/性子/怎么想/怎么共事/底线/四轴/成长全被丢掉。
 *
 * 这个 bug 在**我们自己的容器上永远测不出来**（h01–h11 是手写的，容器非空），
 * 它只活在新装用户那条路上 —— 所以判据必须钉住"交棒时发了什么"。
 * ⛔ 只做文本级断言（不启动浏览器）：字段名漏一个就红。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const HTML = path.resolve(import.meta.dirname, '..', 'lib', 'memory-ui.html')

test('向导交棒：身份字段必须全量发给 PUT /identity', () => {
  const html = fs.readFileSync(HTML, 'utf-8')
  const at = html.indexOf('var _idp = {')
  assert.ok(at > 0, '找不到 handoff 的身份载荷（var _idp = {）—— 改名了就要同步改这条判据')
  const block = html.slice(at, at + 2000)

  for (const key of [
    'name', 'callName', 'gender', 'relation',
    'role', 'tone', 'traits', 'thinking',
    'teamwork1', 'teamwork2', 'teamwork3',
    'redlines', 'axisIE', 'axisNS', 'axisTF', 'axisJP', 'selfGrow',
  ]) {
    assert.match(block, new RegExp(`\\b${key}\\s*:`), `交棒载荷漏了字段 ${key}（10 题答案必须全发）`)
  }

  // 头像必须"选了才带"：空串覆盖会把已有头像清掉（2026-11-22 修过的老 bug）
  assert.match(block, /if \(S\.avatar\) _idp\.avatar = S\.avatar/, '头像必须"没选就不带"，否则会清空已有头像')
  assert.match(block, /__MEMORY_BRIDGE__\.identity\(_idp\)/, '载荷必须真的送出去')
})

test('向导交棒：多选/成对题必须取文案，不许把选项 key 落进身份', () => {
  const html = fs.readFileSync(HTML, 'utf-8')
  // 位置/说话/性子走 card 文案；底线走 t 文案；共事走 a/b 里的 t
  assert.match(html, /_cardOf\(OPTS\.role, S\.role\)/, 'role 必须映射成文案，不能落 peer/assistant 这种 key')
  assert.match(html, /_cardOf\(OPTS\.voice, S\.voice\)/, 'tone 必须映射成文案')
  assert.match(html, /_cardOf\(OPTS\.persona, S\.persona\)/, 'traits 必须映射成文案')
  assert.match(html, /_optOf\(OPTS\.values,k\)/, 'redlines 必须取 values 的 t 文案')
  assert.match(html, /_cwPick\('gate'/, 'teamwork1 必须取自共事题的文案')
})
