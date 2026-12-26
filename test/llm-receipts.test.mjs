import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { noteInjection, recordLlmReceipt, recordLlmUsage, sha256Text } from '../lib/llm-receipts.js'

test('L3 receipt：agent_input_hash 与注入 hash 分开记录且可核对', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-receipt-'))
  const injected = '【本轮唤起】\n- l49 兄妹排障法：路径参考'
  noteInjection('s1', injected)
  const r = recordLlmReceipt(root, {
    provider: 'p', model: 'm', sessionId: 's1',
    messages: [{ role: 'user', content: injected }],
  })
  assert.ok(r)
  assert.match(r.agent_input_hash, /^[a-f0-9]{64}$/)
  assert.equal(r.injection_hash, sha256Text(injected))
  assert.equal(r.injection_hash_match, true)
  assert.equal(r.injection_present, true)
  assert.equal(r.input_tokens, null)
  const lines = fs.readFileSync(path.join(root, 'llm-receipts.jsonl'), 'utf8').trim().split('\n')
  assert.equal(lines.length, 1)
  assert.equal(JSON.parse(lines[0]).agent_input_hash, r.agent_input_hash)
})

test('L3 receipt：实际请求不含注入段时 match=false', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-receipt-'))
  noteInjection('s2', '【本轮唤起】\n- l49')
  const r = recordLlmReceipt(root, { provider: 'p', model: 'm', sessionId: 's2', messages: [{ role: 'user', content: '别的' }] })
  assert.equal(r.injection_hash_match, false)
})

test('L3 receipt：注入段后面追加用户问题仍能匹配', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-receipt-'))
  const injected = '【本轮唤起】\n- l49 兄妹排障法：路径参考'
  noteInjection('s3', injected)
  const r = recordLlmReceipt(root, {
    provider: 'p', model: 'm', sessionId: 's3',
    messages: [{ role: 'user', content: injected + '\n用户问题：继续' }],
  })
  assert.equal(r.injection_hash_match, true)
  assert.equal(r.injection_present, true)
})

test('L3 receipt：历史里有多段注入时取最后一段', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-receipt-'))
  const oldBlock = '【本轮唤起】\n- old 旧'
  const newBlock = '【本轮唤起】\n- new 新'
  noteInjection('s4', newBlock)
  const r = recordLlmReceipt(root, {
    provider: 'p', model: 'm', sessionId: 's4',
    messages: [{ role: 'user', content: oldBlock + '\n继续\n' + newBlock + '\n用户问题' }],
  })
  assert.equal(r.injection_hash_match, true)
  assert.equal(r.injection_present, true)
})

test('L3 usage receipt：记录 provider inputTokens，不填估算值', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-receipt-'))
  const r = recordLlmUsage(root, 'req-1', { inputTokens: 1234, outputTokens: 56, cacheReadTokens: 100, cacheWriteTokens: 0 })
  assert.equal(r.input_tokens, 1234)
  const line = JSON.parse(fs.readFileSync(path.join(root, 'llm-receipts.jsonl'), 'utf8').trim())
  assert.equal(line.kind, 'usage')
  assert.equal(line.input_tokens, 1234)
})

test('L3 usage：缺失字段保留 null，不填 0', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-receipt-'))
  const r = recordLlmUsage(root, 'req-null', { inputTokens: 7 })
  assert.equal(r.input_tokens, 7)
  assert.equal(r.cache_read_tokens, null)
  assert.equal(r.cache_write_tokens, null)
  assert.equal(r.output_tokens, null)
})
test('L3 usage：同 request_id 重复相同 usage 去重，冲突显式记录', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-receipt-'))
  const a = recordLlmUsage(root, 'req-dup', { inputTokens: 10 })
  const b = recordLlmUsage(root, 'req-dup', { inputTokens: 10 })
  assert.equal(b, null)
  const c = recordLlmUsage(root, 'req-dup', { inputTokens: 11 })
  assert.equal(c.input_tokens, 11)
  const lines = fs.readFileSync(path.join(root, 'llm-receipts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(lines.filter(x => x.kind === 'usage').length, 1)
  assert.equal(lines.filter(x => x.kind === 'usage_conflict').length, 1)
})

test('仅以当前 runtime-context 验证注入，不误认用户引用或旧快照', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-context-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const block = '【本轮唤起】\n- l01'
  const snap = content => ({ source: { kind: 'runtime-context' }, content })
  const quote = { source: { kind: 'user' }, content: block }
  noteInjection('ctx', block)
  const check = messages => recordLlmReceipt(root, { sessionId: 'ctx', messages })
  assert.equal(check([snap(block), quote]).injection_hash_match, true)
  assert.equal(check([snap(block), snap('empty'), quote]).injection_present, false)
  assert.equal(check([quote]).injection_present, false)
})

test('新请求只查新增区间，交错写入、重载、坏行和换文件后仍可去重', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-offset-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = path.join(root, 'llm-receipts.jsonl')
  fs.writeFileSync(file, 'x'.repeat(65528) + '\n')
  const a = recordLlmReceipt(root, {}).request_id
  const b = recordLlmReceipt(root, {}).request_id
  const usage = { inputTokens: 24 }
  assert.ok(recordLlmUsage(root, b, usage))
  fs.appendFileSync(file, 'broken\n')
  assert.ok(recordLlmUsage(root, a, usage))
  assert.equal(recordLlmUsage(root, b, usage), null)
  const fresh = await import('../lib/llm-receipts.js?reload')
  assert.equal(fresh.recordLlmUsage(root, a, usage), null)
  fs.renameSync(file, file + '.old')
  fs.writeFileSync(file, JSON.stringify({ kind: 'usage', request_id: a, input_tokens: 24,
    output_tokens: null, cache_read_tokens: null, cache_write_tokens: null }) + '\n' + ' '.repeat(70000) + '\n')
  assert.equal(recordLlmUsage(root, a, usage), null)
  fs.truncateSync(file)
  assert.ok(recordLlmUsage(root, a, usage))
  assert.equal(recordLlmUsage(root, a, usage), null)
})
