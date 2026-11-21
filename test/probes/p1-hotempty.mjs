import fs from 'node:fs'
import path from 'node:path'
import { loadLib, makeContainer, readIndex, cleanup } from './helper.mjs'
const { MemoryContainer, MemoryWriter } = await loadLib()

console.log('=== P1: hot_order 收缩到空 → 后续 load 直接失败 ===')
const { root } = makeContainer({
  entries: [
    { id: 'h01', layer: 'hot', title: '唯一常驻', content: '锚点正文' },
    { id: 'l01', layer: 'longterm', title: '普通条目', content: '普通正文' },
  ],
  hotOrder: ['h01'],
})
console.log('初始 index.json hot_order =', JSON.stringify(readIndex(root).hot_order))

const c = new MemoryContainer(root)
c.load()
const w = new MemoryWriter(c, { useWriteLock: false })
const out = w.forget('h01', { reason: '用户要求忘掉', source_session: 's1', source_message: 'm1' })
console.log('forget 成功:', JSON.stringify(out))
console.log('forget 后写入磁盘的 hot_order =', JSON.stringify(readIndex(root).hot_order))

// ① 同进程下一个写事务会怎样
try {
  const w2 = new MemoryWriter(c, { useWriteLock: false })
  w2.remember({ title: '新记忆', content: '新的内容', memory_type: 'world', source_session: 's1', source_message: 'm2' })
  console.log('② 后续 remember: 成功（意外）')
} catch (e) {
  console.log('② 后续 remember 抛错:', e.message)
}
// ② 新进程加载（=插件重启）
try {
  new MemoryContainer(root).load()
  console.log('③ 重启加载: 成功（意外）')
} catch (e) {
  console.log('③ 重启加载抛错:', e.message)
}
cleanup(root)
