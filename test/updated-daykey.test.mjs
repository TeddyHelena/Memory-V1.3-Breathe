import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'
import { dayKey, setDayTimeZone } from '../lib/day-boundary.js'

/**
 * 「一天」只有一个定义 —— 收口 Lite ⑤ 最后一个可收的红项（2026-10-16 · Teddy 拍）。
 *
 * ## 病（Lite 0.15 盘点出来的）
 * `day-boundary.dayKey` 是「一天」的**唯一权威**（11 处调用），但 `container.updateEntry`
 * 写 `updated` 用的是 **UTC 切片**（`new Date().toISOString().slice(0, 10)`）
 * ⇒ 仓里还剩**第二个"日"的定义**，与用户的"今天"**错开 8 小时**（Asia/Shanghai）。
 * 实测后果：当地 00:00–08:00 之间写 `updated`，落的是**昨天**的日期。
 *
 * ## 口径（Teddy 2026-10-16 拍：「`updated` 只做元数据，不参与决策」）
 * · 它是**展示面**（面板显示"更新日期"）+ **索引指纹**（`id|file|updated` 变化 ⇒ 清缓存）；
 * · ⛔ 不参与任何业务决策（过期 / 陈旧 / 衰减判定都吃 `last_accessed` / `valid_to`，不吃它）。
 * ⇒ 所以本条的判据**只钉一件事：写出来的"今天"必须是用户当地的今天**（与 `dayKey` 同源）。
 *
 * ## 牙齿在哪（这条能红，是验过的）
 * ⛔ 不拿"UTC 切片"当期望值：取固定瞬间 **2026-10-17 00:30（Asia/Shanghai）= 16:30Z**，
 * 当地日 = `2026-10-17`、UTC 切片 = `2026-10-16` ⇒ **两者必然不同**（差 8 小时那段窗口）。
 * 修前 `updated` 落 `2026-10-16` ⇒ 红；修后落 `2026-10-17` ⇒ 绿。⛔ 不依赖"跑测试时恰好是几点"。
 */

/** 固定瞬间：上海当地 2026-10-17 00:30 = UTC 2026-10-16 16:30 */
const FIXED_MS = Date.parse('2026-10-17T00:30:00+08:00')
const LOCAL_DAY = '2026-10-17'   // 唯一权威应当给的答案
const UTC_SLICE = '2026-10-16'   // 旧实现会给的答案（= 病）

setDayTimeZone('Asia/Shanghai')

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-daykey-'))
  fs.mkdirSync(path.join(root, 'longterm'))
  const fm = [
    '---', 'id: l01', 'layer: longterm', 'title: 日界样本',
    'source: probe', 'source_session: probe', 'source_message: probe-msg',
    'created_at: 2026-09-15T00:00:00.000Z', 'scope: global', 'tags: [probe]',
    'priority: 60', 'updated: 2026-09-15', 'checksum: ""',
    'summary: 日界样本', 'status: active', '---', '', '正文', '',
  ].join('\n')
  fs.writeFileSync(path.join(root, 'longterm', 'l01_日界样本.md'), fm)
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/12', version: 12, hot_order: [],
    entries: [{ id: 'l01', layer: 'longterm', title: '日界样本', file: 'longterm/l01_日界样本.md', tags: ['probe'], priority: 60, status: 'active', scope: 'global', summary: '日界样本' }],
    archive_index: {}, longterm_tags: {},
  }, null, 2))
  return root
}

/** 从盘上读回 `updated`（⛔ 不读内存 —— 内存对不上盘就是本仓反复踩过的那个坑） */
function readUpdatedFromDisk(root) {
  const raw = fs.readFileSync(path.join(root, 'longterm', 'l01_日界样本.md'), 'utf8')
  const m = raw.match(/^updated:\s*(.*)$/m)
  assert.ok(m, '条目文件里必须有 updated 字段')
  return m[1].trim().replace(/^["']|["']$/g, '')
}

test('① 写路径的"今天"= 唯一权威 = 用户当地日（⛔ 不是 UTC 切片）', (t) => {
  // 阳性对照：先证明这条判据**在旧实现下必然是红的**（两个答案真的不同）
  assert.notEqual(LOCAL_DAY, UTC_SLICE, '【判据自检】当地日与 UTC 切片必须不同，否则这条测不出东西')
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_MS })
  try {
    // 这条断言同时钉住"权威给什么"——权威反水的话，先红在这儿，而不是红在容器里
    assert.equal(dayKey(), LOCAL_DAY, `唯一权威在固定瞬间应给 ${LOCAL_DAY}`)

    const root = fixture()
    const c = new MemoryContainer(root)
    c.load()
    assert.equal(c.updateEntry('l01', { status: 'active' }), true, '写入应当成功')

    const written = readUpdatedFromDisk(root)
    assert.notEqual(written, UTC_SLICE, '⛔ 落的是 UTC 切片 —— 仓里还有第二个"日"的定义（Lite 0.15 红项）')
    assert.equal(written, LOCAL_DAY, `写出来的"今天"必须是当地日 ${LOCAL_DAY}，实际 ${written}`)
  } finally {
    t.mock.timers.reset()
  }
})

test('② 幂等锚点与条目文件用同一个"今天"（⛔ 不许两份口径）', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_MS })
  try {
    const root = fixture()
    const c = new MemoryContainer(root)
    c.load()
    c.updateEntry('l01', { status: 'active' })
    const fromContainer = readUpdatedFromDisk(root)

    // 同瞬间、同权威的另一条路径（idem.today 是 dayKey 的直通）
    const idemModule = await import('../lib/idem.js')
    const fromIdem = idemModule.today()
    assert.equal(fromContainer, fromIdem, `两条写路径必须给同一个"今天"：容器=${fromContainer} idem=${fromIdem}`)
    // 阳性对照：两条都不是 UTC 切片（否则"一致地错"也能骗过上面那条）
    assert.notEqual(fromIdem, UTC_SLICE, '两条都错成 UTC 切片 ⇒ 一致但不对，同样是红')
  } finally {
    t.mock.timers.reset()
  }
})
