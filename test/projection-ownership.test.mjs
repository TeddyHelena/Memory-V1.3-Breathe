/** 【问题 1 · 2026-10-26】operation/operator 是 mirror 字段：文件是唯一真源，索引必须镜像。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter } from '../lib/writer.js'

function fixture(frontmatterExtra = '', indexExtra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-proj-'))
  for (const d of ['hot', 'longterm', 'archive', 'pending']) fs.mkdirSync(path.join(root, d), { recursive: true })
  const file = 'longterm/l01.md'
  fs.writeFileSync(path.join(root, file), `---\nid: l01\nlayer: longterm\ntitle: l01\nstatus: active\ndecay_type: recent\n${frontmatterExtra}---\n\n正文\n`, 'utf-8')
  const entry = { id: 'l01', layer: 'longterm', title: 'l01', file, tags: [], priority: 50, updated: '2026-10-19', summary: 'l01', status: 'active', decay_type: 'recent', ...indexExtra }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({ schema: 'harness-memory-container/v1', generated_at: '', entry_count: 1, hot_order: [], entries: [entry] }), 'utf-8')
  return { root, file }
}

test('relocate 后文件与索引都必须有 operation/operator', () => {
  const { root, file } = fixture('operator: "old"\noperation: "remember"\n')
  try {
    const c = new MemoryContainer(root); c.load({ verify: false })
    const w = new MemoryWriter(c, { operator: 'tester', log: { info() {}, warn() {}, error() {} } })
    w.relocate('l01', 'archive', { operator: 'tester' })
    const fm = c.readEntry('l01').frontmatter
    const meta = c.entryMeta('l01')
    assert.equal(fm.operator, 'tester')
    assert.equal(fm.operation, 'relocate')
    assert.equal(meta.operator, 'tester', '索引 must mirror operator')
    assert.equal(meta.operation, 'relocate', '索引 must mirror operation')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('索引-only operation/operator：load 回正索引，不改文件', () => {
  const { root, file } = fixture('', { operation: 'relocate', operator: 'old' })
  try {
    const before = fs.readFileSync(path.join(root, file), 'utf-8')
    const c = new MemoryContainer(root)
    c.load({ repairProjection: true }) // 启动路径传 true
    const meta = c.entryMeta('l01')
    assert.equal(meta.operation, undefined, '文件没有 ⇒ 索引不许保留')
    assert.equal(meta.operator, undefined, '文件没有 ⇒ 索引不许保留')
    assert.ok(c.repairEvents.some((e) => e.includes('l01.operation')), '回正要留痕')
    assert.equal(fs.readFileSync(path.join(root, file), 'utf-8'), before, '文件是唯一真源，不许改')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('operation 解析白名单必须覆盖全部 Operation（relocate/confirm/discard 不许被静默丢掉）', () => {
  for (const op of ['remember', 'update', 'forget', 'propose', 'confirm', 'discard', 'relocate']) {
    const { root } = fixture(`operation: "${op}"\n`)
    try {
      const c = new MemoryContainer(root); c.load({ verify: false })
      assert.equal(c.readEntry('l01')?.frontmatter.operation, op, `operation=${op} 必须可回读`)
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  }
})

test('index-stale / value-mismatch 也按文件真源回正', () => {
  const { root } = fixture('operation: "relocate"\n', { title: '旧标题', operation: undefined })
  try {
    const c = new MemoryContainer(root)
    c.load({ repairProjection: true })
    const meta = c.entryMeta('l01')
    assert.equal(meta.title, 'l01', '索引标题必须取文件值')
    assert.equal(meta.operation, 'relocate', '索引缺 operation 必须从文件补')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
