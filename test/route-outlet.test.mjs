import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { apply } from '../lib/index.js'

/**
 * V1.2 出口件 ① 的**端到端判据**：路由仪表盘真的能读到，且数字与装配事实一致。
 *
 * 为什么不能用单元测试代替：`route-dashboard.test.mjs` 只证明"聚合算得对"，
 * 证明不了"它真的接在出口上、记的是真的那一次装配"。
 * 这一条走完整链路：apply() → 会话事件喂 query → systemPrompt.context 装配 → HTTP /selftest。
 *
 * 判据（理想形态提案 §五-①）：
 *   ① `data.route` 存在且有真值（不是空壳）；
 *   ② `renderedChars` 等于**真实渲染出来的那串字符数**（宿主计费口径，不是估算）；
 *   ③ `last.picked` 的 id 必须**出现在本轮注入文本里** —— 仪表盘与事实不许对不上；
 *   ④ 没有 query 的装配记 `skipped='empty-query'`，不许记成"注入了 0 条"。
 */

const TOKEN = 'probe-token'
const HOST = '127.0.0.1:50761'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-route-outlet-'))
  fs.mkdirSync(path.join(root, 'hot'), { recursive: true })
  fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
  const write = (file, lines, body) =>
    fs.writeFileSync(path.join(root, file), `---\n${lines.join('\n')}\n---\n\n${body}\n`)

  write(
    'hot/h01_Helena身份核心.md',
    ['id: h01', 'layer: hot', 'title: Helena身份核心', 'tags: [记忆, 身份]', 'priority: 95',
      'updated: 2026-10-01', 'summary: 同行者不是助手', 'status: active'],
    '同行者，不是助手。',
  )
  write(
    'longterm/l01_记忆容器路由仪表盘.md',
    ['id: l01', 'layer: longterm', 'title: 记忆容器路由仪表盘', 'tags: [记忆, 路由]', 'priority: 80',
      'updated: 2026-10-01', 'summary: 出口件：把 RouteStats 变成可 curl 的事实', 'status: active'],
    '记忆 路由 仪表盘 出口 装配 事实',
  )
  write(
    'longterm/l02_无关条目.md',
    ['id: l02', 'layer: longterm', 'title: 无关条目', 'tags: [别的]', 'priority: 10',
      'updated: 2026-10-01', 'summary: 和查询无关', 'status: active'],
    '今天天气不错，与此无关。',
  )

  const metas = [
    { id: 'h01', layer: 'hot', file: 'hot/h01_Helena身份核心.md', title: 'Helena身份核心', tags: ['记忆', '身份'], priority: 95, updated: '2026-10-01', summary: '同行者不是助手', status: 'active' },
    { id: 'l01', layer: 'longterm', file: 'longterm/l01_记忆容器路由仪表盘.md', title: '记忆容器路由仪表盘', tags: ['记忆', '路由'], priority: 80, updated: '2026-10-01', summary: '出口件：把 RouteStats 变成可 curl 的事实', status: 'active' },
    { id: 'l02', layer: 'longterm', file: 'longterm/l02_无关条目.md', title: '无关条目', tags: ['别的'], priority: 10, updated: '2026-10-01', summary: '和查询无关', status: 'active' },
  ]
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: new Date().toISOString(),
    source_root: root, entry_count: metas.length, entries: metas,
    hot_order: ['h01'], archive_index: {}, longterm_tags: {},
  }, null, 2) + '\n')
  return { root }
}

/** 起一个插件实例，返回观察窗（captured 的 context 段、HTTP handler、事件监听） */
function boot(root, config = {}) {
  const contexts = []
  const sections = []
  const routes = []
  const listeners = []
  const effects = []
  const logs = { info: [], warn: [], error: [] }
  const ctx = {
    logger: () => Object.fromEntries(Object.keys(logs).map((level) => [level, (message) => logs[level].push(message)])),
    effect(callback) { effects.push(callback()); return () => {} },
    tools: { register() { return () => {} } },
    systemPrompt: {
      section(entry) { sections.push(entry) },
      context(entry) { contexts.push(entry) },
    },
    on(event, handler) { listeners.push({ event, handler }); return () => {} },
    webServer: { register(route) { routes.push(route); return () => {} } },
  }
  apply(ctx, {
    containerRoot: root,
    injectPersona: false,
    personaMode: 'full',
    voiceFile: '',
    searchTopK: 5,
    searchArchive: false,
    hotMaxChars: 16000,
    apiPrefix: '/api/memory',
    allowEdit: false,
    allowWrite: false,
    enableRoute: true,
    verifyUserQuote: true,
    apiToken: TOKEN,
    apiTokenFile: '',
    ...config,
  })
  const dispose = () => { for (const d of effects.reverse()) d?.() }
  return { contexts, routes, listeners, dispose, logs }
}

async function call(handler, url, headers = {}) {
  const req = new EventEmitter()
  req.method = 'GET'
  req.url = url
  req.headers = { host: HOST, ...headers }
  let status = 0
  let payload = ''
  handler(req, { writeHead(code) { status = code }, end(value) { payload = value ?? '' } })
  await new Promise((resolve) => setImmediate(resolve))
  return { status, body: payload ? JSON.parse(payload) : null }
}

const selftest = async (booted) => {
  const route = booted.routes.find((r) => r.path === '/api/memory')
  assert.ok(route, 'API 段未注册')
  return call(route.handler, '/api/memory/selftest', { 'x-memory-token': TOKEN })
}

/**
 * 喂一轮用户输入。
 * ⚠️ 必须**触发全部** session/event 监听者：宿主就是这么广播的，
 * 而"取上一轮用户输入当 query"那个监听者不是第一个注册的。
 * （第一版只调了第一个，导致 routeQuery 一直为空、路由记成 empty-query —— 测试自己的 bug。）
 */
const userTurn = (booted, text) => {
  const all = booted.listeners.filter((l) => l.event === 'session/event')
  assert.ok(all.length > 0, '插件未监听 session/event')
  for (const { handler } of all) {
    handler({ id: 'sess-probe' }, {
      type: 'user/message', seq: 1,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
    })
  }
}

test('出口件 ①：装配后 /selftest 能读到 route 真值，且与渲染事实一致', async () => {
  const { root } = fixture()
  const booted = boot(root)
  try {
    userTurn(booted, '记忆 路由 仪表盘 出口')

    const routeCtx = booted.contexts.find((c) => c.name === 'memory-container:route')
    assert.ok(routeCtx, '路由段未注册')
    const rendered = routeCtx.text({ session: { id: 'sess-probe' } })
    assert.match(rendered, /【本轮唤起】/)
    assert.match(rendered, /l01/, '夹具不成立：l01 应当被召回')

    const res = await selftest(booted)
    assert.equal(res.status, 200)
    const data = res.body.data

    // ① 段存在且有真值
    assert.ok(data.route, 'route 段缺失 —— 出口件没接上')
    assert.equal(data.route.window.rounds, 1)
    assert.equal(data.route.window.distinctQueries, 1)
    assert.equal(data.auto_promote.enabled, false)
    assert.deepEqual(data.auto_promote.quota, { cap: 3, used: 0, remaining: 3 })
    assert.equal(data.auto_promote.audit.error, null)
    assert.ok(data.route.aggregates.injected.total >= 1, '注入了内容，但仪表盘记成 0')

    // ② 字符数 = 真实渲染长度（宿主计费口径）
    assert.equal(data.route.last.renderedChars, rendered.length)
    assert.equal(data.route.series[0].renderedChars, rendered.length)

    // ③ id 对得上：仪表盘记的 picked 必须在注入文本里出现
    assert.ok(data.route.last.picked.length > 0)
    for (const p of data.route.last.picked) {
      assert.ok(rendered.includes(p.id), `仪表盘记了 ${p.id}，注入文本里却没有`)
    }
    assert.deepEqual(data.route.series[0].pickedIds, data.route.last.picked.map((p) => p.id))

    // ④ 原有段不被这次改动挤掉（回归）
    for (const key of ['product', 'assembly', 'dynamicBudget', 'compressor', 'voiceLayer']) {
      assert.ok(key in data, `${key} 段丢了`)
    }
  } finally {
    booted.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('出口件 ①：没有 query 的装配记 empty-query，不粉饰成"注入 0 条"', async () => {
  const { root } = fixture()
  const booted = boot(root)
  try {
    const routeCtx = booted.contexts.find((c) => c.name === 'memory-container:route')
    assert.equal(routeCtx.text({ session: { id: 'sess-probe' } }), '', '没有 query 就不该注入')

    const res = await selftest(booted)
    const data = res.body.data
    assert.equal(data.route.aggregates.skipped['empty-query'], 1)
    assert.equal(data.route.aggregates.injected.total, 0)
    assert.equal(data.route.aggregates.injected.avg, null, '被跳过的轮次不许被平均成 0')
    assert.equal(data.route.last.skipped, 'empty-query')
    assert.deepEqual(data.route.last.picked, [])
  } finally {
    booted.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('出口件 ①：同一轮多次装配不虚增轮数（queryKey 辨重）', async () => {
  const { root } = fixture()
  const booted = boot(root)
  try {
    userTurn(booted, '记忆 路由 仪表盘')
    const routeCtx = booted.contexts.find((c) => c.name === 'memory-container:route')
    routeCtx.text({ session: { id: 'sess-probe' } })
    routeCtx.text({ session: { id: 'sess-probe' } })
    routeCtx.text({ session: { id: 'sess-probe' } })

    const res = await selftest(booted)
    assert.equal(res.body.data.route.window.rounds, 3, '记的是 3 次装配')
    assert.equal(res.body.data.route.window.distinctQueries, 1, '但只有 1 轮')
  } finally {
    booted.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('窗口切换、缺失上下文和关闭重开均不借用其他会话的查询', () => {
  const { root } = fixture()
  const host = boot(root)
  try {
    const route = host.contexts.find(c => c.name === 'memory-container:route')
    const a = { session: { id: 'A' } }, b = { session: { id: 'B' } }
    const emit = (name, payload) => host.listeners.filter(l => l.event === name).forEach(l => l.handler(payload))
    const claim = (agent, text) => emit('agent/inbox/claimed', {
      agent, turn: 1, message: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
    })
    claim(a, '记忆 路由 仪表盘')
    assert.match(route.text(a), /l01/)
    assert.equal(route.text(), '')
    assert.equal(route.text(b), '')
    claim(b, '天气')
    assert.match(route.text(a), /l01/)
    emit('session/disposed', a.session)
    assert.equal(route.text({ session: { id: 'A' } }), '')
    claim(a, '记忆 路由 仪表盘')
    assert.match(route.text(a), /l01/)
    claim(a, '')
    assert.equal(route.text(a), '')
  } finally { host.dispose(); fs.rmSync(root, { recursive: true, force: true }) }
})

test('路由异常时不复用其他会话或上一轮的召回文本', async t => {
  const { Router } = await import('../lib/route/router.js')
  const { root } = fixture()
  const host = boot(root)
  try {
    const route = host.contexts.find(c => c.name === 'memory-container:route')
    const context = { session: { id: 'sess-probe' } }
    userTurn(host, '记忆 路由 仪表盘')
    assert.match(route.text(context), /l01/)
    t.mock.method(Router.prototype, 'route', () => { throw Error('fixture failure') })
    assert.equal(route.text(context), '')
  } finally { host.dispose(); fs.rmSync(root, { recursive: true, force: true }) }
})

test('V1.4 P0 观测吃宿主真实 AssembleContext（session/signal）并按会话隔离', () => {
  const { root } = fixture()
  const booted = boot(root)
  try {
    const text = booted.contexts.find((c) => c.name === 'memory-container:route').text
    const signal = () => new AbortController().signal
    const assembly = (id, sig = signal()) => ({ session: { id }, signal: sig })
    const emit = (id, event) => booted.listeners.filter((l) => l.event === 'session/event')
      .forEach(({ handler }) => handler({ id }, event))
    const message = (textValue, seq) => ({ type: 'user/message', seq, data: { source: { kind: 'user' }, content: [{ type: 'text', text: textValue }] } })
    const boundary = (type, turn, seq) => ({ type, seq, data: { turn } })

    assert.equal(text(assembly('A')), '')
    emit('A', boundary('turn/start', 1, 1))
    emit('A', message('记忆 路由 仪表盘 出口', 2))
    const first = text(assembly('A'))
    assert.match(first, /l01/)
    assert.equal(text(assembly('A')), first)
    emit('A', message('记忆 路由 仪表盘 出口 补充', 3))
    text(assembly('A'))

    // B 开新轮但还没说话：只能拿到空查询，绝不能借 A 的 query/轮次。
    emit('B', boundary('turn/start', 1, 1))
    assert.equal(text(assembly('B')), '')
    assert.equal(text(assembly('A')), first, '旧路由原始返回值保留，且 A 不被 B 的装配干扰')

    text({ agent: { id: 'B' } })
    const cancelled = new AbortController()
    cancelled.abort()
    text(assembly('B', cancelled.signal))

    emit('A', boundary('turn/end', 1, 4))
    emit('A', boundary('turn/start', 2, 5))
    emit('A', message('zzqq xxww vvtt 嗯 是', 6))
    assert.equal(text(assembly('A')), '', '没命中的新轮不注入旧查询的结果')

    const rows = fs.readFileSync(path.join(root, 'events', 'candidates.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    assert.deepEqual(rows.map((row) => row.sampleStatus), [
      'missing-open-turn', 'trusted', 'repeat-assembly', 'same-turn-steering',
      'empty-query', 'same-turn-steering', 'diagnostic-assembly', 'cancelled-assembly', 'trusted',
    ])
    assert.equal(rows[1].assemblySession, 'A')
    assert.equal(rows[1].sourceSeq, 2)
    assert.equal(rows[1].topicOverlap, null)
    assert.match(rows[1].comboHash, /^[\da-f]{8}$/)
    assert.equal(rows[1].relatedSelectedCount, 1)
    assert.equal(rows[4].assemblySession, 'B')
    assert.equal(rows[4].selectedIds, null, 'B 的空查询没有被算作注入了 A 的条目')
    assert.deepEqual(rows.at(-1).selectedIds, [])
    assert.equal(rows.at(-1).sourceSeq, 6)
    assert.equal(rows.at(-1).topicOverlap, 0)
    assert.equal(rows.at(-1).inSetChanged, true)
    assert.ok(rows.every((row) => row.query === undefined && row.text === undefined), '观测账本不落原始 query 文本')
  } finally {
    booted.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('V1.4 P0 观测写失败可见，且不干扰动态注入', async () => {
  const { root } = fixture()
  const booted = boot(root)
  try {
    const text = booted.contexts.find((c) => c.name === 'memory-container:route').text
    const assembly = { session: { id: 'A' }, signal: new AbortController().signal }
    const emit = (event) => booted.listeners.filter((l) => l.event === 'session/event')
      .forEach(({ handler }) => handler({ id: 'A' }, event))
    emit({ type: 'turn/start', seq: 1, data: { turn: 1 } })
    emit({ type: 'user/message', seq: 2, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '记忆 路由 仪表盘 出口' }] } })
    const filename = path.join(root, 'events', 'candidates.jsonl')
    fs.mkdirSync(filename, { recursive: true })
    assert.match(text(assembly), /l01/)
    assert.match(text(assembly), /l01/)
    assert.equal(booted.logs.warn.filter((row) => row.includes('candidates-write')).length, 1)
    const res = await selftest(booted)
    assert.equal(res.body.data.route_observation.failures['candidates-write'], 2)
  } finally {
    booted.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
