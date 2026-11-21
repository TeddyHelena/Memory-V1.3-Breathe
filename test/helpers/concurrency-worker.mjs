/** 并发沙箱 worker：一个真实 OS 进程，只做一种操作，结果打一行 JSON。 */
import { MemoryContainer } from '../../lib/container.js'
import { MemoryWriter } from '../../lib/writer.js'
import { setPin } from '../../lib/pins.js'
import { SubjectStore } from '../../lib/subjects.js'

const root = process.env.ROOT
const mode = process.env.MODE
const worker = Number(process.env.WORKER ?? 0)
const out = []
const noop = { info() {}, warn() {}, error() {} }

try {
  if (mode === 'pin') {
    for (const id of JSON.parse(process.env.IDS ?? '[]')) {
      try { out.push({ id, result: setPin(root, id, true) }) } catch (e) { out.push({ id, error: String(e?.message ?? e) }) }
    }
  } else if (mode === 'subject') {
    const store = new SubjectStore(root, { log: noop })
    for (const sid of JSON.parse(process.env.SESSIONS ?? '[]')) {
      try { out.push({ sid, id: store.openConversation(sid, `并发会话 ${sid}`) }) } catch (e) { out.push({ sid, error: String(e?.message ?? e) }) }
    }
  } else if (mode === 'update') {
    const container = new MemoryContainer(root)
    container.load({ verify: false })
    const writer = new MemoryWriter(container, { operator: `w${worker}`, useWriteLock: true, lockRetry: { attempts: 6, budgetMs: 800 }, log: noop })
    try {
      const r = writer.update(process.env.TARGET, { content: `并发纠正 worker=${worker}`, reason: '并发测试', source_session: 's', source_message: `m${worker}` })
      out.push({ ok: r.ok, new_id: r.new_id })
    } catch (e) {
      out.push({ ok: false, code: e?.code, error: String(e?.message ?? e) })
    }
  } else {
    throw new Error(`unknown mode: ${mode}`)
  }
  process.stdout.write(JSON.stringify({ worker, out }) + '\n')
} catch (e) {
  process.stdout.write(JSON.stringify({ worker, fatal: String(e?.message ?? e) }) + '\n')
  process.exitCode = 1
}
