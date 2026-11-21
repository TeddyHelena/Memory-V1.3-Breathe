import { loadLib, makeContainer, readIndex, cleanup } from './helper.mjs'
const { MemoryContainer, MemoryWriter } = await loadLib()

console.log('=== P1b: update 唯一常驻条目（有效期已过）→ hot_order 归零 → 容器写死 ===')
const { root } = makeContainer({
  entries: [
    { id: 'h01', layer: 'hot', title: '唯一常驻', content: '旧正文', tags: ['甲', '乙'], extraFm: { valid_to: '2020-01-01' } },
    { id: 'l01', layer: 'longterm', title: '普通条目', content: '普通正文' },
  ],
  hotOrder: ['h01'],
})
const c = new MemoryContainer(root)
c.load()
const w = new MemoryWriter(c, { useWriteLock: false })
const out = w.update('h01', { content: '改过的正文', reason: '纠正', source_session: 's1', source_message: 'm1' })
console.log('update 成功:', JSON.stringify(out.hot_order))
console.log('磁盘 hot_order =', JSON.stringify(readIndex(root).hot_order))
console.log('新条目 l02 状态 =', JSON.stringify(readIndex(root).entries.find(e => e.id === 'l02')))
try {
  new MemoryContainer(root).load()
  console.log('重启加载: 成功（意外）')
} catch (e) { console.log('重启加载抛错:', e.message) }
cleanup(root)
