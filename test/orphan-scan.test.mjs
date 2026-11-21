/** 【孤儿发现 · 2026-10-19】longterm/archive 的未登记 md 必须在启动时被看见（只告警、不自动收养） */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { MemoryContainer } from '../lib/container.js'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-orphan-'))
  for (const l of ['hot', 'longterm', 'archive', 'pending']) fs.mkdirSync(path.join(root, l), { recursive: true })
  fs.writeFileSync(path.join(root, 'longterm', 'l01.md'), '---\nid: l01\nlayer: longterm\ntitle: l01\nstatus: active\n---\n\n正文\n', 'utf-8')
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: '', entry_count: 1, hot_order: [],
    entries: [{ id: 'l01', layer: 'longterm', title: 'l01', file: 'longterm/l01.md', tags: [], priority: 50, updated: '2026-10-19', summary: 'l01', status: 'active' }],
  }), 'utf-8')
  return root
}

test('孤儿扫描：longterm 未登记 md 启动可见，但不会被自动收养', () => {
  const root = fixture()
  try {
    fs.writeFileSync(path.join(root, 'longterm', 'l99.md'), '---\nid: l99\nlayer: longterm\ntitle: 孤儿\nstatus: active\n---\n\n孤正文\n', 'utf-8')
    const c = new MemoryContainer(root)
    const idx = c.load() // verify:true
    assert.deepEqual([...c.getOrphanFiles()], ['longterm/l99.md'])
    assert.equal(idx.entries.some((e) => e.id === 'l99'), false, '只发现，不许自动收养')
    assert.equal(fs.existsSync(path.join(root, 'longterm', 'l99.md')), true, '文件不许动')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('孤儿扫描：写事务快档（verify:false）不扫，不增加写入成本', () => {
  const root = fixture()
  try {
    fs.writeFileSync(path.join(root, 'longterm', 'l99.md'), '---\nid: l99\nlayer: longterm\ntitle: 孤儿\nstatus: active\n---\n\n孤正文\n', 'utf-8')
    const c = new MemoryContainer(root)
    c.load({ verify: false })
    assert.deepEqual([...c.getOrphanFiles()], [], '快档不付 readdir 成本')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
