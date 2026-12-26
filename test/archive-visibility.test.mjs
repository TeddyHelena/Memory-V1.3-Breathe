import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'
import { DEFAULT_ARCHIVE_PENALTY, searchLongterm } from '../lib/search.js'
import { Router } from '../lib/route/router.js'
import { DEFAULT_ROUTE_CONFIG } from '../lib/route/types.js'

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-archive-visibility-'))
  for (const d of ['hot', 'longterm', 'archive', 'pending']) fs.mkdirSync(path.join(dir, d), { recursive: true })
  const docs = [
    { id: 'l001', layer: 'longterm', title: '琥珀归档检索约定', tags: ['归档', '检索'], summary: '琥珀约定只在需要时浮现', body: '琥珀归档检索约定：同等相关时，长期层优先于归档层。' },
    { id: 'a001', layer: 'archive', title: '琥珀归档检索约定', tags: ['归档', '检索'], summary: '琥珀约定只在需要时浮现', body: '琥珀归档检索约定：同等相关时，长期层优先于归档层。' },
    { id: 'a002', layer: 'archive', title: '青鸟归档独有词', tags: ['归档', '检索'], summary: '青鸟只在归档里', body: '青鸟伊甸限定词只出现在归档条目，强匹配时仍应找得到。' },
  ]
  const metas = []
  for (const e of docs) {
    const file = `${e.layer}/${e.id}_${e.title}.md`
    fs.writeFileSync(path.join(dir, file), `---\nid: ${e.id}\nlayer: ${e.layer}\ntitle: ${e.title}\ntags: [${e.tags.join(', ')}]\npriority: 60\nupdated: 2026-12-26\nsummary: ${e.summary}\nstatus: active\ndecay_type: recent\n---\n\n${e.body}\n`)
    metas.push({ id: e.id, layer: e.layer, title: e.title, file, tags: e.tags, priority: 60, updated: '2026-12-26', summary: e.summary, status: 'active', decay_type: 'recent' })
  }
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ schema: 'harness-memory-container/v1', generated_at: new Date().toISOString(), source_root: dir, entry_count: metas.length, entries: metas, hot_order: [], archive_index: {}, longterm_tags: {} }, null, 2) + '\n')
  const c = new MemoryContainer(dir)
  c.load({ verify: false })
  return { dir, container: c }
}

test('归档可见性：默认配置是真降权（0.25）而非隐藏', () => {
  assert.equal(DEFAULT_ARCHIVE_PENALTY, 0.25)
  assert.equal(DEFAULT_ROUTE_CONFIG.searchArchive, true)
  assert.equal(DEFAULT_ROUTE_CONFIG.archivePenalty, 0.25)
})

test('同等相关：归档可搜到但得分×0.25，长期层排在前面', (t) => {
  const { dir, container } = fixture()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const hits = searchLongterm(container, '琥珀归档检索约定', { topK: 5, layerFilter: ['longterm', 'archive'] })
  assert.deepEqual(hits.slice(0, 2).map((h) => h.id), ['l001', 'a001'])
  const longterm = hits.find((h) => h.id === 'l001')
  const archive = hits.find((h) => h.id === 'a001')
  const rawLong = searchLongterm(container, '琥珀归档检索约定', { topK: 5, layerFilter: ['longterm'], archivePenalty: 1.0 })
  const rawArchive = searchLongterm(container, '琥珀归档检索约定', { topK: 5, layerFilter: ['archive'], archivePenalty: 1.0 }).find((h) => h.id === 'a001')
  assert.equal(longterm.score, rawLong[0].score, '开归档不改变长期层自己的 BM25 分数（df/均长不被污染）')
  assert.ok(archive.score < longterm.score)
  assert.ok(Math.abs(archive.score - rawArchive.score * 0.25) <= 0.0002)
  assert.ok(archive.reasons.some((r) => r.includes('归档条目') && r.includes('0.25')))
  assert.equal(longterm.reasons.some((r) => r.includes('归档条目')), false)
})

test('强匹配归档默认仍找得回；关闭开关才隐藏；系数1.0是不降权回滚锚', (t) => {
  const { dir, container } = fixture()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const on = searchLongterm(container, '青鸟伊甸限定词', { topK: 5, layerFilter: ['longterm', 'archive'] })
  assert.deepEqual(on.map((h) => h.id), ['a002'])
  const off = searchLongterm(container, '青鸟伊甸限定词', { topK: 5, layerFilter: ['longterm'] })
  assert.deepEqual(off, [])
  const rolled = searchLongterm(container, '琥珀归档检索约定', { topK: 5, layerFilter: ['longterm', 'archive'], archivePenalty: 1.0 })
  const a = rolled.find((h) => h.id === 'a001'), l = rolled.find((h) => h.id === 'l001')
  const rawA = searchLongterm(container, '琥珀归档检索约定', { topK: 5, layerFilter: ['archive'], archivePenalty: 1.0 }).find((h) => h.id === 'a001')
  assert.ok(Math.abs(a.score - rawA.score) <= 0.0002, '1.0 回滚：归档回到不降权的原始分')
  assert.ok(a && l)
})

test('注入面（Router）与工具面（searchLongterm）共用开关和系数', (t) => {
  const { dir, container } = fixture()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const query = '青鸟伊甸限定词'
  const enabled = new Router(container, { ...DEFAULT_ROUTE_CONFIG, searchArchive: true, archivePenalty: DEFAULT_ARCHIVE_PENALTY }).route(query)
  const tool = searchLongterm(container, query, { topK: 5, layerFilter: ['longterm', 'archive'], archivePenalty: DEFAULT_ARCHIVE_PENALTY })
  assert.ok(enabled.main.some((e) => e.meta.id === 'a002'), '归档在动态召回的命中集合里')
  assert.ok(tool.some((h) => h.id === 'a002'), '归档在工具检索的命中集合里')
  const disabled = new Router(container, { ...DEFAULT_ROUTE_CONFIG, searchArchive: false, archivePenalty: DEFAULT_ARCHIVE_PENALTY }).route(query)
  const toolOff = searchLongterm(container, query, { topK: 5, layerFilter: ['longterm'], archivePenalty: DEFAULT_ARCHIVE_PENALTY })
  assert.equal(disabled.main.some((e) => e.meta.id.startsWith('a0')), false)
  assert.equal(toolOff.some((h) => h.id.startsWith('a0')), false)
})
