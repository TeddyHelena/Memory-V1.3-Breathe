import assert from 'node:assert/strict'
import test from 'node:test'

import { buildMemoryGraph } from '../lib/graph.js'

/** 造一个只满足 buildMemoryGraph 需要的 stub 容器（它只调 getIndex） */
function graphOf(entries, extra = {}) {
  return buildMemoryGraph({
    getIndex: () => ({
      entries,
      hot_order: extra.hot_order ?? [],
      archive_index: extra.archive_index ?? {},
      longterm_tags: extra.longterm_tags ?? {},
    }),
  })
}

function entry(id, tags, layer = 'longterm') {
  return { id, layer, title: id, tags, priority: 50, updated: '2026-09-20', summary: id }
}

function tagEdges(graph) {
  return new Set(
    graph.links.filter((l) => l.type === 'tag').map((l) => `${l.source}->${l.target}`),
  )
}

/**
 * 参考实现：旧算法（按标签枚举全部成员对，累计 shared，≥2 才连边）。
 * 语义定义就是它——新算法必须产出**完全相同**的边集合。
 */
function referenceTagEdges(entries) {
  const tagIndex = new Map()
  for (const e of entries) {
    if (e.layer === 'pending') continue
    for (const t of e.tags) {
      const list = tagIndex.get(t)
      if (list) list.push(e.id)
      else tagIndex.set(t, [e.id])
    }
  }
  const pairShared = new Map()
  for (const members of tagIndex.values()) {
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const a = members[i]
        const b = members[j]
        const key = a < b ? `${a}->${b}` : `${b}->${a}`
        pairShared.set(key, (pairShared.get(key) ?? 0) + 1)
      }
    }
  }
  const edges = new Set()
  for (const [key, shared] of pairShared) if (shared >= 2) edges.add(key)
  return edges
}

// ── 语义等价（"不丢边"的硬保证）──────────────────────────────

test('tag 边：随机稀疏数据上与旧算法**边集合完全一致**（不丢边也不多边）', () => {
  // 固定种子的伪随机，保证可复现
  let seed = 20260920
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  const pool = Array.from({ length: 24 }, (_, i) => `t${i}`)

  for (let round = 0; round < 20; round++) {
    const entries = []
    for (let i = 0; i < 60; i++) {
      const n = Math.floor(rand() * 5)
      const tags = new Set()
      for (let k = 0; k < n; k++) tags.add(pool[Math.floor(rand() * pool.length)])
      entries.push(entry(`e${i}`, [...tags]))
    }
    assert.deepEqual(
      tagEdges(graphOf(entries)),
      referenceTagEdges(entries),
      `第 ${round} 轮随机数据上不一致`,
    )
  }
})

test('tag 边：共享 3 个标签的条目对仍然连边（计数语义没被改坏）', () => {
  const entries = [
    entry('a', ['x', 'y', 'z']),
    entry('b', ['x', 'y', 'z']),
    entry('c', ['x', 'w']),
  ]
  // a-b 共享 3 个 → 连；a-c 只共享 x → 不连；b-c 只共享 x → 不连
  assert.deepEqual(tagEdges(graphOf(entries)), new Set(['a->b']))
  assert.deepEqual(tagEdges(graphOf(entries)), referenceTagEdges(entries))
})

test('tag 边：pending 层不进图（候选不参与钩稽）', () => {
  const entries = [entry('a', ['x', 'y']), entry('p1', ['x', 'y'], 'pending')]
  assert.equal(tagEdges(graphOf(entries)).size, 0)
})

test('跨类型去重：tag 关系被 group 遮盖 ≠ 丢边（同一节点对只留优先级最高的边）', () => {
  const entries = [entry('a', ['x', 'y']), entry('b', ['x', 'y'])]
  const graph = graphOf(entries, { archive_index: { g: ['a', 'b'] } })
  const same = graph.links.filter((l) => l.source === 'a' && l.target === 'b')
  assert.equal(same.length, 1, '同一节点对只保留一条边')
  assert.equal(same[0].type, 'group', '保留优先级更高的类型（hot > group > tag）')
  // 关键：关系本身仍在图里 ——「a 与 b 有关」没有被丢掉，只是类型不是 tag。
  // 判"是否丢边"必须看**全部边**，只比 tag 类型会产生假阳性（真实数据回归时踩过一次）。
})

// ── 性能：旧算法在这里会白枚举 50 万对 ──────────────────────

test('tag 边：1000 条共享同一标签时不再付平方代价（旧算法此处 542ms）', () => {
  const entries = []
  for (let i = 0; i < 1000; i++) entries.push(entry(`e${i}`, ['hot', `own${i}`]))

  const started = process.hrtime.bigint()
  const graph = graphOf(entries)
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6

  // 单标签不可能产生「共享 ≥2」→ 应零 tag 边，且远快于验收线 20ms
  assert.equal(tagEdges(graph).size, 0)
  assert.ok(elapsedMs < 20, `1000 条耗时 ${elapsedMs.toFixed(1)}ms，超过 20ms 验收线`)
  assert.equal(graph.limited, undefined, '这种数据不该触发任何上限')
})

test('tag 边：稠密数据产出真实边并触发防爆上限（如实上报，不静默）', () => {
  const entries = []
  for (let i = 0; i < 700; i++) entries.push(entry(`e${i}`, ['a', 'b']))
  const graph = graphOf(entries)
  // 700 条两两共享 a、b → C(700,2) = 244,650 远超上限（现为 5 万，2026-09-20 由 20 万下调）
  assert.ok(graph.links.length <= 50_000, '边数不得超过防爆上限')
  assert.ok(Array.isArray(graph.limited) && graph.limited.length > 0, '触顶必须如实上报 limited')
  assert.match(graph.limited.join(' '), /防爆上限/)
})

// ── group 边兜底（防 OOM，不丢边的例外，如实上报）────────────

test('group 边：超成员上限时跳过展开并如实上报（防 OOM 兜底保留）', () => {
  const entries = [entry('e0', []), entry('e1', [])]
  const big = Array.from({ length: 1001 }, (_, i) => `g${i}`)
  const graph = graphOf(
    [...entries, ...big.map((id) => entry(id, []))],
    { archive_index: { huge: big } },
  )
  assert.ok(Array.isArray(graph.limited) && graph.limited.some((s) => s.includes('huge')))
  assert.equal(graph.links.filter((l) => l.type === 'group').length, 0)
})

test('group 边：成员数在上限内时正常展开', () => {
  const graph = graphOf([entry('a', []), entry('b', []), entry('c', [])], {
    archive_index: { g1: ['a', 'b', 'c'] },
  })
  assert.equal(graph.links.filter((l) => l.type === 'group').length, 3) // C(3,2)
  assert.equal(graph.limited, undefined)
})
