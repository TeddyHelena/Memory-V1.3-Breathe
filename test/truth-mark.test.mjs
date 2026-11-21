/**
 * truth-mark.test.mjs —— 「按 id 取到过期条目」必须被标出来（post-Scoped 增量）
 *
 * 判据来源：`00_记忆系统/docs/MemoryV1.2-Scoped-运行监测（幻觉面）_20261008.md` 发现 A。
 * 背景：`update` 走版本化，旧版标 superseded 后**仍可按 id 取到**；
 * 修复前渲染不报状态 ⇒ 「过期但可信」的内容读起来跟现行一模一样。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { truthMark } from '../lib/truth-mark.js'

test('非现行条目必须被标记，且带着"该去读谁"', () => {
  const s = truthMark({ temporal_state: 'superseded', superseded_by: 'l68' })
  assert.match(s, /本条状态：superseded/)
  assert.match(s, /已被 `l68` 取代/)
  assert.match(s, /先读 `l68`/)
})

test('反证：现行条目不许多说一个字（⛔ 不许把标记变成噪音）', () => {
  assert.equal(truthMark({ temporal_state: 'active' }), '')
  assert.equal(truthMark({ temporal_state: 'vault' }), '')   // 库文件兜底路径
  assert.equal(truthMark({}), '')
})

test('过期但没有后继时，仍然要报，只是换一句指路', () => {
  const s = truthMark({ temporal_state: 'expired' })
  assert.match(s, /本条状态：expired/)
  assert.match(s, /确认它有没有后继版本/)
})
