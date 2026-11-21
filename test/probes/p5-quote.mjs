import { loadLib } from './helper.mjs'
const { MemoryContainer, MemoryWriter } = await loadLib()
const { SessionBuffer, findQuote } = await import(new URL('../../lib/session-buffer.js', import.meta.url).href)

console.log('=== P5: findQuote 最坏路径计时（30 条 × 2000 字，内容与任何原话都不重叠）===')
const buf = new SessionBuffer()
const filler = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥'.repeat(100) // 2200 字
for (let i = 0; i < 30; i++) buf.record('sess', i, filler.slice(0, 2000))
const msgs = buf.recent('sess')
console.log('缓冲条数:', msgs.length, '每条约', msgs[0].text.length, '字')

// ① 内容与原话完全无关（最坏：所有窗口都要试一遍）
const unrelated = '零一二三四五六七八九上下左右前后东西南北中' .repeat(60).slice(0, 2000)
let t = Date.now()
const hit = findQuote(unrelated, msgs, 6)
console.log('①  不重叠（2000 字）: 耗时', Date.now() - t, 'ms  hit =', hit)

// ② 命中的情况（正常路径）
t = Date.now()
const hit2 = findQuote(filler.slice(0, 2000), msgs, 6)
console.log('②  完全命中: 耗时', Date.now() - t, 'ms  hit =', Boolean(hit2))

// ③ 只在最后一条消息里命中（前面的消息全走最坏路径）
const msgs2 = [...msgs]
msgs2.push({ seq: 99, text: unrelated, at: Date.now() })
t = Date.now()
const hit3 = findQuote(unrelated, buf.recent('sess').concat([{ seq: 99, text: unrelated, at: 0 }]), 6)
console.log('③  30 条不命中 + 第 31 条命中: 耗时', Date.now() - t, 'ms')
