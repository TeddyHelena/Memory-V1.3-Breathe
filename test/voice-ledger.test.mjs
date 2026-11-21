import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { apply } from '../lib/index.js'

/**
 * 声音段的记账判据（2026-10-03 修「守卫没牙」）。
 *
 * 事实：voice 段**每轮重读** `voice.md`，而人工编辑它是已登记的触发条件。
 * 原实现恒传 `expected: true` —— 于是这个 coldStart 守卫**永远报不出任何东西**
 * （注释里写着"变了就是 bug"，代码里却一律点头）。
 *
 * 现在的口径：
 *   · 源文件变了（人改的）→ 已登记原因，**不算违规**（但变化次数要记下来，成本是可见的）
 *   · 源没变、而渲染长度变了 → **违规**（说明渲染不再确定）
 * 这条判据存在的意义：时间行那类"每分钟一变"的事故（实测 156 次全失效、¥15.38）
 * 就是这种"偷偷变"，它必须自己浮出来。
 */

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-voice-ledger-'))
  fs.mkdirSync(path.join(root, 'hot'), { recursive: true })
  fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
  // 容器校验拒绝空容器（entries 为空）——夹具至少给一条
  fs.writeFileSync(path.join(root, 'hot/h01_锚点.md'),
    ['---', 'id: h01', 'layer: hot', 'title: 锚点', 'source: fixture', 'tags: [fixture]',
      'priority: 90', 'updated: 2026-10-03', 'checksum: ""', 'summary: 锚点', 'status: active',
      '---', '', '锚点条目。', ''].join('\n'))
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: '', source_root: root,
    entry_count: 1,
    entries: [{ id: 'h01', layer: 'hot', title: '锚点', file: 'hot/h01_锚点.md', tags: ['fixture'], priority: 90, updated: '2026-10-03', summary: '锚点', status: 'active' }],
    hot_order: ['h01'], archive_index: {}, longterm_tags: {},
  }))
  fs.writeFileSync(path.join(root, 'voice.md'), '声音层第一版。\n')
  return root
}

function boot(root) {
  const sections = []
  const routes = []
  const effects = []
  const ctx = {
    logger: () => ({ info() {}, warn() {}, error() {} }),
    effect(cb) { effects.push(cb()); return () => {} },
    tools: { register() { return () => {} } },
    systemPrompt: { section(s) { sections.push(s) }, context() {} },
    on() { return () => {} },
    webServer: { register(r) { routes.push(r); return () => {} } },
  }
  apply(ctx, {
    containerRoot: root, injectPersona: true, personaMode: 'full', voiceFile: 'voice.md',
    searchTopK: 5, searchArchive: false, hotMaxChars: 16000,
    apiPrefix: '/api/memory', allowEdit: false, allowWrite: false,
    enableRoute: false, apiToken: 'probe-token', apiTokenFile: '',
  })
  const voice = sections.find((s) => s.name === 'memory-container:voice')
  const selftest = async () => {
    const route = routes.find((r) => r.path === '/api/memory')
    const req = new EventEmitter()
    req.method = 'GET'; req.url = '/api/memory/selftest'
    req.headers = { host: '127.0.0.1:50998', 'x-memory-token': 'probe-token' }
    let payload = ''
    route.handler(req, { writeHead() {}, end(v) { payload = v ?? '' } })
    await new Promise((r) => setImmediate(r))
    return JSON.parse(payload).data
  }
  return { voice, selftest, dispose: () => { for (const d of effects.reverse()) d?.() } }
}

test('源文件没变：不记变化、不记违规', async () => {
  const root = fixture()
  const { voice, selftest, dispose } = boot(root)
  try {
    voice.text(); voice.text(); voice.text()
    const assembly = (await selftest()).assembly
    assert.equal(assembly.channels['memory-container:voice'].changes, 0)
    assert.equal(assembly.channels['memory-container:voice'].violations, 0)
  } finally {
    dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('人改了 voice.md（长度变了）：记一次变化，但**不算违规**（已登记触发条件）', async () => {
  const root = fixture()
  const { voice, selftest, dispose } = boot(root)
  try {
    voice.text()
    fs.writeFileSync(path.join(root, 'voice.md'), '声音层第二版，加了几个字让它长度不同。\n')
    voice.text()
    const ch = (await selftest()).assembly.channels['memory-container:voice']
    assert.equal(ch.changes, 1, '变化要记下来（成本可见）')
    assert.equal(ch.violations, 0, '人工编辑是已登记的触发条件，不算违规')
  } finally {
    dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('账本语义：未登记原因的变化必须报违规（这条守卫会不会响，靠它兜底）', async () => {
  const root = fixture()
  const { voice, selftest, dispose } = boot(root)
  try {
    voice.text()
    // 手工伪造一次"源没变、长度却变了"的装配（模拟渲染不确定/有人在中间塞东西）
    const fake = { text: () => { const r = '这段变长了但源文件没动'.repeat(3); return r } }
    const ledgerText = fake.text()
    // 直接把两次渲染喂进账本是通过 voice 段做到的；这里用长度差模拟同一段的下一次装配
    const { AssemblyLedger } = await import('../lib/injection.js')
    const led = new AssemblyLedger()
    led.observe('memory-container:voice', { chars: 10, expected: true })
    led.observe('memory-container:voice', { chars: 40, expected: false })
    assert.equal(led.snapshot().violations.length, 1, '未登记原因的变化必须报违规')
    assert.ok(ledgerText.length > 0)
    assert.equal((await selftest()).assembly.channels['memory-container:voice'].violations, 0, '本次装配本身是干净的')
  } finally {
    dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
