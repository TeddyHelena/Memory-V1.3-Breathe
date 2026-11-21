import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'
import { searchLongterm } from '../lib/search.js'

/**
 * v1.1 增量③ 修复：检索语料从「每个查询各建一次」改为「一次构建、多查询共用」。
 *
 * 本文件锁住这个改造的**长期不变式** —— 不用旧实现当参考（旧代码已删），
 * 而是验证「复用不会引入状态泄漏 / 结果不稳定」这类只有复用才可能引入的缺陷。
 */

function makeContainer(dir, entries) {
  fs.mkdirSync(dir, { recursive: true })
  for (const d of ['hot', 'longterm', 'archive', 'pending']) fs.mkdirSync(path.join(dir, d), { recursive: true })
  const metas = []
  for (const e of entries) {
    const file = `${e.layer}/${e.id}_${e.title}.md`
    fs.writeFileSync(
      path.join(dir, file),
      `---\nid: ${e.id}\nlayer: ${e.layer}\ntitle: ${e.title}\ntags: [${e.tags.join(', ')}]\n` +
        `priority: 60\nupdated: 2026-09-15\nsummary: ${e.summary}\nstatus: active\n---\n\n${e.body}\n`,
    )
    metas.push({
      id: e.id, layer: e.layer, title: e.title, file,
      tags: e.tags, priority: 60, updated: '2026-09-15', summary: e.summary, status: 'active',
    })
  }
  fs.writeFileSync(
    path.join(dir, 'index.json'),
    JSON.stringify({
      schema: 'harness-memory-container/v1', generated_at: new Date().toISOString(),
      source_root: dir, entry_count: metas.length, entries: metas,
      hot_order: metas.filter((m) => m.layer === 'hot').map((m) => m.id),
      archive_index: {}, longterm_tags: {},
    }, null, 2) + '\n',
  )
  const c = new MemoryContainer(dir)
  c.load({ verify: false })
  return c
}

const WORDS = ['索引', '事务', '边界', '槽位', '缓存', '并发', '回滚', '指纹']

function fixture(root, n = 24) {
  const entries = [
    { id: 'h01', layer: 'hot', title: '基准锚点', tags: ['基准'], summary: '基准', body: '基准条目。' },
  ]
  for (let i = 1; i <= n; i++) {
    const w = WORDS[i % WORDS.length]
    entries.push({
      id: `l${String(i).padStart(3, '0')}`,
      layer: 'longterm',
      title: `${w}条目${i}`,
      tags: ['长期', w],
      summary: `${w}的摘要 ${i}`,
      body: `正文：关于${w}的说明，涉及${WORDS[(i + 3) % WORDS.length]}。`,
    })
  }
  return makeContainer(root, entries)
}

const tmp = (tag) => path.join(os.tmpdir(), `mem-search-${tag}-${process.pid}-${Date.now()}`)

test('语料复用：同一查询连续调用结果稳定（幂等，无累积状态）', () => {
  const root = tmp('idem')
  try {
    const c = fixture(root)
    const runs = [0, 1, 2].map(() => searchLongterm(c, '索引 事务', { topK: 5 }))
    assert.deepEqual(runs[0], runs[1])
    assert.deepEqual(runs[1], runs[2])
    assert.ok(runs[0].length > 0)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('语料复用：查询之间互不串扰（先后顺序不影响各自结果）', () => {
  const root = tmp('cross')
  try {
    const c = fixture(root)
    const a1 = searchLongterm(c, '缓存 边界', { topK: 5 })
    const b1 = searchLongterm(c, '回滚 并发', { topK: 5 })
    // 换个顺序再来一遍
    const b2 = searchLongterm(c, '回滚 并发', { topK: 5 })
    const a2 = searchLongterm(c, '缓存 边界', { topK: 5 })
    assert.deepEqual(a1, a2)
    assert.deepEqual(b1, b2)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('语料复用：df 取「全部文档」而不是候选集（含查询默认与纯 BM25 一致）', () => {
  const root = tmp('df')
  try {
    const c = fixture(root)
    // enableLexicon:false 走纯 BM25；两条路径必须共用同一套 df 口径
    const pure = searchLongterm(c, '索引 缓存', { topK: 5, enableLexicon: false })
    const withLex = searchLongterm(c, '索引 缓存', { topK: 5 })
    assert.ok(pure.length > 0)
    // 扩展只能「补充或提升」，不得把 base 里已存在的条目的分数改小
    for (const hit of pure) {
      const found = withLex.find((h) => h.id === hit.id)
      if (found) assert.ok(found.score >= hit.score, `${hit.id} 分数被扩展改小了`)
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('语料复用：topK 截断与排序稳定（同分按 id 升序）', () => {
  const root = tmp('order')
  try {
    const c = fixture(root)
    const hits = searchLongterm(c, '索引 事务 边界 缓存', { topK: 10 })
    assert.ok(hits.length <= 10)
    for (let i = 1; i < hits.length; i++) {
      const prev = hits[i - 1]
      const cur = hits[i]
      assert.ok(
        prev.score > cur.score || (prev.score === cur.score && prev.id.localeCompare(cur.id) <= 0),
        '排序必须按分数降序、同分按 id 升序',
      )
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('语料复用：空查询 / 无命中查询不炸且返回空', () => {
  const root = tmp('empty')
  try {
    const c = fixture(root)
    assert.deepEqual(searchLongterm(c, '   ', { topK: 5 }), [])
    assert.deepEqual(searchLongterm(c, '完全不存在词汇组合xyzzy', { topK: 5 }), [])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
