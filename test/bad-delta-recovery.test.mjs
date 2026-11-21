/**
 * 【坏 delta 恢复 · 2026-10-19】s3 沙箱 P0-2：
 *  - 坏行之后的 `del` 被跳过 ⇒ 已删条目复活
 *  - verify 加载写快照把坏日志清掉 ⇒ 证据灭失
 * 修后：坏行跳过后继续应用后面的有效记录；不能解析的部分按“文件是否存在”兜底；
 *       坏日志保留为 `.corrupt-<ts>`；索引按文件重建后写快照。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { MemoryContainer } from '../lib/container.js'

const hashText = (t) => createHash('sha256').update(t, 'utf-8').digest('hex').slice(0, 16)

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-bad-delta-'))
  for (const l of ['hot', 'longterm', 'archive', 'pending']) fs.mkdirSync(path.join(root, l), { recursive: true })
  const entries = []
  const add = (id) => {
    const file = `longterm/${id}.md`
    fs.writeFileSync(path.join(root, file), `---\nid: ${id}\nlayer: longterm\ntitle: ${id}\nstatus: active\ndecay_type: recent\nsummary: ${id}\nupdated: 2026-10-19\nscope: global\ntags: [probe]\npriority: 60\n---\n\n正文 ${id}\n`, 'utf-8')
    entries.push({ id, layer: 'longterm', title: id, file, tags: ['probe'], priority: 60, updated: '2026-10-19', summary: id, status: 'active', decay_type: 'recent', scope: 'global' })
  }
  add('l01')
  add('l02')
  const index = { schema: 'harness-memory-container/v1', generated_at: '2026-10-19T00:00:00.000Z', entry_count: entries.length, hot_order: [], entries }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(index, null, 2) + '\n', 'utf-8')
  return { root, indexText: fs.readFileSync(path.join(root, 'index.json'), 'utf-8') }
}

test('坏 delta：坏行后的 del 不能丢，已删条目不许复活；坏日志要留证', () => {
  const { root, indexText } = fixture()
  try {
    const base = hashText(indexText)
    // l01 先被删（文件物理没了），日志里坏一行后再写 del(l01)
    fs.rmSync(path.join(root, 'longterm', 'l01.md'))
    const lines = [
      '{"broken":',
      JSON.stringify({ base, at: '2026-10-19T00:01:00.000Z', count: 1, del: ['l01'] }),
    ]
    fs.writeFileSync(path.join(root, 'index.delta.jsonl'), lines.join('\n') + '\n', 'utf-8')

    const loaded = new MemoryContainer(root).load()
    assert.equal(loaded.entries.some((e) => e.id === 'l01'), false, '坏行后的 del 必须生效，l01 不许复活')
    assert.equal(loaded.entries.some((e) => e.id === 'l02'), true, '其它条目照常保留')
    // 证据：坏日志被复制保留，且原 delta 被快照折平
    const corrupt = fs.readdirSync(root).filter((f) => f.startsWith('index.delta.jsonl.corrupt-'))
    assert.equal(corrupt.length, 1, '坏 delta 必须保留成 .corrupt-<ts>')
    assert.match(fs.readFileSync(path.join(root, corrupt[0]), 'utf-8'), /\{"broken":/, '坏行原文必须还在')
    const diskIndex = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))
    assert.equal(diskIndex.entries.some((e) => e.id === 'l01'), false, '折平后的快照也不许有 l01')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('坏 delta：坏行后的 set 要能补回；按文件存在性兜底', () => {
  const { root, indexText } = fixture()
  try {
    const base = hashText(indexText)
    // 造一条新文件 l03，日志坏一行后再 set 它
    const id = 'l03'
    const file = `longterm/${id}.md`
    fs.writeFileSync(path.join(root, file), `---\nid: ${id}\nlayer: longterm\ntitle: ${id}\nstatus: active\ndecay_type: recent\nsummary: ${id}\nupdated: 2026-10-19\nscope: global\ntags: [probe]\npriority: 60\n---\n\n正文 ${id}\n`, 'utf-8')
    const entry = { id, layer: 'longterm', title: id, file, tags: ['probe'], priority: 60, updated: '2026-10-19', summary: id, status: 'active', decay_type: 'recent', scope: 'global' }
    fs.writeFileSync(path.join(root, 'index.delta.jsonl'), `not-json\n${JSON.stringify({ base, at: '2026-10-19T00:02:00.000Z', count: 3, set: [entry] })}\n`, 'utf-8')
    const loaded = new MemoryContainer(root).load()
    assert.equal(loaded.entries.some((e) => e.id === id), true, '坏行后的 set 必须补回')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('坏 delta：基线不符也保留证据，不静默清日志', () => {
  const { root } = fixture()
  try {
    fs.writeFileSync(path.join(root, 'index.delta.jsonl'), JSON.stringify({ base: 'deadbeefdeadbeef', at: '2026-10-19T00:03:00.000Z', count: 1, del: ['l01'] }) + '\n', 'utf-8')
    new MemoryContainer(root).load()
    const corrupt = fs.readdirSync(root).filter((f) => f.startsWith('index.delta.jsonl.corrupt-'))
    assert.equal(corrupt.length, 1, '基线不符的日志也要留证')
    assert.match(fs.readFileSync(path.join(root, corrupt[0]), 'utf-8'), /deadbeefdeadbeef/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
