import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import test from 'node:test'

import { ChainStore } from '../lib/chains.js'
import { MemoryContainer } from '../lib/container.js'
import { buildExactUiHtml } from '../lib/ui-html.js'

function makeContainer(root) {
  writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: '', entry_count: 3,
    hot_order: ['h01'],
    entries: [
      { id: 'h01', layer: 'hot', file: 'h01.md', title: '人格锚点', tags: [], priority: 80, updated: '2026-11-14', summary: '' },
      { id: 'l01', layer: 'longterm', file: 'l01.md', title: '有会话的记忆', tags: ['Breathe', 'keep'], priority: 70, updated: '2026-11-14', summary: '' },
      { id: 'p01', layer: 'pending', file: 'pending/p01.md', title: '候选', tags: ['Breathe'], priority: 40, updated: '2026-11-14', summary: '' },
    ],
  }))
  writeFileSync(path.join(root, 'h01.md'), '---\nid: h01\nlayer: hot\ntitle: 人格锚点\ntags: []\npriority: 80\nupdated: 2026-11-14\nsummary: ""\n---\n\n正文\n')
  writeFileSync(path.join(root, 'l01.md'), '---\nid: l01\nlayer: longterm\ntitle: 有会话的记忆\ntags: [Breathe, keep]\npriority: 70\nupdated: 2026-11-14\nsource_session: session-1\nsummary: ""\n---\n\n正文\n')
  mkdirSync(path.join(root, 'pending'), { recursive: true })
  writeFileSync(path.join(root, 'pending', 'p01.md'), '---\nid: p01\nlayer: pending\ntitle: 候选\ntags: [Breathe]\npriority: 40\nupdated: 2026-11-14\nsource_session: session-1\nsummary: ""\n---\n\n正文\n')
  const container = new MemoryContainer(root)
  container.load()
  return container
}

function fakeSubjects() {
  return {
    list: () => [
      { id: 'sys-1', kind: 'system', name: 'MemoryV1.3', parent: null },
      { id: 'project-1', kind: 'project', name: 'Memory Core', parent: 'sys-1' },
      { id: 'conversation-1', kind: 'conversation', name: '一次对话', parent: 'project-1', session_id: 'session-1', last_activated: '2026-11-14' },
    ],
  }
}

function build(root, chainStore) {
  const container = makeContainer(root)
  return buildExactUiHtml({
    container,
    subjects: fakeSubjects(),
    ledger: {},
    token: 'ui-test-token',
    apiPrefix: '/api/memory',
    chainStore,
    allowEdit: true,
    chainUnavailableReason: chainStore ? '' : 'test registry error',
  })
}

test('chain UI loads registry through GET /chains and includes create, rename/delete and drawer selector (audit entries removed)', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'breathe-chains-ui-'))
  try {
    const html = build(root, new ChainStore(root))
    assert.match(html, /window\.__MEMORY_CHAINS__ = \{"available":true/)
    assert.match(html, /loadChains: async \(\) => .*\/chains\?ts=/)
    assert.match(html, /id="chain-create"/)
    assert.doesNotMatch(html, /id="chain-audit-all"/)
    assert.match(html, /data-chain-rename=/)
    assert.match(html, /data-chain-delete=/)
    assert.doesNotMatch(html, /data-chain-audit=/)
    assert.match(html, /id="d-chain"/)
    assert.match(html, /function applyChainSelectionToDraft/)
    assert.match(html, /if \(typeof applyChainSelectionToDraft === 'function'\) applyChainSelectionToDraft\(\);/)
    assert.match(html, /没有 source_session，保留在「史前\/未归」/)
    assert.match(html, /hot 与 pending 保持现有边界/)
    assert.match(html, /史前\/未归/)
    assert.doesNotMatch(html, /var PROJ_GROUPS\s*=/)
    const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).filter((s) => s.trim())
    assert.ok(scripts.length >= 5)
    for (let i = 0; i < scripts.length; i++) assert.doesNotThrow(() => new vm.Script(scripts[i], { filename: `chain-ui-${i + 1}.js` }))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('corrupt/unavailable registry hides chain grouping rather than using a second hard-coded registry', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'breathe-chains-ui-fallback-'))
  try {
    const html = build(root, undefined)
    assert.match(html, /"available":false/)
    assert.doesNotMatch(html, /legacy-vigil|LEGACY_CHAIN_VIEW/)
    assert.match(html, /不展示未经验证的链分组/)
    assert.match(html, /链 API 读取失败/)
    assert.match(html, /if\(registry\.available===false\)[\s\S]*链数据暂不可用/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
