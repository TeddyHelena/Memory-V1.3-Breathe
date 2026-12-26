import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { apply } from '../lib/index.js'
import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter } from '../lib/writer.js'

/**
 * S1 · MemoryV1.2-Sealed —— 行为回归（2026-10-06）
 *
 * 这份文件守两件**只有跑起来才看得见**的事：
 *
 * ① **P1-1 空库路径**：全新容器（没有 longterm/）第一次候选转正必须成功。
 *    空库 = 新用户的第一次使用，断在这里等于插件对新用户不可用。
 *    审计 E02 复现，且实测"实际库 pending 已存在、longterm 仍不存在"。
 *
 * ② **P0-1b 宿主输出口径**：工具返回必须是宿主能收下的 lossless JSON ——
 *    键必须在声明的 properties 里，值里不许出现 undefined。
 *    审计 P0-1：判重吸收分支不带 version / temporal_state，而工具无条件赋值这两个字段
 *    ⇒ 宿主整条拒收，模型看到"失败"会反复重试，**而数据副作用其实已经提交**。
 *
 * 为什么不靠静态检查就够了：静态扫描器只认语法，认不出"这一次调用的返回值长什么样"。
 * 这里走的是真实调用路径（apply → 工具 execute → 真容器真写入），
 * 用宿主的口径去量真实返回值 —— 这正是审计 P2-3 说的那个验收盲区。
 */

const EMPTY_INDEX = (root) => JSON.stringify({
  schema: 'harness-memory-container/v1', generated_at: '', source_root: root, entry_count: 0,
  entries: [], hot_order: [], archive_index: {}, longterm_tags: {},
}, null, 2) + '\n'

/** 空库：只建容器根 + index.json，**故意不建任何层目录** */
function emptyLibrary() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-s1-'))
  fs.writeFileSync(path.join(root, 'index.json'), EMPTY_INDEX(root), 'utf-8')
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

// ── ① P1-1 空库路径 ────────────────────────────────────────────────

test('P1-1 空库：首次候选转正必须在没有 longterm/ 的情况下成功', () => {
  const { root, cleanup } = emptyLibrary()
  try {
    assert.equal(fs.existsSync(path.join(root, 'longterm')), false, '夹具必须是"没有 longterm 的空库"')

    const container = new MemoryContainer(root)
    container.load({ verify: false })
    const writer = new MemoryWriter(container)

    const proposed = writer.propose({
      content: '空库里的第一条推断。',
      title: '空库首条',
      memory_type: 'experience',
      source_session: 'session-s1',
      source_message: 'msg-1',
    })
    assert.equal(proposed.ok, true, 'propose 必须成功（它会自建 pending/）')
    assert.equal(fs.existsSync(path.join(root, 'pending')), true, 'propose 之后 pending/ 应被自建')
    assert.equal(fs.existsSync(path.join(root, 'longterm')), false, '此时 longterm/ 仍不存在 —— 这就是缺陷前提')

    // 修复前：这里 fs.renameSync 到不存在的目录 → ENOENT
    const confirmed = writer.confirm(proposed.id, { targetLayer: 'longterm' })
    assert.equal(confirmed.ok, true, '空库首次转正必须成功')
    assert.equal(confirmed.layer, 'longterm')
    assert.equal(fs.existsSync(path.join(root, 'longterm')), true, '转正后 longterm/ 必须已建立')

    // 真源判据：重启后容器能加载，条目在 longterm 且可读
    const again = new MemoryContainer(root)
    again.load()
    const entry = again.readEntry(proposed.id)
    assert.ok(entry, '转正后的条目必须能被重新加载')
    assert.equal(entry.frontmatter.layer, 'longterm')
    assert.equal(entry.content.trim(), '空库里的第一条推断。')
  } finally {
    cleanup()
  }
})

// ── ② P0-1b 宿主输出口径（真实调用路径） ──────────────────────────

/** 宿主的 lossless JSON 口径：值里不许出现 undefined / NaN / 函数 / 符号 */
function hostViolations(value, at = 'value') {
  const bad = []
  if (value === undefined) bad.push(`${at} 是 undefined`)
  else if (typeof value === 'function' || typeof value === 'symbol') bad.push(`${at} 是 ${typeof value}`)
  else if (typeof value === 'number' && !Number.isFinite(value)) bad.push(`${at} 是 ${value}`)
  else if (Array.isArray(value)) value.forEach((v, i) => bad.push(...hostViolations(v, `${at}[${i}]`)))
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) bad.push(`${at}.${k} 是 undefined`)
      else bad.push(...hostViolations(v, `${at}.${k}`))
    }
  }
  return bad
}

/** 起一个能抓住工具定义的假宿主 */
function boot(root, { allowWrite = true, decayDailyCheck = false, autoPromote = false, requireHostSession = false } = {}) {
  const tools = []
  const handlers = new Map()
  const disposers = []
  const ctx = {
    logger: () => ({ info() {}, warn() {}, error() {} }),
    effect(cb) { const d = cb(); disposers.push(d); return () => {} },
    tools: { register(tool) { tools.push(tool); return () => {} } },
    systemPrompt: { section() {}, context() {} },
    on(name, fn) { handlers.set(name, fn); return () => {} },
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
    apiPrefix: '/api/memory',
    allowEdit: false,
    allowWrite,
    decayDailyCheck,
    autoPromote,
    requireHostSession,
    enableRoute: false,
    verifyUserQuote: false,
    // 必须给：生产路径由 zod schema 补默认值（timeZone: 'Asia/Shanghai'），
    // 这个夹具绕过了 schema，不显式给就会走到"默认时区未配置"那条分支。
    timeZone: 'Asia/Shanghai',
    apiToken: '',
    apiTokenFile: '',
  })
  return Object.assign(tools, { __handlers: handlers, __disposers: disposers })
}

/** 用宿主口径量一次工具调用：键必须被声明 + 值必须是 lossless JSON */
async function assertHostAcceptsTool(tool, args, label, exec) {
  const value = await tool.execute(args, exec)
  const declared = Object.keys(tool.output?.schema?.properties ?? {})
  const undeclared = Object.keys(value).filter((k) => !declared.includes(k))
  assert.deepEqual(undeclared, [], `${label}: 返回了未声明的字段（宿主 additionalProperties:false 会拒收）`)
  assert.deepEqual(hostViolations(value), [], `${label}: 返回值不是 lossless JSON（宿主会整条拒收）`)
  return value
}

test('P0-1b 重复写入分支：返回里不得出现 undefined（宿主会整条拒收）', async () => {
  const { root, cleanup } = emptyLibrary()
  try {
    fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
    const tools = boot(root)
    const remember = tools.find((t) => t.name === 'memory_remember')
    assert.ok(remember, 'memory_remember 必须已注册')

    const args = {
      content: '重复写入探针：这句话会被写两遍。',
      title: '重复写入探针',
      memory_type: 'experience',
      source_session: 'session-s1',
      source_message: 'msg-dup',
    }

    // 【P0-4】模拟宿主：先派发一条真人消息（seq=7），再让工具从调用上下文取会话 id
    const onEvent = tools.__handlers?.get('session/event')
    assert.ok(onEvent, 'session/event 处理器必须已注册')
    onEvent({ id: 'session-s1' }, {
      type: 'user/message',
      seq: 7,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: args.content }] },
    })
    const hostExec = { agent: { session: { id: 'session-s1' } } }

    const first = await assertHostAcceptsTool(remember, args, '第一次 remember', hostExec)
    assert.equal(first.ok, true)

    // 第二次：内容指纹命中 → 走判重吸收分支（该分支不带 version / temporal_state）
    const second = await assertHostAcceptsTool(remember, args, '第二次 remember（判重分支）', hostExec)
    assert.equal(second.ok, true)
    assert.ok(second.duplicate, '第二次必须走判重吸收分支（这条测试才有意义）')
    assert.equal('version' in second, false, '判重分支不带 version，就不许在返回里出现这个键')
    assert.equal('temporal_state' in second, false, '同上：temporal_state 也不许出现')
  } finally {
    cleanup()
  }
})

test('P0-1a 全部已注册工具：真实返回都要过宿主口径', async () => {
  const { root, cleanup } = emptyLibrary()
  try {
    fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
    const tools = boot(root)
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
    // ⚠️ 写工具必须带宿主上下文：修前这里全不带 exec ⇒ 每次都是 MISSING_SOURCE，
    //    而 helper 只验形状不验 ok ⇒ 测试全绿但一条成功分支都没走到（旧审核 35-write-a P1）。
    const exec = { agent: { session: { id: 'session-s1' } } }

    await assertHostAcceptsTool(byName.current_time, {}, 'current_time')

    // 先写一条，供 search / load / update 用
    const remembered = await assertHostAcceptsTool(byName.memory_remember, {
      content: '宿主口径探针条目。', title: '宿主口径探针', memory_type: 'world',
      source_session: 'session-s1', source_message: 'msg-h',
    }, 'remember（成功分支）', exec)
    assert.equal(remembered.ok, true, `remember 必须真成功：${JSON.stringify(remembered)}`)
    assert.ok(remembered.id)

    await assertHostAcceptsTool(byName.memory_search, { query: '探针' }, 'memory_search')
    const loaded = await assertHostAcceptsTool(byName.memory_load, { id: remembered.id }, 'memory_load（命中）')
    assert.equal(loaded.ok, true, 'memory_load 必须真的命中')
    const missed = await assertHostAcceptsTool(byName.memory_load, { id: '不存在' }, 'memory_load（未命中）')
    assert.equal(missed.ok, false, '不存在的 id 必须 ok:false')

    const updated = await assertHostAcceptsTool(byName.memory_update, {
      id: remembered.id, content: '宿主口径探针条目（已纠正）。', reason: '口径测试', source_message: 'msg-u',
    }, 'update（成功分支）', exec)
    assert.equal(updated.ok, true, `update 必须真成功：${JSON.stringify(updated)}`)
    assert.ok(updated.new_id && updated.new_id !== remembered.id)

    const proposed = await assertHostAcceptsTool(byName.memory_propose, {
      content: '候选探针。', title: '候选探针', memory_type: 'experience', source_message: 'msg-p',
    }, 'memory_propose（成功分支）', exec)
    assert.equal(proposed.ok, true, 'propose 必须真成功')

    const forgotten = await assertHostAcceptsTool(byName.memory_forget, {
      id: updated.new_id, reason: '宿主口径探针：验证删除分支的返回也可被宿主接收', source_message: 'msg-f',
    }, 'memory_forget（成功分支）', exec)
    assert.equal(forgotten.ok, true, 'forget 必须真成功')
  } finally {
    cleanup()
  }
})

// ── ③ 空库可加载（S1 期间新发现：不在审计 13 项内） ────────────────

test('空库必须能加载：0 条记忆不是"容器坏了"', () => {
  // 修复前：validate() 在 entries 为空时直接抛 `[memory-container] entries 为空`。
  // 后果：全新用户（空库）插件直接起不来；反过来，把最后一条记忆删掉之后，
  // **每一次 load 都抛错、重启不能自愈** —— 容器被自己的校验写死。
  // 紧邻的 hot_order 在 2026-09-15 就是按这个理由改成"允许空数组"的，entries 漏了。
  const { root, cleanup } = emptyLibrary()
  try {
    const c = new MemoryContainer(root)
    c.load() // 修复前这里抛错
    assert.equal(c.totalEntries(), 0)
  } finally {
    cleanup()
  }
})

test('空库端到端：load → 写第一条 → 重启再加载', () => {
  const { root, cleanup } = emptyLibrary()
  try {
    const c1 = new MemoryContainer(root)
    c1.load()
    const w1 = new MemoryWriter(c1)
    const out = w1.remember({
      content: '空库写下的第一条。', title: '第一条', memory_type: 'world',
      source_session: 'session-s1', source_message: 'msg-first',
    })
    assert.equal(out.ok, true)

    const c2 = new MemoryContainer(root)
    c2.load()
    assert.equal(c2.totalEntries(), 1, '重启后必须能看到刚写的那一条')
    assert.ok(c2.readEntry(out.id), '条目文件必须能被读出来')
  } finally {
    cleanup()
  }
})

// ── ⑤ P1-8 隐私删除：三处都要干净 ──────────────────────────────────

test('P1-8 隐私删除：条目文件、文件名、索引投影三处都不得残留原文', () => {
  const { root, cleanup } = emptyLibrary()
  try {
    const c = new MemoryContainer(root)
    c.load()
    const w = new MemoryWriter(c)
    const SECRET = '识别码FAKE123456'

    const out = w.remember({
      content: `${SECRET} 的账户信息。`, title: `${SECRET} 账户`, memory_type: 'world',
      source_session: 'session-s1', source_message: 'msg-secret',
    })
    assert.equal(out.ok, true)

    // 命名：新建条目只含 id，不许拼标题（标题兜底取自正文 = 敏感事实会进文件名）
    const rel = c.entryMeta(out.id).file
    assert.equal(rel, `longterm/${out.id}.md`, '文件名必须是 ${id}.md')
    assert.equal(rel.includes(SECRET), false, '文件名里不许出现原文片段')
    assert.ok(fs.readFileSync(path.join(root, rel), 'utf-8').includes(SECRET), '夹具前提：删之前原文确实在')

    w.forget(out.id, { reason: '用户要求忘掉', source_session: 'session-s1', source_message: 'msg-secret' })

    // ① 索引投影（/list、检索、GUI 读的是它）
    const meta = c.entryMeta(out.id)
    assert.ok(meta.title.startsWith('[已遗忘]'), `索引标题必须是中性标识，实际：${meta.title}`)
    assert.equal(meta.summary, '（已删除：仅保留元数据）', '索引摘要必须被抹掉')

    // ② 条目文件
    const fileRaw = fs.readFileSync(path.join(root, rel), 'utf-8')
    assert.equal(fileRaw.includes(SECRET), false, '条目文件里不许残留识别码')

    // ③ index.json 落盘内容（用户能在 Obsidian 里直接翻到它）
    const indexRaw = fs.readFileSync(path.join(root, 'index.json'), 'utf-8')
    assert.equal(indexRaw.includes(SECRET), false, 'index.json 里不许残留识别码')

    // ④ 重启后仍然干净（改的必须是真源，不是内存态）
    const again = new MemoryContainer(root)
    again.load()
    assert.ok(again.entryMeta(out.id).title.startsWith('[已遗忘]'), '重启后索引标题仍须是中性标识')
    assert.equal(
      fs.readFileSync(path.join(root, rel), 'utf-8').includes(SECRET), false,
      '重启后条目文件仍不得残留',
    )
  } finally {
    cleanup()
  }
})

// ── ⑥ 隐私删除 · 版本血脉（Teddy 2026-10-06 拍板 (a)） ──────────────

/** 在整棵容器里找一段字符串（索引 + 全部条目文件），返回残留位置 */
function findLeaks(root, needle) {
  const hits = []
  const idx = fs.readFileSync(path.join(root, 'index.json'), 'utf-8')
  if (idx.includes(needle)) hits.push('index.json')
  for (const layer of ['hot', 'longterm', 'archive', 'pending']) {
    const dir = path.join(root, layer)
    if (!fs.existsSync(dir)) continue
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.md')) continue
      if (fs.readFileSync(path.join(dir, f), 'utf-8').includes(needle)) hits.push(`${layer}/${f}`)
    }
  }
  return hits
}

test('隐私删除 · 版本血脉：忘掉最新版 = 整条血脉一起抹', () => {
  const { root, cleanup } = emptyLibrary()
  try {
    const c = new MemoryContainer(root)
    c.load()
    const w = new MemoryWriter(c)
    const S = { source_session: 'session-s1', source_message: 'msg-chain' }
    const SECRET = '血脉识别码FAKE777'

    const v1 = w.remember({
      content: `${SECRET} 原始版本。`, title: `${SECRET} 标题`, memory_type: 'world', ...S,
    })
    const v2 = w.update(v1.id, { title: '第二版标题', reason: '改一次', ...S })
    const v3 = w.update(v2.new_id, { title: '第三版标题', reason: '再改一次', ...S })

    // 前提：三个版本的正文都在（删之前）
    const before = findLeaks(root, SECRET)
    assert.ok(before.length > 0, '夹具前提：删之前原文确实在若干处')

    const out = w.forget(v3.new_id, { reason: '用户要求彻底忘掉', ...S })
    assert.equal(out.ok, true)
    assert.equal(out.wiped_versions, 3, `应抹掉 3 个版本，实际 ${out.wiped_versions}`)

    // ① 原文在整棵容器里一处不留（索引 + 所有层的所有条目文件）
    assert.deepEqual(findLeaks(root, SECRET), [], '版本血脉里仍有原文残留')
    // ② 三个版本都成了墓碑
    for (const id of [v1.id, v2.new_id, v3.new_id]) {
      const meta = c.entryMeta(id)
      assert.equal(meta.status, 'expired', `${id} 应为墓碑状态`)
      assert.ok(meta.title.startsWith('[已遗忘]'), `${id} 标题应换成中性标识，实际：${meta.title}`)
      assert.equal(meta.summary, '（已删除：仅保留元数据）', `${id} 摘要应被抹掉`)
    }
    // ③ **结构保留**：审计链还在（这是"留结构、抹内容"的分界）
    const head = c.readEntry(v3.new_id).frontmatter
    assert.deepEqual(head.supersedes, [v1.id, v2.new_id], '最新版的 supersedes 链必须完整保留')
    assert.equal(c.readEntry(v1.id).frontmatter.superseded_by, v2.new_id, 'v1→v2 的指针必须保留')
    assert.equal(c.readEntry(v2.new_id).frontmatter.superseded_by, v3.new_id, 'v2→v3 的指针必须保留')
    assert.equal(c.readEntry(v3.new_id).frontmatter.delete_reason, '用户要求彻底忘掉', '删除原因要留着')
    // ④ 重启后仍然干净
    const again = new MemoryContainer(root)
    again.load()
    assert.deepEqual(findLeaks(root, SECRET), [], '重启后仍有残留')
  } finally {
    cleanup()
  }
})

test('隐私删除 · 版本血脉：传中间版本也要抹整条链（双向都要走）', () => {
  const { root, cleanup } = emptyLibrary()
  try {
    const c = new MemoryContainer(root)
    c.load()
    const w = new MemoryWriter(c)
    const S = { source_session: 'session-s1', source_message: 'msg-mid' }
    const SECRET = '中段识别码FAKE888'

    const v1 = w.remember({ content: `${SECRET} 第一版。`, title: '中段一', memory_type: 'world', ...S })
    const v2 = w.update(v1.id, { title: '中段二', reason: '改', ...S })
    const v3 = w.update(v2.new_id, { title: '中段三', reason: '再改', ...S })

    // 传入**中间**版本：向后（supersedes）与向前（superseded_by）都必须走到
    const out = w.forget(v2.new_id, { reason: '删中间那条', ...S })
    assert.equal(out.wiped_versions, 3, `传中间版也应抹掉全部 3 个版本，实际 ${out.wiped_versions}`)
    assert.deepEqual(findLeaks(root, SECRET), [], '传中间版时仍有残留 —— 说明只走了单向')
    assert.ok(c.readEntry(v3.new_id).frontmatter.title.startsWith('[已遗忘]'), '后继版本也要被抹')
  } finally {
    cleanup()
  }
})

// ── ⑦ 投影对账（2026-10-07 全量对账的产物） ────────────────────────

test('投影对账：索引与文件不符要被记录，但 ⛔ 不许阻断加载', () => {
  const { root, cleanup } = emptyLibrary()
  const writeIndex = (tags) => fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: '', source_root: root, entry_count: 1,
    entries: [{ id: 'l01', layer: 'longterm', title: 'x', file: 'longterm/l01.md', tags, priority: 50, updated: '2026-10-07', summary: 'x', status: 'active' }],
    hot_order: [], archive_index: {}, longterm_tags: {},
  }, null, 2) + '\n', 'utf-8')
  try {
    fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
    // 造一处**真**不符：文件 tags 三个、索引少一个
    // （实测就是这个形态：l-e01…l-e09 的 tags 少了 h01，按 h01 检索那九条命中不了）
    fs.writeFileSync(path.join(root, 'longterm/l01.md'),
      '---\nid: "l01"\nlayer: "longterm"\ntitle: "x"\ntags: ["证据","拆分","h01"]\npriority: 50\nupdated: "2026-10-07"\nsummary: "x"\nstatus: "active"\n---\n\n正文\n', 'utf-8')
    writeIndex(['证据', '拆分'])

    const c = new MemoryContainer(root)
    c.load()   // ⛔ 不许抛 —— 投影陈旧不是结构性损坏（容器不能被自己的校验写死）
    const drift = c.getProjectionDrift()
    assert.ok(drift.length > 0, '不符必须被记录（否则闸门只是看不见）')
    assert.ok(drift.some((d) => d.startsWith('l01.tags')), `应报 l01.tags，实际 ${JSON.stringify(drift)}`)

    // 负控：一致的容器必须报 0（守卫不能是噪声 —— 有噪声的下场是被关掉）
    writeIndex(['证据', '拆分', 'h01'])
    const c2 = new MemoryContainer(root)
    c2.load()
    assert.deepEqual(c2.getProjectionDrift(), [], '一致时不许报任何东西')
  } finally {
    cleanup()
  }
})

// ── ④ current_time 的默认时区（S1 期间新发现） ─────────────────────

test('current_time：默认时区未配置时如实报错，不静默回退系统时区', async () => {
  const { currentTime } = await import('../lib/time-tool.js')

  // 原实现：`const zone = requested ?? defaultZone` → defaultZone 缺失时一路走到
  // formatCurrentTime(undefined)，Intl 用系统时区格式化成功 → 返回 ok:true、timezone:undefined。
  // 两个后果：静默偏移（正是本文件文档禁止的）+ 返回里带 undefined 被宿主整条拒收。
  const missing = currentTime({}, '')
  assert.equal(missing.ok, false, '默认时区没配就必须报错，不能装作成功')
  assert.equal(missing.timezone, '', 'timezone 声明是 string，不许出现 undefined')
  assert.equal(typeof missing.timezone, 'string')
  assert.ok(String(missing.error).includes('默认时区'), '错误信息要说清是默认时区的问题')

  // 显式传入合法时区时，不依赖默认值
  const explicit = currentTime({ timezone: 'UTC' }, '')
  assert.equal(explicit.ok, true)
  assert.equal(explicit.timezone, 'UTC')

  // 正常配置下行为不变
  const normal = currentTime({}, 'Asia/Shanghai')
  assert.equal(normal.ok, true)
  assert.equal(normal.timezone, 'Asia/Shanghai')
  assert.equal(normal.is_default, true)
})

// ── 【P0 验收 · 进程内机检】──────────────────────────────────────────

test('P0-5 开关关闭：monitorSwitchOff 只落一行「未扫（开关）」', async () => {
  const { monitorSwitchOff } = await import('../lib/decay-monitor.js')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p05-'))
  try {
    const out = monitorSwitchOff({ root, snap: { lastAt: null, lastAutoAt: null, lastDayKey: null } })
    assert.equal(out.ok, true)
    const rows = fs.readFileSync(path.join(root, '.decay-startup.jsonl'), 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    assert.equal(rows.length, 1, '必须恰好一行（不写 gate 行）')
    assert.equal(rows[0].ran, false)
    assert.match(String(rows[0].reason), /开关/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('P0-1 并发两会话：source_session 不串台（各自正确）', async () => {
  const { root, cleanup } = emptyLibrary()
  try {
    fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
    const tools = boot(root)
    const remember = tools.find((t) => t.name === 'memory_remember')
    assert.ok(remember)
    const onEvent = tools.__handlers?.get('session/event')
    assert.ok(onEvent)
    for (const sid of ['sess-A', 'sess-B']) {
      onEvent({ id: sid }, { type: 'user/message', seq: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: `会话 ${sid} 的开场` }] } })
    }
    const mk = (sid) => ({ agent: { session: { id: sid } } })
    const a = await remember.execute({ content: '会话 A 的记忆正文。', title: 'A', memory_type: 'experience', source_message: 'ignored' }, mk('sess-A'))
    const b = await remember.execute({ content: '会话 B 的记忆正文。', title: 'B', memory_type: 'experience', source_message: 'ignored' }, mk('sess-B'))
    assert.equal(a.ok, true); assert.equal(b.ok, true)
    const dir = path.join(root, 'longterm')
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'))
    const sessions = files.map((f) => {
      const text = fs.readFileSync(path.join(dir, f), 'utf-8')
      const m = text.match(/^source_session: (.+)$/m)
      return m ? JSON.parse(m[1]) : null
    }).filter(Boolean)
    assert.deepEqual([...new Set(sessions)].sort(), ['sess-A', 'sess-B'], '两条必须各归各的会话')
  } finally { cleanup() }
})

test('P0-7 活跃日：真人消息落盘、同日去重、timeSource=event.time', () => {
  const { root, cleanup } = emptyLibrary()
  try {
    const tools = boot(root)
    const onEvent = tools.__handlers?.get('session/event')
    assert.ok(onEvent)
    const at = 1792300000000
    onEvent({ id: 'sess-AD' }, { type: 'user/message', seq: 3, time: at, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '活跃日探针一' }] } })
    onEvent({ id: 'sess-AD' }, { type: 'user/message', seq: 4, time: at + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '同一天第二句' }] } })
    const rows = fs.readFileSync(path.join(root, 'active-days.jsonl'), 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    assert.equal(rows.length, 1, '同日同会话只落一条')
    assert.equal(rows[0].sessionId, 'sess-AD')
    assert.equal(rows[0].timeSource, 'event.time')
    assert.ok(typeof rows[0].day === 'string' && rows[0].day.length >= 8)
  } finally { cleanup() }
})

test('P0-7 活跃日：无 time 字段时退回 now（探针 2 的失败分支）', () => {
  const { root, cleanup } = emptyLibrary()
  try {
    const tools = boot(root)
    const onEvent = tools.__handlers?.get('session/event')
    onEvent({ id: 'sess-AD2' }, { type: 'user/message', seq: 9, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '没有 time 字段' }] } })
    const rows = fs.readFileSync(path.join(root, 'active-days.jsonl'), 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    assert.equal(rows.length, 1)
    assert.equal(rows[0].timeSource, 'now')
  } finally { cleanup() }
})

test('P3 激活：同一对话第 2 次人工提及 ⇒ activation 事件', async () => {
  const { root, cleanup } = emptyLibrary()
  try {
    // 先种一个“Breathe”subject（当前会话自己的 conv 会被 scan 排除，不能自匹配）
    const { SubjectStore } = await import('../lib/subjects.js')
    new SubjectStore(root).openConversation('sess-other', 'Breathe')
    const tools = boot(root)
    const onEvent = tools.__handlers?.get('session/event')
    assert.ok(onEvent)
    const msg = (seq, text) => onEvent({ id: 'sess-ACT' }, { type: 'user/message', seq, time: 1792300000000 + seq * 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
    msg(1, 'Breathe 公示制怎么走')
    msg(2, '再聊 Breathe')
    const read = (k) => fs.existsSync(path.join(root, 'events', `${k}.jsonl`))
      ? fs.readFileSync(path.join(root, 'events', `${k}.jsonl`), 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      : []
    const mentions = read('mention')
    assert.ok(mentions.length >= 2, '至少两条 mention')
    const acts = read('activation')
    assert.equal(acts.length, 1, '第 2 次提及只触发一次 activation')
    assert.equal(acts[0].mentions, 2)
    assert.equal(acts[0].to, '+1')
    assert.match(String(acts[0].subject), /^conv-/)
  } finally { cleanup() }
})


test('P0-5 启动：开关关闭 ⇒ 恰好一行「未扫（开关）」、零归档', () => {
  const { root, cleanup } = emptyLibrary()
  try {
    boot(root, { decayDailyCheck: false })
    const rows = fs.readFileSync(path.join(root, '.decay-startup.jsonl'), 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    assert.equal(rows.length, 1, '必须恰好一行（不写 gate 行）')
    assert.equal(rows[0].ran, false)
    assert.match(String(rows[0].reason), /开关/)
    assert.equal(rows[0].kind, 'sweep')
  } finally { cleanup() }
})

test('P0-5 启动：开关打开 ⇒ 正常走扫描路径（空库零归档）', () => {
  const { root, cleanup } = emptyLibrary()
  let tools
  try {
    tools = boot(root, { decayDailyCheck: true })
    const rows = fs.readFileSync(path.join(root, '.decay-startup.jsonl'), 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    assert.ok(rows.length >= 2, '打开时 gate+sweep 两行')
    assert.ok(rows.some((r) => r.kind === 'sweep'), '必须有 sweep 行')
  } finally {
    for (const d of tools?.__disposers ?? []) { try { d?.() } catch {} }
    cleanup()
  }
})


test('P8 自动转正（开关开）：propose 直接落 longterm', async () => {
  const { root, cleanup } = emptyLibrary()
  try {
    const tools = boot(root, { autoPromote: true })
    const propose = tools.find((t) => t.name === 'memory_propose')
    assert.ok(propose)
    const out = await propose.execute({ content: '自动转正探针一。', title: 'p8-a', memory_type: 'experience', about: ['P8'], source_message: 'x' }, { agent: { session: { id: 'sess-P8' } } })
    assert.equal(out.ok, true)
    assert.equal(out.layer, 'longterm')
    const { MemoryContainer } = await import('../lib/container.js')
    const c = new MemoryContainer(root)
    c.load()
    assert.equal(c.entryMeta(out.id)?.layer, 'longterm', '容器里必须真是 longterm')
  } finally { cleanup() }
})

test('B5 修正：同一天两个会话同文本也必须各有一行（不许跨会话误杀）', () => {
  const { root, cleanup } = emptyLibrary()
  try {
    const tools = boot(root)
    const onEvent = tools.__handlers?.get('session/event')
    const at = 1792300000000
    const msg = (sid, seq) => onEvent({ id: sid }, { type: 'user/message', seq, time: at, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '同一句被 fork 重放的历史消息' }] } })
    msg('sess-fork-A', 9)
    msg('sess-fork-B', 9)
    const rows = fs.readFileSync(path.join(root, 'active-days.jsonl'), 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    assert.equal(rows.length, 2, '两个会话各一行：天数仍是 1，但 lastBySession 不能丢')
  } finally { cleanup() }
})

test('B2 钉住工具：落盘并返回真实状态', async () => {
  const { root, cleanup } = emptyLibrary()
  try {
    const tools = boot(root)
    const pin = tools.find((t) => t.name === 'memory_pin')
    const remember = tools.find((t) => t.name === 'memory_remember')
    assert.ok(pin && remember, 'memory_pin / memory_remember 必须注册')
    const exec = { agent: { session: { id: 'sess-pin' } } }
    const made = await remember.execute({ content: '钉住探针：这条必须真实存在。', title: '钉住探针', memory_type: 'world', source_message: 'm1' }, exec)
    assert.equal(made.ok, true)
    const r1 = await pin.execute({ id: made.id, pinned: true })
    assert.equal(r1.ok, true)
    assert.equal(r1.pinned, true)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'pins.json'), 'utf-8')).ids, [made.id])
    const r2 = await pin.execute({ id: made.id, pinned: false })
    assert.equal(r2.pinned, false)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'pins.json'), 'utf-8')).ids, [])
    // 【并发修复】不存在的 id 必须拒绝（防 ghost id 把名单撑虚）
    const ghost = await pin.execute({ id: 'ghost-does-not-exist', pinned: true })
    assert.equal(ghost.ok, false, '不存在的 id 不许钉')
    assert.match(String(ghost.error), /条目不存在/)
  } finally { cleanup() }
})

test('P8 相似度闸门：与已转正条目标题相同 ⇒ 不自动转', async () => {
  const { root, cleanup } = emptyLibrary()
  try {
    const tools = boot(root, { autoPromote: true })
    const remember = tools.find((t) => t.name === 'memory_remember')
    const propose = tools.find((t) => t.name === 'memory_propose')
    const ctx = { agent: { session: { id: 'sess-P8S' } } }
    const first = await remember.execute({ content: '已有正式条目正文。', title: '同名探针', memory_type: 'experience', source_message: 'x' }, ctx)
    assert.equal(first.ok, true)
    const out = await propose.execute({ content: '候选区同标题正文。', title: '同名探针', memory_type: 'experience', source_message: 'y' }, ctx)
    assert.equal(out.ok, true)
    assert.equal(out.layer, 'pending', '标题碰撞时不许自动转正')
  } finally { cleanup() }
})


test('fallback 闸门：requireHostSession=true 时无 exec 必须拒写', async () => {
  const { root, cleanup } = emptyLibrary()
  try {
    const tools = boot(root, { requireHostSession: true })
    const remember = tools.find((t) => t.name === 'memory_remember')
    assert.ok(remember)
    const bad = await remember.execute({ content: '没有宿主上下文。', title: '无上下文', memory_type: 'experience', source_message: 'x' })
    assert.equal(bad.ok, false, '无 exec 必须拒写')
    assert.match(String(bad.error), /source_session|来源/)
    const good = await remember.execute({ content: '有宿主上下文。', title: '有上下文', memory_type: 'experience', source_message: 'y' }, { agent: { session: { id: 'sess-REQ' } } })
    assert.equal(good.ok, true)
  } finally { cleanup() }
})

// ── 【写入路径 A · 2026-10-19】memory_update 工具真实调用 + 回执 ───────────
// 旧审核 35-write-a 指出：四个写工具里 update 是唯一一次都没被真实调用过的。
test('写入路径 A：memory_update 工具生成新版本并落回执（idSource=agent）', async () => {
  const { root, cleanup } = emptyLibrary()
  try {
    const tools = boot(root)
    const remember = tools.find((t) => t.name === 'memory_remember')
    const update = tools.find((t) => t.name === 'memory_update')
    assert.ok(remember && update, '两个工具都必须注册')
    const exec = { agent: { session: { id: 'sess-upd' } } }

    const first = await remember.execute({
      content: '纠正前：周五下午三点开会。',
      title: '会议时间',
      memory_type: 'experience',
      source_message: 'm1',
    }, exec)
    assert.equal(first.ok, true)
    assert.ok(first.id)

    const fixed = await update.execute({
      id: first.id,
      content: '纠正后：周五下午四点开会。',
      reason: '用户改口',
      source_message: 'm2',
    }, exec)
    assert.equal(fixed.ok, true, `update 必须成功：${JSON.stringify(fixed)}`)
    assert.equal(fixed.old_id, first.id)
    assert.ok(fixed.new_id && fixed.new_id !== first.id, '必须生成新版本 id')

    const container = new MemoryContainer(root)
    container.load({ verify: false })
    assert.equal(container.entryMeta(first.id)?.status, 'superseded', '旧版本必须标 superseded')
    assert.equal(container.entryMeta(fixed.new_id)?.status, 'active', '新版本必须 active')

    const receipts = fs.readFileSync(path.join(root, 'write-receipts.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l))
    assert.equal(receipts.length, 2, 'remember + update 各一条回执')
    assert.deepEqual(receipts.map((r) => r.id), [first.id, fixed.new_id])
    assert.equal(receipts.every((r) => r.idSource === 'agent'), true, 'idSource 必须透传到回执')
  } finally { cleanup() }
})

test('P8 自动转正：无链归属留 pending；有 about 才转正并落审计', async () => {
  const { root, cleanup } = emptyLibrary()
  let tools
  try {
    tools = boot(root, { autoPromote: true })
    const propose = tools.find((t) => t.name === 'memory_propose')
    const no = await propose.execute({ content: '无归属自动转正探针。', title: 'p8-no-chain', memory_type: 'experience', source_message: 'x' }, { agent: { session: { id: 'sess-P8-NO' } } })
    assert.equal(no.ok, true)
    assert.equal(no.layer, 'pending', '没有 about/scope 的候选不得自动转正')
    const yes = await propose.execute({ content: '有归属自动转正探针。', title: 'p8-chain', memory_type: 'experience', about: ['P8-CHAIN'], source_message: 'y' }, { agent: { session: { id: 'sess-P8-YES' } } })
    assert.equal(yes.ok, true)
    assert.equal(yes.layer, 'longterm', '有 about 的候选应自动转正')
    const rows = fs.readFileSync(path.join(root, '.auto-promote.jsonl'), 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    assert.ok(rows.some((r) => r.id === no.id && r.action === 'blocked' && r.reason === 'missing-chain-fields'))
    assert.ok(rows.some((r) => r.id === yes.id && r.action === 'promoted' && r.batch))
  } finally {
    for (const d of tools?.__disposers ?? []) { try { d?.() } catch {} }
    cleanup()
  }
})

test('P8 回滚：unconfirm 把 auto 转正条目退回 pending', async () => {
  const { root, cleanup } = emptyLibrary()
  let tools
  try {
    tools = boot(root, { autoPromote: true })
    const propose = tools.find((t) => t.name === 'memory_propose')
    const out = await propose.execute({ content: '回滚探针。', title: 'p8-rollback', memory_type: 'experience', about: ['P8-RB'], source_message: 'z' }, { agent: { session: { id: 'sess-P8-RB' } } })
    assert.equal(out.layer, 'longterm')
    const { MemoryContainer } = await import('../lib/container.js')
    const { MemoryWriter } = await import('../lib/writer.js')
    const c = new MemoryContainer(root); c.load({ verify: false })
    const w = new MemoryWriter(c, { useWriteLock: false })
    const r = w.unconfirm(out.id, { operator: 'auto-rollback', reason: 'test' })
    assert.equal(r.ok, true)
    assert.equal(r.layer, 'pending')
    const c2 = new MemoryContainer(root); c2.load({ verify: false })
    assert.equal(c2.entryMeta(out.id)?.layer, 'pending')
  } finally {
    for (const d of tools?.__disposers ?? []) { try { d?.() } catch {} }
    cleanup()
  }
})

// ── 【D9 补测 · 2026-11-22】P8 与判重吸收的边界：跨会话同文**不吸收**、旧候选不被顺手转正 ──
// 原始洞（l94 记录）："判重吸收转旧候选" —— 会话 B 的同文 propose 若吸收到会话 A 的旧候选，
// 再顺手把 **A 的** 候选项转成正式记忆，等于"别人写的东西由另一个会话批准"。
// 2026-11-22 实测：当前构建下这条路径**走不到**（B 落成独立候选 p02，没有吸收 p01）。
// 所以这条用例守的是**可观察的不变量**，不是复现那个洞：
//   ① 跨会话同文各自独立成候选（不互相吸收）；
//   ② 无链归属的候选保持 pending，不被另一次调用顺手批准。
test('P8 边界：跨会话同文不互相吸收，且旧候选不被顺手转正', async () => {
  const { root, cleanup } = emptyLibrary()
  let tools
  try {
    tools = boot(root, { autoPromote: true })
    const propose = tools.find((t) => t.name === 'memory_propose')
    assert.ok(propose)
    // 会话 A：无链归属 ⇒ 按规则留 pending
    const a = await propose.execute(
      { content: '判重吸收卫兵探针。', title: 'p8-absorb', memory_type: 'experience', source_message: 'a1' },
      { agent: { session: { id: 'sess-ABS-A' } } },
    )
    assert.equal(a.ok, true)
    assert.equal(a.layer, 'pending', 'A 的候选无链归属 ⇒ 必须留 pending')
    // 会话 B：同内容 + 有归属
    const b = await propose.execute(
      { content: '判重吸收卫兵探针。', title: 'p8-absorb', memory_type: 'experience', about: ['P8-ABS'], source_message: 'b1' },
      { agent: { session: { id: 'sess-ABS-B' } } },
    )
    assert.equal(b.ok, true)
    const { MemoryContainer } = await import('../lib/container.js')
    const c = new MemoryContainer(root)
    c.load({ verify: false })
    // ① 跨会话同文不互相吸收
    assert.notEqual(b.id, a.id, '⛔ 跨会话同文不许被吸收成同一条（吸收=把别人的记录算到自己头上）')
    // ② A 的候选仍是 pending —— B 的调用不许替 A 批准
    assert.equal(c.entryMeta(a.id)?.layer, 'pending', '⛔ 旧候选不许被另一次调用顺手转正')
    // ③ 负向：B 自己的候选若满足链归属，应当转正（证明这套夹具不是"什么都不转正"的假绿）
    const promoted = await propose.execute(
      { content: '判重吸收对照探针。', title: 'p8-absorb-2', memory_type: 'experience', about: ['P8-ABS-2'], source_message: 'b2' },
      { agent: { session: { id: 'sess-ABS-B' } } },
    )
    assert.equal(promoted.layer, 'longterm', '有归属的候选必须能自动转正（否则上面的断言没有意义）')
  } finally {
    for (const d of tools?.__disposers ?? []) { try { d?.() } catch {} }
    cleanup()
  }
})

test('P8 工具说明随 autoPromote 如实切换：开时说明链字段与自动转正边界，关时说明等人工', () => {
  const { root, cleanup } = emptyLibrary()
  try {
    const on = boot(root, { autoPromote: true }).find((t) => t.name === 'memory_propose')
    assert.ok(on)
    assert.match(on.description, /自动转正已开启/)
    assert.match(on.description, /about 至少一个非空/)
    assert.match(on.description, /opinion.*pending.*人工确认/)
    assert.match(on.parameters.properties.about.description, /自动转正需要至少一个非空 about/)
    const off = boot(root, { autoPromote: false }).find((t) => t.name === 'memory_propose')
    assert.ok(off)
    assert.match(off.description, /等人工确认/)
    assert.doesNotMatch(off.description, /自动转正已开启/)
    assert.match(off.parameters.properties.about.description, /不填这里/)
  } finally { cleanup() }
})
