import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter } from '../lib/writer.js'

/** 层迁移（relocate）：生命周期审稿点名的缺口 —— hot↔longterm↔archive 三向没有迁移函数。
 *  判据：① 层真的换了（文件 + 文件头 + 索引三处一致）；② 迁出 hot 层时 hot_order 同步剔除；
 *        ③ 阳性对照：不该动的不动（内容/状态/checksum 原样）；④ 拒绝非法目标（pending）。 */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-reloc-'))
  for (const l of ['hot', 'longterm', 'archive']) fs.mkdirSync(path.join(root, l), { recursive: true })
  const body = '正文内容-迁移样本'
  const fm = ['---','id: h10','layer: hot','title: 待归档','source: probe','source_session: probe','source_message: m','created_at: 2026-09-15T00:00:00.000Z','scope: global','tags: [probe]','priority: 60','updated: 2026-09-15','checksum: ""','summary: 待归档','status: active','---','',body,''].join('\n')
  fs.writeFileSync(path.join(root, 'hot', 'h10_待归档.md'), fm)
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({ schema:'harness-memory-container/12', version:12, hot_order:['h10'],
    entries:[{id:'h10',layer:'hot',title:'待归档',file:'hot/h10_待归档.md',tags:['probe'],priority:60,status:'active',scope:'global',summary:'待归档'}], archive_index:{}, longterm_tags:{} }, null, 2))
  return root
}
test('① 迁移三处一致 + hot_order 同步剔除', () => {
  const root = fixture()
  const c = new MemoryContainer(root); c.load()
  const w = new MemoryWriter(c, { operator: 'probe' })
  const r = w.relocate('h10', 'archive', { operator: 'helena', reason: '掉线 6 周，按策展归档' })
  assert.equal(r.ok, true)
  const meta = c.entryMeta('h10')
  assert.equal(meta.layer, 'archive')
  assert.ok(meta.file.startsWith('archive/'), `文件应移进 archive/，实际 ${meta.file}`)
  assert.ok(fs.existsSync(path.join(root, meta.file)), '文件应当真的在 archive/ 里')
  assert.ok(!fs.existsSync(path.join(root, 'hot', 'h10_待归档.md')), '旧位置不该还留着')
  // ⛔ 按**解析后的语义**断言，别去测序列化格式：第一版我写 `/^layer: archive$/m` 就红了，
  //    因为序列化器对某些值会加引号（`layer: "archive"`）—— 那是格式，不是事实。
  //    重新 load 一次最硬：文件头与索引都被一致性校验读过一遍。
  const reloaded = new MemoryContainer(root); reloaded.load({ verify: true })
  assert.equal(reloaded.readEntry('h10').frontmatter.layer, 'archive', '文件头里的 layer 必须同步改（只改索引会撞一致性校验）')
  assert.deepEqual(c.getIndex().hot_order, [], '迁出 hot 层后必须从 hot_order 剔除')
})
test('② 阳性对照：内容/状态/校验和原样不动（迁移不是"重写条目"）', () => {
  const root = fixture()
  const c = new MemoryContainer(root); c.load()
  const before = c.readEntry('h10')
  new MemoryWriter(c, { operator: 'probe' }).relocate('h10', 'archive', { operator: 'probe' })
  const after = c.readEntry('h10')
  assert.equal(after.content, before.content, '正文不许被改')
  assert.equal(after.frontmatter.status, before.frontmatter.status, '状态不许被改（那是 confirm 的语义）')
  assert.equal(after.frontmatter.checksum, before.frontmatter.checksum, '校验和不该被重算（内容没变）')
  assert.equal(after.frontmatter.decay_type, before.frontmatter.decay_type, '衰减性质不该被重分类')
})
test('③ 拒绝非法目标与非法状态', () => {
  const root = fixture()
  const c = new MemoryContainer(root); c.load()
  const w = new MemoryWriter(c, { operator: 'probe' })
  assert.throws(() => w.relocate('h10', 'pending'), /不能迁移到 pending/)
  assert.throws(() => w.relocate('h10', 'hot'), /已在 hot 层/)
})

/**
 * ⑤ ⛔【F 投递权威表 · 2026-10-15】`hot_order` 的改动**必须活过重载**。
 *
 * 为什么单立这条：测试①只断言**内存里**的 `hot_order`（`c.getIndex().hot_order`），
 * **没断言重载后** —— 所以它在下面这个真 bug 存在时**照样是绿的**：
 *
 *   `container.appendHotOrder` / `removeFromHotOrder` 改了内存索引，**但漏了 `markHotOrderDirty()`**，
 *   而增量日志的写法是 `...(this.hotOrderDirty ? { hot_order: index.hot_order } : {})`
 *   ⇒ **名单改动进不了增量记录 ⇒ 重载时被旧快照的名单覆盖回来。**
 *
 * 实测后果（生产容器）：`l73` 在 10-14 被 `decay-sweep` 搬进 archive（走了 `relocate`，
 * 内存里也剔了名单），**但剔除没落盘** ⇒ 它至今仍挂"每轮必投"：
 * **衰减判它退场，名单说它每轮必投 —— 两个权威，名单赢。**
 */
test('⑤ ⛔ hot_order 的剔除必须活过重载（漏标脏 ⇒ 静默丢写）', () => {
  const root = fixture()
  const c = new MemoryContainer(root); c.load()
  const w = new MemoryWriter(c, { operator: 'probe' })
  w.relocate('h10', 'archive', { operator: 'helena', reason: 'F 判据：迁出 hot 必须剔名单且要落盘' })
  // （内存）旧判据：测试① 已经覆盖
  assert.deepEqual(c.getIndex().hot_order, [], '内存里迁出 hot ⇒ 剔名单')
  // ⭐ 新判据：**重载后仍在不在** —— 这条才管"落盘"
  const re = new MemoryContainer(root); re.load()
  assert.deepEqual(
    re.getIndex().hot_order,
    [],
    '⛔ 名单改动必须活过重载 —— 增量记录不带 hot_order 的话，这里会退回旧快照的 ["h10"]（l73 就是这么回来的）',
  )
})

test('⑥ ⛔ hot_order 的追加同样必须活过重载（同一个漏标脏）', () => {
  const root = fixture()
  const c = new MemoryContainer(root); c.load()
  const w = new MemoryWriter(c, { operator: 'probe' })
  // 追加一个已存在的条目（h10 已在名单里 ⇒ 换成先腾空再追加，确保是"真变化"）
  c.removeFromHotOrder('h10')
  c.appendHotOrder('h10')
  // 触发一次持久化（用一个会写索引的写操作；relocate 是最轻的）
  w.relocate('h10', 'archive', { operator: 'helena', reason: 'F 判据：为触发索引落盘' })
  const re = new MemoryContainer(root); re.load()
  assert.ok(
    !re.getIndex().hot_order.includes('h10'),
    '⛔ relocate 到 archive 之后的名单里不该有 h10（追加/剔除都要落盘）',
  )
})

// ══ 【欠账 #3 落地 · 口径 B】进出 hot ⇒ **必须显式 operator**（2026-10-15）════════════
test('⭐ #3 口径 B：进出 hot 是「改变可投递性」⇒ **不给 operator 必须被拒**（人工才许动）', () => {
  const root = fixture()
  const c = new MemoryContainer(root); c.load()
  const w = new MemoryWriter(c, { operator: 'probe' })   // ⚠️ 构造里给的默认 operator **不算数**
  // ① 迁出 hot、⛔ 不给**逐次** operator ⇒ **必须拒**（否则"谁点的"没人知道）
  assert.throws(
    () => w.relocate('h10', 'archive', { reason: '企图拿构造里的默认 operator 混过去' }),
    /必须显式给出 operator/,
  )
  // ② 给了 ⇒ **必须放行**（口径 B 不是"禁止迁徙"，是"必须说清是谁"）
  const ok = w.relocate('h10', 'archive', { operator: 'helena', reason: '人工策展归档' })
  assert.equal(ok.ok, true, '给了 operator ⇒ 必须放行')
})
