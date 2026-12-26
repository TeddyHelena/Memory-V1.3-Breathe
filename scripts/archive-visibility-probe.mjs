#!/usr/bin/env node
/**
 * 归档可见性离线标定（只读容器副本，不写任何文件）。
 *
 * 用法：node scripts/archive-visibility-probe.mjs <container-copy> [probeCount]
 *
 * 取 archive 活跃条目中 priority 最高（并列按 id）的 N 条，用其标题作强匹配探针：
 *   - 归档命中在 topK=5 中找得回几条；
 *   - 相对不降权（系数1.0）时长期层 top5 里被归档挤出去几条（看竞争面）；
 *   - 长期层自身相对顺序是否被改变（数学上系数不改变同层相对序，这里作回归断言）。
 */
import { MemoryContainer } from '../lib/container.js'
import { searchLongterm } from '../lib/search.js'

const root = process.argv[2]
if (!root) { console.error('用法：node scripts/archive-visibility-probe.mjs <container-copy> [probeCount]'); process.exit(2) }
const count = Math.max(1, Number(process.argv[3] ?? 12))
const container = new MemoryContainer(root)
container.load({ verify: false })
const index = container.getIndex()
const archive = index.entries
  .filter((e) => e.layer === 'archive' && (e.status === undefined || e.status === 'active'))
  .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || String(a.id).localeCompare(String(b.id)))
  .slice(0, count)
const TOPK = 5
const probes = archive.map((entry) => {
  const query = entry.title.replace(/^[#\s]+/g, '').trim()
  const longOnly = searchLongterm(container, query, { topK: 50, layerFilter: ['longterm'], archivePenalty: 1.0 })
  return { id: entry.id, query, longOnly, originalTop5: longOnly.slice(0, TOPK).map((h) => h.id) }
})

console.log(`容器 ${root}`)
console.log(`探针=${probes.length}（archive 活跃 ${index.entries.filter((e) => e.layer === 'archive' && (e.status === undefined || e.status === 'active')).length} 条里 priority 最高的） topK=${TOPK}`)
console.log('coeff | archive探针找回 | 长期层top5被挤出条次(合计) | 长期层相对顺序改变')
const coefficients = [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 1.0]
for (const coeff of coefficients) {
  let found = 0
  let displaced = 0
  let relativeChanged = 0
  const details = []
  for (const p of probes) {
    const hits = searchLongterm(container, p.query, { topK: TOPK, layerFilter: ['longterm', 'archive'], archivePenalty: coeff })
    const rank = hits.findIndex((h) => h.id === p.id && h.layer === 'archive') + 1
    if (rank >= 1) found++
    const topLong = hits.filter((h) => h.layer === 'longterm').slice(0, TOPK).map((h) => h.id)
    displaced += p.originalTop5.filter((id) => !topLong.includes(id)).length
    const expectedOrder = p.originalTop5.filter((id) => topLong.includes(id))
    if (topLong.join(',') !== expectedOrder.join(',')) relativeChanged++
    details.push({ id: p.id, rank: rank || null, top: hits.map((h) => (h.layer === 'archive' ? 'A:' : 'L:') + h.id) })
  }
  console.log(`${String(coeff).padEnd(5)} | ${String(found).padStart(2)}/${probes.length}            | ${String(displaced).padStart(4)}                     | ${relativeChanged}`)
  if (coeff === 0.25) {
    console.log('  coeff=0.25 明细（rank=归档探针名次；A:=归档 L:=长期）：')
    for (const d of details) console.log(`   ${d.id.padEnd(5)} rank=${d.rank === null ? '-' : d.rank}  ${d.top.join(' ')}`)
  }
}
