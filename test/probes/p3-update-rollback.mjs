import fs from 'node:fs'
import path from 'node:path'
import { loadLib, makeContainer, readIndex, readFileSafe, cleanup } from './helper.mjs'
const { MemoryContainer, MemoryWriter, searchLongterm } = await loadLib()

console.log('=== P3: update 事务在 saveIndex 失败 → 旧条目文件被改成 superseded 但没回滚 ===')
const { root } = makeContainer({
  entries: [
    { id: 'h01', layer: 'hot', title: '锚点', content: '锚点正文' },
    { id: 'l01', layer: 'longterm', title: '待纠正', content: '旧版本正文内容', tags: ['甲'] },
  ],
  hotOrder: ['h01'],
})
const c = new MemoryContainer(root); c.load()
const w = new MemoryWriter(c, { useWriteLock: false })
c.saveIndex = () => { throw new Error('ENOSPC: 模拟保存索引失败') }
try { w.update('l01', { content: '新版本正文内容', reason: '纠正', source_session: 's1', source_message: 'm1' }) }
catch (e) { console.log('update 抛错（预期）:', e.message) }

const idx = readIndex(root)
console.log('index.json 里 l01:', JSON.stringify(idx.entries.find((e) => e.id === 'l01')))
console.log('磁盘 l01 文件头:', readFileSafe(path.join(root, 'l01' in {} ? '' : 'longterm', 'l01_待纠正.md')).split('\n').slice(1, 16).join(' | '))
console.log('longterm 目录:', fs.readdirSync(path.join(root, 'longterm')))

// 重启：全档加载会不会发现问题？
const fresh = new MemoryContainer(root); fresh.load()
console.log('重启全档加载: 通过（索引/文件状态字段不交叉校验）')
console.log('readEntry(l01).frontmatter.status =', fresh.readEntry('l01')?.frontmatter.status,
  ' superseded_by =', fresh.readEntry('l01')?.frontmatter.superseded_by)
const hits = searchLongterm(fresh, '旧版本正文内容', { topK: 5 })
console.log('检索「旧版本正文内容」命中:', JSON.stringify(hits.map(h => ({ id: h.id, state: h.temporal_state }))))
const hits2 = searchLongterm(fresh, '正文内容', { topK: 5 })
console.log('检索「正文内容」命中:', JSON.stringify(hits2.map(h => ({ id: h.id, state: h.temporal_state }))))
console.log('→ 记忆在 /list（读索引）里是 active，在检索里已被当成 superseded 消失')
cleanup(root)
