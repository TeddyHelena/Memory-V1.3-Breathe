#!/usr/bin/env node
/**
 * v12-acceptance-probe.mjs —— V1.2 验收预演（在**生产容器的副本**上跑完整链路）
 *
 * 为什么需要它：①③ 的判据目前都只在"夹具容器"（几条假数据）上验过。
 * 真实容器有 80 条、有历史遗留字段、有 archive/pending 多层——夹具能过不代表它也能过。
 * 而线上验证要重启宿主（会断会话），所以先把能在副本上跑的部分**全部跑完**：
 *
 *   ① 容器体检：副本能通过 verify:true 加载（写入真源与索引一致）
 *   ② 装配链路：插件 apply() → 会话事件喂 query → context 段渲染出【本轮唤起】
 *   ③ 出口件：HTTP /selftest 能读到 data.route（近 N 次装配）与 data.contract
 *   ④ 写路径：新记忆落盘后 frontmatter 五字段齐备，**重启加载后仍在**（真源持久化）
 *   ⑤ 判重：同内容第二次写入不产生新条目
 *   ⑥ 转正重打标：候选 process → 正式 recent
 *
 * 纪律：**只读生产容器**（cp -a 到临时目录后所有写都发生在副本上），跑完删副本。
 * 用法：node test/probes/v12-acceptance-probe.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const SRC = '/Users/admin/Documents/Obsidian Vault/00_记忆系统/dsh-memory-container'
const LIB = path.join(import.meta.dirname, '..', '..', 'lib')

const results = []
const check = (name, fn) => {
  try {
    const detail = fn()
    results.push({ ok: true, name, detail })
    console.log(`  ✅ ${name}${detail ? ` —— ${detail}` : ''}`)
  } catch (error) {
    results.push({ ok: false, name, detail: String(error?.message ?? error) })
    console.log(`  ❌ ${name} —— ${String(error?.message ?? error)}`)
  }
}

// ── 副本 ────────────────────────────────────────────────────────
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-v12-accept-'))
const root = path.join(work, 'container')
execFileSync('cp', ['-a', SRC, root])
console.log(`副本: ${root}\n（生产容器只读，所有写入都发生在副本上）\n`)

const { MemoryContainer } = await import(path.join(LIB, 'container.js'))
const { MemoryWriter } = await import(path.join(LIB, 'writer.js'))
const { apply } = await import(path.join(LIB, 'index.js'))

// ── ① 容器体检 ──────────────────────────────────────────────────
console.log('① 容器体检')
check('副本以 verify:true 加载（文件与索引一致）', () => {
  const c = new MemoryContainer(root)
  c.load({ verify: true })
  return `${c.getIndex().entry_count} 条`
})

// ── ② 装配链路 + ③ 出口件 ───────────────────────────────────────
console.log('\n② 装配链路 / ③ 出口件')
const contexts = []
const listeners = []
const routes = []
const effects = []
const ctx = {
  logger: () => ({ info() {}, warn() {}, error() {} }),
  effect(cb) { effects.push(cb()); return () => {} },
  tools: { register() { return () => {} } },
  systemPrompt: { section() {}, context(e) { contexts.push(e) } },
  on(ev, h) { listeners.push({ ev, h }); return () => {} },
  webServer: { register(r) { routes.push(r); return () => {} } },
}
apply(ctx, {
  containerRoot: root, injectPersona: false, personaMode: 'full', voiceFile: '',
  searchTopK: 5, searchArchive: false, hotMaxChars: 16000,
  apiPrefix: '/api/memory', allowEdit: false, allowWrite: true,
  enableRoute: true, verifyUserQuote: true, apiToken: 'probe-token', apiTokenFile: '',
})

const QUERY = '9/2 那个窗口拖不动，最后到底是怎么修的？'
for (const { h } of listeners.filter((l) => l.ev === 'session/event')) {
  h({ id: 'probe-sess' }, { type: 'user/message', seq: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: QUERY }] } })
}

let rendered = ''
check('context 段渲染出【本轮唤起】', () => {
  const c = contexts.find((c) => c.name === 'memory-container:route')
  rendered = c.text()
  assert.match(rendered, /【本轮唤起】/, '装配没产出注入内容')
  return `${rendered.length} 字符`
})
check('注入内容与查询相关（l48 拖不动修复）', () => {
  assert.match(rendered, /l48/, '该想起的条目没进注入')
  return 'l48 命中'
})

const call = async (handler, url, headers = {}) => {
  const req = new EventEmitter()
  req.method = 'GET'; req.url = url
  req.headers = { host: '127.0.0.1:50999', 'x-memory-token': 'probe-token', ...headers }
  let status = 0
  let payload = ''
  handler(req, { writeHead: (c) => { status = c }, end: (v) => { payload = v ?? '' } })
  await new Promise((r) => setImmediate(r))
  return { status, body: payload ? JSON.parse(payload) : null }
}

const api = routes.find((r) => r.path === '/api/memory')
const selftest = await call(api.handler, '/api/memory/selftest')
let data = selftest.body?.data
check('/selftest 能读到 data.route 真值', () => {
  assert.equal(selftest.status, 200)
  assert.ok(data?.route, 'route 段缺失')
  assert.equal(data.route.window.rounds, 1)
  assert.equal(data.route.last.renderedChars, rendered.length, '仪表盘记的字符数与真实渲染不一致')
  return `注入 ${data.route.last.injected} 条，渲染 ${data.route.last.renderedChars} 字符`
})
check('/selftest 能读到 data.contract（契约自检）', () => {
  assert.ok(data?.contract, 'contract 段缺失')
  assert.equal(data.contract.problems.length, 0, `契约表有问题: ${JSON.stringify(data.contract.problems)}`)
  return `已登记 ${data.contract.declared} 段，0 违反`
})

// ── ④⑤⑥ 写路径 ─────────────────────────────────────────────────
console.log('\n④⑤⑥ 写路径（全部在副本上）')
const container = new MemoryContainer(root)
container.load({ verify: false })
const writer = new MemoryWriter(container, { operator: 'probe', allowPurge: false })
const uniq = `验收预演专用内容 ${Date.now()}`
const outcome = writer.remember({
  content: uniq, title: '验收预演-甲', memory_type: 'world',
  source_session: 'probe-sess', source_message: 'probe-msg-1',
})
check('remember 落盘：五字段进 frontmatter', () => {
  const raw = fs.readFileSync(path.join(root, container.entryMeta(outcome.id).file), 'utf-8')
  const fm = raw.split('---')[1] ?? ''
  for (const f of ['decay_type', 'last_accessed', 'access_count', 'lifecycle']) {
    assert.match(fm, new RegExp(`^${f}:`, 'm'), `文件里没有 ${f}`)
  }
  return `id=${outcome.id}`
})
check('重启加载后五字段仍在（真源持久化，不是只活在内存）', () => {
  const again = new MemoryContainer(root)
  again.load({ verify: true })
  const fm = again.readEntry(outcome.id)?.frontmatter
  assert.equal(fm.decay_type, 'recent')
  assert.ok(fm.last_accessed)
  assert.equal(fm.access_count, 0)
  return 'verify:true 通过'
})
check('判重：同内容第二次写入不新建', () => {
  const before = container.totalEntries()
  const second = writer.remember({
    content: uniq, title: '验收预演-乙', memory_type: 'world',
    source_session: 'probe-sess', source_message: 'probe-msg-2',
  })
  assert.equal(second.id, outcome.id, '应当命中原条目')
  assert.equal(container.totalEntries(), before, '不该新增条目')
  assert.equal(second.duplicate?.via, 'content')
  return `access_count → ${container.entryMeta(outcome.id).access_count}`
})
check('转正重打标：候选 process → 正式 recent', () => {
  const p = writer.propose({
    content: `验收预演的候选 ${Date.now()}`, title: '验收预演-候选', memory_type: 'opinion',
    source_session: 'probe-sess', source_message: 'probe-msg-3',
  })
  assert.equal(container.entryMeta(p.id).decay_type, 'process', '候选默认应是 process')
  writer.confirm(p.id)
  assert.equal(container.entryMeta(p.id).decay_type, 'recent', '转正后应重打标')
  return `id=${p.id}`
})
check('副本收尾：整份以 verify:true 再加载一次', () => {
  const final = new MemoryContainer(root)
  final.load({ verify: true })
  return `${final.getIndex().entry_count} 条`
})

// ── 收尾 ────────────────────────────────────────────────────────
for (const d of effects.reverse()) d?.()
fs.rmSync(work, { recursive: true, force: true })
const failed = results.filter((r) => !r.ok)
console.log(`\n${failed.length === 0 ? '★ 全部通过' : `✗ ${failed.length} 项失败`}（${results.length - failed.length}/${results.length}）`)
console.log('线上验证清单（重启宿主后跑）：')
console.log('  1) curl /api/memory/selftest | jq .data.route   —— 有真值')
console.log('  2) curl /api/memory/selftest | jq .data.contract —— problems 为空')
console.log('  3) 新写一条记忆，看它的 md 里有没有 decay_type / last_accessed / access_count')
process.exit(failed.length === 0 ? 0 : 1)
