import assert from 'node:assert/strict'
import test from 'node:test'

import { TokenBudget, usageFromSessionEvent } from '../lib/budget.js'
import { createCompressor } from '../lib/llm.js'

const OPTS = { contextWindow: 1_000_000, hotMaxChars: 16_000, charsPerToken: 1.5 }

// ════════════════════════════════════════════════════════════
// 动态预算（方案A）
// ════════════════════════════════════════════════════════════

test('动态预算：冷启动无样本时返回静态 hotMaxChars（不因缺数据而缩水）', () => {
  const b = new TokenBudget()
  assert.equal(b.budgetChars(OPTS), 16_000)
  assert.deepEqual(b.snapshot(), { contextTokens: 0, samples: 0, updatedAt: null })
})

test('动态预算：窗口充足时仍取 hotMaxChars（静态上限才是实际约束）', () => {
  const b = new TokenBudget()
  b.record({ inputTokens: 50_000, outputTokens: 1_000 })
  // 剩余 949,000 token × 1.5 = 1,423,500 字符 >> 16,000
  assert.equal(b.budgetChars(OPTS), 16_000)
})

test('动态预算：窗口紧张时按「窗口 − 上一轮占用」收缩', () => {
  const b = new TokenBudget()
  b.record({ inputTokens: 995_000, outputTokens: 1_000 }) // 剩余 4,000 token
  // 4,000 × 1.5 = 6,000 字符 < 16,000
  assert.equal(b.budgetChars(OPTS), 6_000)
})

test('动态预算：窗口用尽 → 预算为 0（不是负数）', () => {
  const b = new TokenBudget()
  b.record({ inputTokens: 1_200_000, outputTokens: 0 })
  assert.equal(b.budgetChars(OPTS), 0)
})

test('动态预算：取「最近一次调用」而不是累加（累加会把上下文重复计 N 次）', () => {
  const b = new TokenBudget()
  // 一段多 step 的对话：每次都携带完整上下文
  b.record({ inputTokens: 900_000, outputTokens: 1_000 })
  b.record({ inputTokens: 995_000, outputTokens: 1_000 })
  // 若累加（~1,897,000）预算会算成 0；取最近一次 → 剩余 4,000 × 1.5 = 6,000
  assert.equal(b.budgetChars(OPTS), 6_000)
  assert.equal(b.snapshot().contextTokens, 996_000)
  assert.equal(b.snapshot().samples, 2)
})

test('动态预算：totalTokens 存在时优先用它', () => {
  const b = new TokenBudget()
  b.record({ inputTokens: 10, outputTokens: 20, totalTokens: 999_000 })
  assert.equal(b.snapshot().contextTokens, 999_000)
})

test('动态预算：totalTokens 缺失时用 input + output 兜底', () => {
  const b = new TokenBudget()
  b.record({ inputTokens: 700, outputTokens: 300 })
  assert.equal(b.snapshot().contextTokens, 1_000)
})

test('动态预算：坏数据一律丢弃，不猜不修正', () => {
  const b = new TokenBudget()
  b.record({ inputTokens: Number.NaN, outputTokens: 10 })
  b.record({ inputTokens: -5, outputTokens: 0 })
  b.record({ inputTokens: 0, outputTokens: 0 })
  b.record({ inputTokens: Number.POSITIVE_INFINITY, outputTokens: 1 })
  assert.equal(b.snapshot().samples, 0)
  assert.equal(b.budgetChars(OPTS), 16_000) // 仍是冷启动
})

test('动态预算：窗口被占满时由**地板**兜底，绝不返回 0（防记忆静默清空）', () => {
  const b = new TokenBudget()
  b.record({ inputTokens: 318_128, outputTokens: 0 }) // 真实采到过的量级
  // 没有地板：1M 窗口够用，200k 窗口会算成 0 → hot 段被清空
  assert.equal(b.budgetChars({ ...OPTS, contextWindow: 1_000_000 }), 16_000)
  assert.equal(b.budgetChars({ ...OPTS, contextWindow: 200_000 }), 0)
  // 有地板：窗口再紧也保留核心常驻条目
  assert.equal(b.budgetChars({ ...OPTS, contextWindow: 200_000, hotMinChars: 2_000 }), 2_000)
  assert.equal(b.budgetChars({ ...OPTS, contextWindow: 10_000, hotMinChars: 2_000 }), 2_000)
})

test('动态预算：地板不超过上限（配错时以 hotMaxChars 为准）', () => {
  const b = new TokenBudget()
  b.record({ inputTokens: 999_000, outputTokens: 0 })
  assert.equal(b.budgetChars({ ...OPTS, hotMinChars: 99_999 }), 16_000)
})

test('动态预算：hotMinChars=0 时行为与无地板一致（可为 0，显式选择）', () => {
  const b = new TokenBudget()
  b.record({ inputTokens: 999_000, outputTokens: 0 })
  assert.equal(b.budgetChars({ ...OPTS, hotMinChars: 0 }), 1_500)
})

test('动态预算：reset 回到冷启动态', () => {
  const b = new TokenBudget()
  b.record({ inputTokens: 999_000, outputTokens: 0 })
  assert.equal(b.budgetChars(OPTS), 1_500)
  b.reset()
  assert.equal(b.budgetChars(OPTS), 16_000)
  assert.equal(b.snapshot().samples, 0)
})

// ── 会话事件解析（事件载荷在 event.data 里，不在顶层）────────

test('事件解析：从 event.data.usage 取样（这正是写错过一次的地方）', () => {
  const sample = usageFromSessionEvent({
    type: 'assistant/message',
    seq: 42,
    time: 1_700_000_000_000,
    data: { turn: 1, step: 1, usage: { inputTokens: 900, outputTokens: 100 } },
  })
  assert.deepEqual(sample, { inputTokens: 900, outputTokens: 100 })
})

test('事件解析：usage 挂在顶层时**取不到**（回归：曾把载荷当顶层读，会静默失效）', () => {
  const sample = usageFromSessionEvent({
    type: 'assistant/message',
    usage: { inputTokens: 900, outputTokens: 100 },
  })
  assert.equal(sample, null)
})

test('事件解析：非 assistant/message 事件、缺字段、非法形状一律 null', () => {
  assert.equal(usageFromSessionEvent({ type: 'turn/end', data: { turn: 1, reason: 'ok' } }), null)
  assert.equal(usageFromSessionEvent({ type: 'assistant/message', data: {} }), null)
  assert.equal(usageFromSessionEvent({ type: 'assistant/message', data: { usage: { inputTokens: 1 } } }), null)
  assert.equal(usageFromSessionEvent(null), null)
  assert.equal(usageFromSessionEvent('assistant/message'), null)
})

test('事件解析：totalTokens 存在时透传', () => {
  const sample = usageFromSessionEvent({
    type: 'assistant/message',
    data: { usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 } },
  })
  assert.deepEqual(sample, { inputTokens: 10, outputTokens: 20, totalTokens: 30 })
})

// ════════════════════════════════════════════════════════════
// 轻量 LLM 接入点（压缩）
// ════════════════════════════════════════════════════════════

function makeLogger() {
  const lines = { info: [], warn: [] }
  return {
    lines,
    info: (m) => lines.info.push(m),
    warn: (m) => lines.warn.push(m),
  }
}

function makeLlm(overrides = {}) {
  const calls = []
  return {
    calls,
    listProviders: () => [
      { id: 'deepseek-official', name: 'DeepSeek' },
      { id: 'other', name: 'Other' },
    ],
    listModels: async () => [{ id: 'deepseek-v4.1-flash' }],
    stream: (options) => {
      calls.push(options)
      return (async function* () {
        yield { type: 'text-delta', text: '压' }
        yield { type: 'text-delta', text: '缩完' }
        yield { type: 'finish', reason: 'stop' }
      })()
    },
    ...overrides,
  }
}

test('压缩器：宿主无 LLM 服务时解析为不可用 + 告警一次 + 不抛', async () => {
  const log = makeLogger()
  const c = createCompressor(undefined, {}, log)
  assert.equal(c.state().available, false, '未解析时也应为 unavailable')
  assert.equal(await c.resolve(), null)
  assert.equal(await c.resolve(), null)
  assert.equal(log.lines.warn.length, 1, '同一条告警只出一次')
  // state() 要能说清"为什么不可用" —— 排障时 null 不够用
  const st = c.state()
  assert.equal(st.available, false)
  assert.match(st.reason, /LLM 服务/)
  await assert.rejects(() => c.compress({ text: 'x', instruction: 'y' }), /unavailable/)
})

test('压缩器：显式配置 provider + model 时直接采用，不探测', async () => {
  const log = makeLogger()
  const llm = makeLlm()
  const c = createCompressor(llm, { provider: 'other', model: 'm1' }, log)
  assert.deepEqual(await c.resolve(), { provider: 'other', model: 'm1' })
})

test('压缩器：未配置时自动探测含 "deepseek" 的 provider，并取第一个模型', async () => {
  const log = makeLogger()
  const llm = makeLlm()
  const c = createCompressor(llm, {}, log)
  assert.deepEqual(await c.resolve(), { provider: 'deepseek-official', model: 'deepseek-v4.1-flash' })
  assert.deepEqual(c.state(), { available: true, provider: 'deepseek-official', model: 'deepseek-v4.1-flash' })
})

test('压缩器：探测不到匹配 provider → 不可用 + 告警带出可用列表', async () => {
  const log = makeLogger()
  const llm = makeLlm({ listProviders: () => [{ id: 'other', name: 'Other' }] })
  const c = createCompressor(llm, {}, log)
  assert.equal(await c.resolve(), null)
  assert.match(log.lines.warn[0], /other/)
})

test('压缩器：compress 拼接 text-delta 文本，并按官方形状构造消息', async () => {
  const log = makeLogger()
  const llm = makeLlm()
  const c = createCompressor(llm, { provider: 'deepseek-official', model: 'm1' }, log)
  const out = await c.compress({ text: '原文', instruction: '请压缩' })
  assert.equal(out, '压缩完')

  const call = llm.calls[0]
  assert.equal(call.provider, 'deepseek-official')
  assert.equal(call.model, 'm1')
  assert.equal(call.system, '请压缩')
  assert.equal(call.purpose, 'compaction', '辅助调用必须带 purpose 分类')
  assert.equal(call.messages.length, 1)
  const msg = call.messages[0]
  assert.equal(msg.role, 'user')
  assert.deepEqual(msg.content, [{ type: 'text', text: '原文' }])
  assert.deepEqual(msg.source, { kind: 'plugin', plugin: 'dsh-memory-container' })
  assert.equal(typeof msg.id, 'string')
  assert.ok(msg.id.length > 0, '消息必须带 id（dsh-llm 的 createMessage 就是这样造的）')
})

test('压缩器：输出为空 → 抛错（不返回空串冒充成功）', async () => {
  const log = makeLogger()
  const llm = makeLlm({
    stream: () =>
      (async function* () {
        yield { type: 'text-delta', text: '   ' }
        yield { type: 'finish', reason: 'stop' }
      })(),
  })
  const c = createCompressor(llm, { provider: 'deepseek-official', model: 'm1' }, log)
  await assert.rejects(() => c.compress({ text: 'x', instruction: 'y' }), /no text output/)
})

test('压缩器：输出全在 reasoning 通道时，报错要点明原因（而不是笼统"没有输出"）', async () => {
  const log = makeLogger()
  const llm = makeLlm({
    stream: () =>
      (async function* () {
        yield { type: 'reasoning-delta', text: '让我想想怎么压缩这段话……' }
        yield { type: 'finish', reason: { kind: 'max-tokens' } }
      })(),
  })
  const c = createCompressor(llm, { provider: 'p', model: 'm' }, log)
  await assert.rejects(
    () => c.compress({ text: 'x', instruction: 'y' }),
    (err) => {
      assert.match(err.message, /reasoning 通道/)
      assert.match(err.message, /max-tokens/)      // finish 原因要带出来
      assert.match(err.message, /reasoning-delta/) // chunk 统计要带出来
      return true
    },
  )
})

test('压缩器：完全无输出时也带 chunk 统计（区分"没调用"与"调用了没内容"）', async () => {
  const log = makeLogger()
  const llm = makeLlm({
    stream: () =>
      (async function* () {
        yield { type: 'finish', reason: { kind: 'stop' } }
      })(),
  })
  const c = createCompressor(llm, { provider: 'p', model: 'm' }, log)
  await assert.rejects(() => c.compress({ text: 'x', instruction: 'y' }), /模型未产出任何内容/)
})

test('压缩器：探测抛错不冒泡（记一次告警后判为不可用）', async () => {
  const log = makeLogger()
  const llm = makeLlm({
    listProviders: () => {
      throw new Error('boom')
    },
  })
  const c = createCompressor(llm, {}, log)
  assert.equal(await c.resolve(), null)
  assert.match(log.lines.warn[0], /探测失败/)
})
