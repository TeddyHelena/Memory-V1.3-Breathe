import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter } from '../lib/writer.js'
import { computeChecksum, verifyChecksum } from '../lib/checksum.js'

/**
 * 墓碑不许留下**原文的指纹**。
 *
 * 背景（2026-10-09 · 安全审稿，V1.3-A 引入的隐私回归）：
 *   `checksum` 是正文的 `sha256[:16]`。字段注册表对它的规则写着
 *   「**写侧每次内容变更都要重算**」，但 `forget`/`discard` 走的是 writer 的
 *   **私有写路径**（`writeEntryFile`）——它把正文换成墓碑体、把 summary/title 抹掉，
 *   却**把原文的 checksum 原样带过去**。
 *   ⇒ 删掉正文之后，任何人拿一段文字算 hash 一比对，就能验证
 *     「这段文字当初是否存在于这条记忆里」——**隐私删除成了"删内容、留指纹"**。
 *
 * 判据（两条一起才算过）：
 *   ① **完整性**：墓碑写完后，`verifyChecksum(文件) === 'ok'`（校验和描述的是**墓碑体**）；
 *   ② **无指纹**：`computeChecksum(原文) !== 墓碑里的 checksum`（原文不可被反查）。
 * ②是这条测试的**牙齿** —— 只验①的话，"不重算"在多数情况下也能碰巧通过。
 */

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-tomb-'))
  fs.mkdirSync(path.join(root, 'longterm'))
  const secret = '这条正文里有一个不该被反查的电话：13800138000' + 'A'.repeat(200)
  const fm = [
    '---', 'id: l01', 'layer: longterm', 'title: 待删除样本',
    'source: probe', 'source_session: probe', 'source_message: probe-msg',
    'created_at: 2026-09-15T00:00:00.000Z', 'scope: global', 'tags: [probe]',
    'priority: 60', 'updated: 2026-09-15', 'checksum: ""',
    'summary: 待删除样本摘要', 'status: active', '---', '', secret, '',
  ].join('\n')
  fs.writeFileSync(path.join(root, 'longterm', 'l01_待删除样本.md'), fm)
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/12', version: 12, hot_order: [],
    entries: [{ id: 'l01', layer: 'longterm', title: '待删除样本', file: 'longterm/l01_待删除样本.md', tags: ['probe'], priority: 60, status: 'active', scope: 'global', summary: '待删除样本摘要' }],
    archive_index: {}, longterm_tags: {},
  }, null, 2))
  return { root, secret }
}

test('墓碑：正文被抹掉后，不许留下原文的指纹', () => {
  const { root, secret } = fixture()
  const c = new MemoryContainer(root)
  c.load()
  const w = new MemoryWriter(c, { operator: 'probe' })
  const before = c.readEntry('l01')
  assert.ok(before, '样本应能读出')
  const originalHash = computeChecksum(before.content)

  w.forget('l01', { reason: '安全测试', source_session: 'probe-s', source_message: 'probe-m' })

  const raw = fs.readFileSync(path.join(root, 'longterm', 'l01_待删除样本.md'), 'utf8')
  const m = raw.match(/^checksum:\s*(.*)$/m)
  const stored = (m?.[1] ?? '').trim().replace(/^['"]|['"]$/g, '')
  const body = raw.split('---').slice(2).join('---').trim()

  // ① 完整性：校验和必须描述墓碑体本身
  assert.equal(verifyChecksum(stored, body), 'ok', `墓碑的 checksum 与实际正文对不上：${stored}`)
  // ② 无指纹：原文不可被反查（这条是牙齿）
  assert.notEqual(stored, originalHash, '墓碑里留着原文的校验和 —— 删了正文却留下了指纹')
  assert.ok(!body.includes('13800138000'), '墓碑正文里还留着原文内容')
})

test('阳性对照：正常写入时校验和必须等于正文哈希（别把这条测试写成永远绿）', () => {
  const { root } = fixture()
  const c = new MemoryContainer(root)
  c.load()
  const w = new MemoryWriter(c, { operator: 'probe' })
  w.remember({
    layer: 'longterm', title: '新写入样本', content: '正文内容-阳性对照', memory_type: 'world',
    source_session: 'probe-s', source_message: 'probe-m',
  })
  // 文件名由 title 派生，别猜：直接从索引里取它登记的 file（索引才是权威）
  const created = c.getIndex().entries.find((e) => e.id !== 'l01')
  assert.ok(created?.file, `新条目应进索引，实际 ${JSON.stringify(c.getIndex().entries.map((e) => e.id))}`)
  const raw = fs.readFileSync(path.join(root, created.file), 'utf8')
  const stored = (raw.match(/^checksum:\s*(.*)$/m)?.[1] ?? '').trim().replace(/^['"]|['"]$/g, '')
  const body = raw.split('---').slice(2).join('---').trim()
  assert.equal(verifyChecksum(stored, body), 'ok', '新建条目的校验和必须可验')
})
