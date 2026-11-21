import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createMemoryApi } from '../lib/api.js'
import { MemoryContainer } from '../lib/container.js'
import { apply } from '../lib/index.js'

function fixture(extraFrontmatter = '') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-api-'))
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: '', entry_count: 1,
    hot_order: ['h01'],
    entries: [{ id: 'h01', layer: 'hot', file: 'h01.md', title: '旧标题', tags: [], priority: 50, updated: '', summary: '' }],
  }))
  fs.writeFileSync(path.join(root, 'h01.md'), `---\nid: h01\nlayer: hot\ntitle: 旧标题\ntags: []\npriority: 50\nupdated: 2026-09-01\nsummary: ""\n${extraFrontmatter}---\n\n正文\n`)
  const container = new MemoryContainer(root)
  container.load()
  return { root, container }
}

async function request(handler, method, url, body, headers = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  // 默认带 Host：真实客户端（DSH GUI / curl / 本机脚本）都会带，
  // 而 admit() 在开启 guardHost 时对**缺 Host**是 fail-closed（403）。
  // 需要测「缺 Host」的用例显式传 { host: '' }。
  req.headers = { host: '127.0.0.1:50761', ...headers }
  let status = 0
  let payload = ''
  const res = {
    writeHead(code) { status = code },
    end(value) { payload = value ?? '' },
  }
  handler(req, res)
  if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
  req.emit('end')
  await new Promise((resolve) => setImmediate(resolve))
  return { status, body: JSON.parse(payload) }
}

test('read-only API lists entries and does not register PUT', async () => {
  const { root, container } = fixture()
  try {
    const { handler } = createMemoryApi(container, { prefix: '/custom/memory', allowEdit: false })
    const list = await request(handler, 'GET', '/custom/memory/list')
    assert.equal(list.status, 200)
    assert.equal(list.body.data.entry_count, 1)
    const put = await request(handler, 'PUT', '/custom/memory/entry/h01', { title: '新标题' })
    assert.equal(put.status, 404)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('editable API validates and persists an allowed patch', async () => {
  const { root, container } = fixture()
  try {
    const { handler } = createMemoryApi(container, { prefix: '/api/memory', allowEdit: true })
    const put = await request(handler, 'PUT', '/api/memory/entry/h01', { title: '新标题' })
    assert.equal(put.status, 200)
    assert.equal(put.body.data.title, '新标题')
    assert.equal(new MemoryContainer(root).load().entries[0].title, '新标题')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('plugin keeps the stable UI API alias when apiPrefix is customized', () => {
  const { root } = fixture()
  const registeredPaths = []
  const effects = []
  try {
    const ctx = {
      logger: () => ({ info() {}, warn() {} }),
      effect(callback) { effects.push(callback()); return () => {} },
      tools: { register() { return () => {} } },
      systemPrompt: { section() {} },
      on: () => () => {},   // 真实宿主必有；缺失时插件会降级（见 index.ts 的 canListen 防御）
      webServer: {
        register(route) {
          registeredPaths.push(route.path)
          return () => {}
        },
      },
    }
    apply(ctx, {
      containerRoot: root,
      injectPersona: true,
      personaMode: 'full',
      voiceFile: '',
      searchTopK: 5,
      searchArchive: false,
      apiPrefix: '/custom/memory',
      allowEdit: false,
    })
    assert.deepEqual(registeredPaths, ['/custom/memory', '/api/memory'])
  } finally {
    for (const dispose of effects.reverse()) dispose?.()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('memory_load cannot bypass project scope with a known id', async () => {
  const { root } = fixture('scope: project\nscope_id: alpha\n')
  const registeredTools = []
  const effects = []
  try {
    const ctx = {
      logger: () => ({ info() {}, warn() {} }),
      effect(callback) { effects.push(callback()); return () => {} },
      tools: { register(tool) { registeredTools.push(tool); return () => {} } },
      systemPrompt: { section() {} },
      on: () => () => {},
      webServer: { register() { return () => {} } },
    }
    apply(ctx, {
      containerRoot: root,
      injectPersona: false,
      personaMode: 'full',
      voiceFile: '',
      searchTopK: 5,
      searchArchive: false,
      hotMaxChars: 16000,
      workspaceId: '',
      projectId: 'beta',
      apiPrefix: '/api/memory',
      allowEdit: false,
    })
    const loadTool = registeredTools.find((tool) => tool.name === 'memory_load')
    assert.ok(loadTool)
    const result = await loadTool.execute({ id: 'h01' })
    assert.equal(result.ok, false)
    assert.match(result.error, /不在当前作用域/)
  } finally {
    for (const dispose of effects.reverse()) dispose?.()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

// ══════════════════════════════════════════════════════════════
// 安全专项 v0.2（2026-09-15）——HTTP API 准入
// ══════════════════════════════════════════════════════════════

const LOOPBACK = { host: '127.0.0.1:50616' }

test('安全: token 开启时——无 token 拒 401，带 token 放行', async () => {
  const { root, container } = fixture()
  try {
    const { handler } = createMemoryApi(container, {
      prefix: '/api/memory', allowEdit: true, token: 'secret-token',
    })
    // ① 无 token → 401
    const noToken = await request(handler, 'GET', '/api/memory/list', undefined, LOOPBACK)
    assert.equal(noToken.status, 401, '无 token 必须拒')
    assert.match(noToken.body.error, /x-memory-token/)
    // ② 错 token → 401
    const badToken = await request(handler, 'GET', '/api/memory/list', undefined,
      { ...LOOPBACK, 'x-memory-token': 'wrong' })
    assert.equal(badToken.status, 401)
    // ③ 对 token → 200
    const ok = await request(handler, 'GET', '/api/memory/list', undefined,
      { ...LOOPBACK, 'x-memory-token': 'secret-token' })
    assert.equal(ok.status, 200)
    assert.equal(ok.body.data.entry_count, 1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('安全: 写路径同样受 token 约束（PUT 与 /pending 都不能裸调）', async () => {
  const { root, container } = fixture()
  try {
    const writer = { confirm: () => ({ ok: true }), discard: () => ({ ok: true }) }
    const { handler } = createMemoryApi(container, {
      prefix: '/api/memory', allowEdit: true, token: 'tok', writer,
    })
    const put = await request(handler, 'PUT', '/api/memory/entry/h01', { title: 'x' }, LOOPBACK)
    assert.equal(put.status, 401, 'PUT 无 token 必须拒')
    const confirm = await request(handler, 'POST', '/api/memory/pending/p01/confirm', undefined, LOOPBACK)
    assert.equal(confirm.status, 401, '/pending 无 token 必须拒')
    // 带 token 才放行
    const confirmOk = await request(handler, 'POST', '/api/memory/pending/p01/confirm', undefined,
      { ...LOOPBACK, 'x-memory-token': 'tok' })
    assert.equal(confirmOk.status, 200)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('安全: 非本机 Host 拒 403（防 DNS rebinding）', async () => {
  const { root, container } = fixture()
  try {
    const { handler } = createMemoryApi(container, { prefix: '/api/memory', allowEdit: true })
    const rebind = await request(handler, 'GET', '/api/memory/list', undefined,
      { host: 'evil.example.com' })
    assert.equal(rebind.status, 403, '外部 Host 必须拒')
    assert.match(rebind.body.error, /DNS rebinding/)
    // localhost / ::1 也算 loopback
    for (const host of ['localhost:5000', '[::1]:5000', '127.0.0.1']) {
      const r = await request(handler, 'GET', '/api/memory/list', undefined, { host })
      assert.equal(r.status, 200, `${host} 应放行`)
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('安全: 外部 Origin/Referer 拒 403（防 CSRF，含 form POST simple request）', async () => {
  const { root, container } = fixture()
  try {
    const writer = { confirm: () => ({ ok: true }), discard: () => ({ ok: true }) }
    const { handler } = createMemoryApi(container, {
      prefix: '/api/memory', allowEdit: true, writer,
    })
    // 恶意网页用 form method=POST 触发（simple request，不带 Origin 也会带 Referer）
    const csrf = await request(handler, 'POST', '/api/memory/pending/p01/confirm', undefined,
      { host: '127.0.0.1', referer: 'https://evil.example.com/form' })
    assert.equal(csrf.status, 403, '跨站 Referer 必须拒')
    assert.match(csrf.body.error, /CSRF/)
    const csrfOrigin = await request(handler, 'PUT', '/api/memory/entry/h01', { title: 'x' },
      { host: '127.0.0.1', origin: 'https://evil.example.com' })
    assert.equal(csrfOrigin.status, 403)
    // 本机 Origin 放行
    const sameOrigin = await request(handler, 'GET', '/api/memory/list', undefined,
      { host: '127.0.0.1', origin: 'http://127.0.0.1:50616' })
    assert.equal(sameOrigin.status, 200)
    // 无 Origin（本机脚本/curl）放行到下一层
    const script = await request(handler, 'GET', '/api/memory/list', undefined, { host: '127.0.0.1' })
    assert.equal(script.status, 200)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('安全: 开关一致性——allowEdit=false 时 /pending 路由不注册（写路径统一受控）', async () => {
  const { root, container } = fixture()
  try {
    const writer = { confirm: () => ({ ok: true }), discard: () => ({ ok: true }) }
    // allowEdit=false：只读容器
    const ro = createMemoryApi(container, { prefix: '/api/memory', allowEdit: false, writer })
    const confirm = await request(ro.handler, 'POST', '/api/memory/pending/p01/confirm', undefined, LOOPBACK)
    assert.equal(confirm.status, 404, '只读容器下 /pending 不得注册（此前会越权放行）')
    const put = await request(ro.handler, 'PUT', '/api/memory/entry/h01', { title: 'x' }, LOOPBACK)
    assert.equal(put.status, 404)
    // 读路径仍可用
    const list = await request(ro.handler, 'GET', '/api/memory/list', undefined, LOOPBACK)
    assert.equal(list.status, 200, '只读容器读路径必须仍可用')

    // allowEdit=true：写路径注册
    const rw = createMemoryApi(container, { prefix: '/api/memory', allowEdit: true, writer })
    const ok = await request(rw.handler, 'POST', '/api/memory/pending/p01/confirm', undefined, LOOPBACK)
    assert.equal(ok.status, 200)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('安全: guardHost=false 时可显式关闭 Host/Origin 校验（排障用）', async () => {
  const { root, container } = fixture()
  try {
    const { handler } = createMemoryApi(container, {
      prefix: '/api/memory', allowEdit: true, guardHost: false,
    })
    const r = await request(handler, 'GET', '/api/memory/list', undefined, { host: 'evil.example.com' })
    assert.equal(r.status, 200, '显式关闭后不再校验（这是开关的语义，不是漏洞）')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('安全: token 为空字符串 = 不启用（本地开发路径），Host 校验仍生效', async () => {
  const { root, container } = fixture()
  try {
    const { handler } = createMemoryApi(container, {
      prefix: '/api/memory', allowEdit: true, token: '',
    })
    const ok = await request(handler, 'GET', '/api/memory/list', undefined, LOOPBACK)
    assert.equal(ok.status, 200)
    const bad = await request(handler, 'GET', '/api/memory/list', undefined, { host: 'evil.example.com' })
    assert.equal(bad.status, 403, 'token 关闭不等于防护全关')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('页面注入表必须同时给 token 与 apiPrefix（防前端硬编码前缀）', async () => {
  const { root } = fixture()
  const table = []
  const effects = []
  try {
    const ctx = {
      logger: () => ({ info() {}, warn() {}, error() {} }),
      effect(callback) { effects.push(callback()); return () => {} },
      tools: { register() { return () => {} } },
      systemPrompt: { section() {} },
      // 捕获 index-inject 处理器，手工喂一张注入表
      on(event, handler) {
        if (event === 'webserver/index-inject') handler(table)
        return () => {}
      },
      webServer: { register() { return () => {} } },
    }
    apply(ctx, {
      containerRoot: root,
      injectPersona: false,
      personaMode: 'full',
      voiceFile: '',
      searchTopK: 5,
      searchArchive: false,
      apiPrefix: '/custom2/memory',
      allowWrite: false,
      apiToken: 'auto',
      apiTokenFile: '',
      guardHost: true,
    })
    const names = table.map((row) => row.name)
    // 客户端是独立 bundle，拿不到宿主 config——前缀必须注入，否则改 apiPrefix 就是静默坏前端
    const prefixRow = table.find((row) => row.name === '__DSH_MEMORY_API_PREFIX__')
    assert.ok(prefixRow, `注入表缺 apiPrefix（实际注入: ${names.join(', ')}）`)
    assert.equal(prefixRow.value, '/custom2/memory', '注入的前缀必须等于配置值')
    assert.equal(prefixRow.kind, 'global', '必须是 kind:global 才会写进 globalThis')
    // token 也要在（apiToken=auto 时有值）
    const tokenRow = table.find((row) => row.name === '__DSH_MEMORY_TOKEN__')
    assert.ok(tokenRow, '注入表缺 token')
    assert.equal(typeof tokenRow.value, 'string')
    assert.ok(tokenRow.value.length >= 32, 'token 应有足够熵')
  } finally {
    for (const dispose of effects.reverse()) dispose?.()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('声音层每轮重读 voice.md（改文件不重启也生效，不再骗人）', async () => {
  const { root } = fixture()
  const sections = []
  const effects = []
  try {
    // 先写一份可识别的声音层
    fs.writeFileSync(path.join(root, 'voice.md'), '---\nname: t\n---\n\n第一版声音。\n')
    const ctx = {
      logger: () => ({ info() {}, warn() {}, error() {} }),
      effect(callback) { effects.push(callback()); return () => {} },
      tools: { register() { return () => {} } },
      systemPrompt: { section(section) { sections.push(section); return () => {} } },
      on: () => () => {},
      webServer: { register() { return () => {} } },
    }
    apply(ctx, {
      containerRoot: root,
      injectPersona: true,
      personaMode: 'full',
      voiceFile: 'voice.md',
      searchTopK: 5,
      searchArchive: false,
      apiPrefix: '/api/memory',
      allowEdit: false,
      timeZone: 'Asia/Shanghai',
    })
    const voiceSection = sections.find((s) => s.name === 'memory-container:voice')
    assert.ok(voiceSection, '声音层 section 应已注册')
    assert.equal(typeof voiceSection.text, 'function', '必须是函数态才能每轮重算')

    const first = voiceSection.text({})
    assert.match(first, /第一版声音/, '首次装配应含第一版内容')

    // 原地改文件——不重启、不重新 apply
    fs.writeFileSync(path.join(root, 'voice.md'), '---\nname: t\n---\n\n第二版声音。\n')
    const second = voiceSection.text({})
    assert.match(second, /第二版声音/, '改完文件后下一轮装配必须看到新内容（这条防的是"启动时读一次"回归）')
    assert.doesNotMatch(second, /第一版声音/, '旧内容不应残留')

    // frontmatter 仍必须被剥掉
    assert.doesNotMatch(second, /name: t/, 'frontmatter 不得注入模型')
  } finally {
    for (const dispose of effects.reverse()) dispose?.()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('端到端：注入体不含时间（缓存前缀稳定）+ current_time 工具已注册可执行', async () => {
  const { root } = fixture()
  const sections = []
  const registered = []
  const effects = []
  try {
    fs.writeFileSync(path.join(root, 'voice.md'), '---\nname: t\n---\n\n## 关心\n- 判断该不该催之前先调 current_time。\n')
    const ctx = {
      logger: () => ({ info() {}, warn() {}, error() {} }),
      effect(callback) { effects.push(callback()); return () => {} },
      tools: { register(tool) { registered.push(tool); return () => {} } },
      systemPrompt: { section(section) { sections.push(section); return () => {} } },
      on: () => () => {},
      webServer: { register() { return () => {} } },
    }
    apply(ctx, {
      containerRoot: root,
      injectPersona: true,
      personaMode: 'full',
      voiceFile: 'voice.md',
      searchTopK: 5,
      searchArchive: false,
      apiPrefix: '/api/memory',
      allowEdit: false,
      timeZone: 'Asia/Shanghai',
    })

    // ① 注入体：函数态仍在（voice.md 每轮重读），但**不含时间**——缓存前缀必须字节稳定
    const voiceSection = sections.find((s) => s.name === 'memory-container:voice')
    assert.ok(voiceSection, '声音层 section 应已注册')
    const injected = voiceSection.text({})
    assert.ok(injected.includes('current_time'), '声音层规则应指向时间工具')
    assert.doesNotMatch(injected, /当前时间：\d{4}-/, '注入体里不得出现时间行（那会每分钟作废缓存前缀）')

    // ② 工具：current_time 已注册，且不依赖 allowWrite（用只读配置也要有）
    const timeTool = registered.find((t) => t.name === 'current_time')
    assert.ok(timeTool, 'current_time 工具必须注册（时间依据由它提供）')
    assert.equal(typeof timeTool.execute, 'function')

    const res = await timeTool.execute({}, {})
    assert.equal(res.ok, true, `取时间应成功，实际 ${JSON.stringify(res)}`)
    assert.equal(res.timezone, 'Asia/Shanghai', '缺省应走配置时区')
    assert.match(res.line, /^当前时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}（周[一二三四五六日]）$/)
  } finally {
    for (const dispose of effects.reverse()) dispose?.()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('安全: 缺 Host 必须 fail-closed（防 HTTP/1.0 绕过 Host 校验）', async () => {
  const { root } = fixture()
  const registered = []
  try {
    const api = createMemoryApi(new MemoryContainer(root), {
      prefix: '/api/memory',
      allowEdit: true,
      token: 'secret-token-abc',
      guardHost: true,
    })
    const handler = (req, res) => api.handler(req, res)
    void registered

    // 带对 token 但**不给 Host** → 必须 403（原实现在缺 Host 时整层跳过 → 200）
    const noHost = await request(handler, 'GET', '/api/memory/list', undefined, { host: '' })
    assert.equal(noHost.status, 403, `缺 Host 必须拒绝，实际 ${noHost.status}`)
    assert.match(noHost.body.error, /Host/)

    // 对照组：给对 Host + 对 token → 200，证明拦截来自 Host 而不是别的
    const okRes = await request(handler, 'GET', '/api/memory/list', undefined, {
      host: '127.0.0.1:50761',
      'x-memory-token': 'secret-token-abc',
    })
    assert.equal(okRes.status, 200, `补上 Host 后应放行，实际 ${okRes.status}`)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
