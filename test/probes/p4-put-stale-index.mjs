import fs from 'node:fs'
import path from 'node:path'
import { loadLib, makeContainer, readIndex, cleanup } from './helper.mjs'
const { MemoryContainer } = await loadLib()

console.log('=== P4: 设置页 PUT 走 updateEntryAndSaveIndex（无锁、不重读索引）→ 静默回滚别人的索引改动 ===')
const { root } = makeContainer({
  entries: [
    { id: 'h01', layer: 'hot', title: '锚点', content: '锚点正文' },
    { id: 'l01', layer: 'longterm', title: '旧标题', content: '正文', tags: ['甲'] },
    { id: 'p01', layer: 'pending', title: '候选', content: '候选正文' },
  ],
  hotOrder: ['h01'],
})

// ① 插件启动：内存里握着这份索引
const plugin = new MemoryContainer(root)
plugin.load()
console.log('插件启动时索引条目:', plugin.getIndex().entries.map((e) => e.id).join(','))

// ② 另一个写入通道（CLI / 另一个实例）改容器：丢弃 p01 + 新增 l02
const idx = readIndex(root)
idx.entries = idx.entries.filter((e) => e.id !== 'p01')
idx.hot_order = ['h01']
// 新条目 l02（CLI 写的）
fs.writeFileSync(path.join(root, 'longterm', 'l02_CLI写入.md'),
  '---\nid: l02\nlayer: longterm\ntitle: CLI写入\ntags: [乙]\npriority: 60\nupdated: 2026-09-15\nsummary: CLI写入\nstatus: active\n---\n\nCLI 刚写的正文\n')
idx.entries.push({ id: 'l02', layer: 'longterm', title: 'CLI写入', file: 'longterm/l02_CLI写入.md', tags: ['乙'], priority: 60, updated: '2026-09-15', summary: 'CLI写入', status: 'active' })
fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(idx, null, 2) + '\n')
fs.unlinkSync(path.join(root, 'pending', 'p01_候选.md'))
console.log('外部改动后索引条目:', readIndex(root).entries.map((e) => e.id).join(','))

// ③ 设置页用户改标题（api.ts:344 → container.updateEntryAndSaveIndex）
const ok = plugin.updateEntryAndSaveIndex('l01', { title: '新标题' })
console.log('PUT 返回:', ok)
const after = readIndex(root)
console.log('PUT 之后索引条目:', after.entries.map((e) => e.id).join(','))
console.log('  p01 回来了吗:', after.entries.some((e) => e.id === 'p01'))
console.log('  CLI 写的 l02 还在索引里吗:', after.entries.some((e) => e.id === 'l02'),
  '（文件仍在磁盘:', fs.existsSync(path.join(root, 'longterm', 'l02_CLI写入.md')), '）')

// ④ 重启
try {
  new MemoryContainer(root).load()
  console.log('重启全档加载: 通过')
} catch (e) { console.log('重启全档加载: ❌ 抛错 ->', e.message) }
cleanup(root)
