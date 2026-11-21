import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'

/**
 * **作用域漂移必须按真源当场回正**，不能只计数。
 *
 * 背景（2026-10-09 · 安全审稿）：
 *   `scope`/`scope_id` 决定**可见性**。原先的处理是"只计数、不抛错"，
 *   回正交给对账脚本（`scripts/repair-index-projection.mjs`）。
 *   但**脚本没跑之前的每一次装配，用的都是索引里那个错值** ——
 *   实测（真身副本）：把 p07 的索引 scope 从 `project/taskmaster` 改成 `global`，
 *   与生产完全一致的 `load()` 之后**内存里就是 global**，只留下 2 条漂移计数。
 *   ⇒ 项目记忆被当成全局 ⇒ **它会出现在别的项目的会话里**（多项目串档）。
 *
 * 判据（三条一起才算过）：
 *   ① 内存里的值必须等于**文件**的值（文件是唯一真源）；
 *   ② 盘上的索引必须被**落盘回正**（否则下次 load 又读回错的）；
 *   ③ **阳性对照**：回正不能把漂移信号一起抹掉 —— `projectionDrift` 仍要报出这条。
 */

function fixture(scopeOverride = 'global', withScopeId = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-heal-'))
  fs.mkdirSync(path.join(root, 'longterm'))
  const fm = [
    '---', 'id: l01', 'layer: longterm', 'title: 项目记忆', 'source: probe',
    'source_session: probe', 'source_message: probe-msg',
    'created_at: 2026-09-15T00:00:00.000Z',
    'scope: project', 'scope_id: other-project',   // ← 文件（真源）说它是别的项目的
    'tags: [probe]', 'priority: 60', 'updated: 2026-09-15', 'checksum: ""',
    'summary: 项目记忆', 'status: active', '---', '', '正文', '',
  ].join('\n')
  fs.writeFileSync(path.join(root, 'longterm', 'l01_项目记忆.md'), fm)
  const meta = { id: 'l01', layer: 'longterm', title: '项目记忆', file: 'longterm/l01_项目记忆.md', tags: ['probe'], priority: 60, status: 'active', summary: '项目记忆', scope: scopeOverride }
  if (withScopeId) meta.scope_id = 'other-project'
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/12', version: 12, hot_order: [], entries: [meta],
    archive_index: {}, longterm_tags: {},
  }, null, 2))
  return root
}

test('① 索引说 global、文件说 project ⇒ 内存里必须是 project（按真源）', () => {
  const root = fixture('global')
  const c = new MemoryContainer(root)
  c.load()
  assert.equal(c.entryMeta('l01').scope, 'project', '内存里的作用域没有按真源回正')
  assert.equal(c.entryMeta('l01').scope_id, 'other-project', 'scope_id 没有按真源回正')
})

test('② 回正必须落盘（否则下次 load 又读回错的）', () => {
  const root = fixture('global')
  const c = new MemoryContainer(root)
  c.load()
  const disk = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8')).entries.find((e) => e.id === 'l01')
  assert.equal(disk.scope, 'project', '盘上索引没有被回正')
  assert.equal(disk.scope_id, 'other-project', '盘上的 scope_id 没有被回正')
})

test('③ 阳性对照：回正不许把漂移信号一起抹掉', () => {
  const root = fixture('global')
  const c = new MemoryContainer(root)
  c.load()
  assert.ok(c.getProjectionDrift().length > 0, '漂移计数必须仍然报出这条（检测与纠正各司其职）')
})

test('④ 反向：索引说 project、文件说 project ⇒ 不动它（别把对的改错）', () => {
  const root = fixture('project', true)
  const c = new MemoryContainer(root)
  c.load()
  assert.equal(c.entryMeta('l01').scope, 'project')
  assert.equal(c.entryMeta('l01').scope_id, 'other-project')
})
