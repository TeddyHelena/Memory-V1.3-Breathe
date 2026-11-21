import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'

/**
 * 索引里不许留**文件独有字段**，尤其是 `checksum`（正文哈希 = 内容指纹）。
 *
 * 背景（2026-10-09 · 安全审稿）：
 *   真身索引里 **70 条带着历史 `v2:`/`v3:` 校验和，其中 8 条已是墓碑**。
 *   `index.json` 是设置页/API 读的那份文件 ⇒ **删了正文，指纹还躺在索引里**：
 *   拿一段文字算 hash 一比对，就能验证「它当初是否在这条记忆里」。
 *   而且 `checksum` 在契约里是 file-only ⇒ **漂移判据不看它** ⇒ 这份副本永不被审计、只会自我复制。
 *
 * 判据（缺一不可）：
 *   ① 残留必须在 `load → saveIndex` 之后从索引里消失；
 *   ② **阳性对照**：条目**文件**里的 `checksum` 必须还在（修的是"索引里的副本"，
 *      不是"把完整性机制删掉"—— ②不过就说明我把机制一起砍了）。
 */

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-fileonly-'))
  fs.mkdirSync(path.join(root, 'longterm'))
  const body = '正文内容-' + 'B'.repeat(50)
  // 文件的 checksum 是**真值**（v4: 现行格式）
  const realChecksum = 'v4:deadbeefdeadbeef'
  const fm = [
    '---', 'id: l01', 'layer: longterm', 'title: 样本', 'source: probe',
    'source_session: probe', 'source_message: probe-msg',
    'created_at: 2026-09-15T00:00:00.000Z', 'scope: global', 'tags: [probe]',
    'priority: 60', 'updated: 2026-09-15', `checksum: ${realChecksum}`,
    'summary: 样本', 'status: active', '---', '', body, '',
  ].join('\n')
  fs.writeFileSync(path.join(root, 'longterm', 'l01_样本.md'), fm)
  // 第二条：墓碑样本（索引里有校验和残留，它的文件也必须存在——容器会校验文件↔索引对账）
  const fm2 = fm.replace('id: l01', 'id: l02').replace('title: 样本', 'title: 墓碑样本')
    .replace('checksum: v4:deadbeefdeadbeef', 'checksum: v3:93102fc368d397ed1d838010e85')
    .replace('status: active', 'status: expired')
  fs.writeFileSync(path.join(root, 'longterm', 'l02_墓碑样本.md'), fm2)
  // 索引里塞**历史残留**（模拟真身：旧格式 + 已废弃条目）
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/12', version: 12, hot_order: [],
    entries: [
      { id: 'l01', layer: 'longterm', title: '样本', file: 'longterm/l01_样本.md', tags: ['probe'], priority: 60, status: 'active', scope: 'global', summary: '样本', checksum: 'v2:76c277c42e8e229ac30deeeac67', created_at: '2026-09-15T00:00:00.000Z', source_session: 'probe-s', source_message: 'probe-m' },
      { id: 'l02', layer: 'longterm', title: '墓碑样本', file: 'longterm/l02_墓碑样本.md', tags: [], priority: 60, status: 'expired', scope: 'global', summary: '（已删除）', checksum: 'v3:93102fc368d397ed1d838010e85' },
    ],
    archive_index: {}, longterm_tags: {},
  }, null, 2))
  return { root, realChecksum }
}

test('① 索引里的 checksum 残留：load + saveIndex 之后必须消失', () => {
  const { root } = fixture()
  const c = new MemoryContainer(root)
  c.load()
  assert.equal(c.getIndex().entries.filter((e) => 'checksum' in e).length, 0, 'load 之后内存索引里就不该有 checksum')
  // 2026-10-10 起另外三个 file-only 字段（契约漂移）也一并清
  for (const f of ['created_at', 'source_session', 'source_message']) {
    assert.ok(!(f in (c.getIndex().entries[0] ?? {})), `索引里不该有 ${f}（它是 file-only，而写路径读的是文件）`)
  }
  c.saveIndex()
  const after = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8'))
  const left = after.entries.filter((e) => ['checksum', 'created_at', 'source_session', 'source_message'].some((f) => f in e)).map((e) => e.id)
  assert.deepEqual(left, [], `落盘后索引里仍有 checksum：${left.join(',')}（这就是"删了正文留指纹"）`)
})

test('② 阳性对照：条目**文件**里的 checksum 必须还在（别把机制一起砍掉）', () => {
  const { root, realChecksum } = fixture()
  const c = new MemoryContainer(root)
  c.load()
  c.saveIndex()
  const raw = fs.readFileSync(path.join(root, 'longterm', 'l01_样本.md'), 'utf8')
  assert.ok(raw.includes(realChecksum), '文件里的校验和被误删了 —— 那会把完整性机制一起砍掉')
})
