import fs from 'node:fs'
import path from 'node:path'
import { loadLib, makeContainer, readIndex, readFileSafe, cleanup } from './helper.mjs'
const { MemoryContainer, MemoryWriter } = await loadLib()

function show(label, root) {
  const fm = (p) => {
    const t = readFileSafe(p)
    if (t === null) return '(文件不存在)'
    return t.split('\n').slice(1, 14).join(' | ')
  }
  const idx = readIndex(root)
  const meta = idx.entries.find((e) => e.id === 'p01')
  console.log(`--- ${label} ---`)
  console.log('  index.json 里 p01:', JSON.stringify(meta))
  console.log('  pending/p01 文件 frontmatter:', fm(path.join(root, 'pending', 'p01_候选.md')))
  console.log('  longterm/ 目录内容:', fs.existsSync(path.join(root, 'longterm')) ? fs.readdirSync(path.join(root, 'longterm')) : '(目录不存在)')
  try {
    const fresh = new MemoryContainer(root)
    fresh.load()
    console.log('  重启全档加载: 通过')
  } catch (e) { console.log('  重启全档加载: ❌ 抛错 ->', e.message) }
}

console.log('=== P2-A: 目标层目录不存在（v0.5 容器没有 longterm/）→ rename ENOENT ===')
{
  const { root } = makeContainer({
    entries: [
      { id: 'h01', layer: 'hot', title: '锚点', content: '锚点正文' },
      { id: 'p01', layer: 'pending', title: '候选', content: '候选正文', memory_type: 'opinion' },
    ],
    hotOrder: ['h01'],
  })
  const c = new MemoryContainer(root); c.load()
  const w = new MemoryWriter(c, { useWriteLock: false })
  try { w.confirm('p01'); console.log('confirm 成功（意外）') } catch (e) { console.log('confirm 抛错（预期）:', e.message) }
  show('P2-A 结果', root)
  cleanup(root)
}

console.log('\n=== P2-B: 目标层存在，但事务最后一步 saveIndex 失败（磁盘满/索引不可写）===')
{
  const { root } = makeContainer({
    entries: [
      { id: 'h01', layer: 'hot', title: '锚点', content: '锚点正文' },
      { id: 'l01', layer: 'longterm', title: '占位', content: '占位正文' },
      { id: 'p01', layer: 'pending', title: '候选', content: '候选正文', memory_type: 'opinion' },
    ],
    hotOrder: ['h01'],
  })
  const c = new MemoryContainer(root); c.load()
  const w = new MemoryWriter(c, { useWriteLock: false })
  c.saveIndex = () => { throw new Error('ENOSPC: 模拟保存索引失败') }
  try { w.confirm('p01'); console.log('confirm 成功（意外）') } catch (e) { console.log('confirm 抛错（预期）:', e.message) }
  show('P2-B 结果', root)
  console.log('  ⚠️ 内容是否还在？longterm 里那个文件的正文:',
    JSON.stringify(readFileSafe(path.join(root, 'longterm', 'p01_候选.md'))?.split('\n').slice(-3).join('')))
  cleanup(root)
}
