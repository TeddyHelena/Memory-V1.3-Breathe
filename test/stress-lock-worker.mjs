#!/usr/bin/env node
/**
 * stress-lock-worker.mjs —— 跨进程写入锁竞争测试的 worker（由 stress3.mjs 拉起）
 *
 * 为什么必须跨进程测：同一进程内的并发 writer 撞不到 `O_EXCL` 的创建语义——
 * 它们共享同一个 JS 事件循环，"同时写"实际上是串行的。
 * 只有**独立进程**才能真正压到文件锁：锁的原子性、陈旧接管、token 归属全在这一层。
 *
 * 参数（由父进程通过 argv 传入）：
 *   --root <容器> --id <worker名> --writes <次数> --rounds <轮数>
 * 输出：一行 JSON（父进程解析）
 */

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'

const here = path.dirname(fileURLToPath(import.meta.url))
const libDir = path.join(here, '..', 'lib')
const argv = process.argv.slice(2)
const flag = (n, d) => {
  const at = argv.indexOf(`--${n}`)
  return at >= 0 && argv[at + 1] !== undefined ? argv[at + 1] : d
}

const root = flag('root')
const workerId = flag('id', 'w')
const perRound = Number(flag('writes', '10'))
const rounds = Number(flag('rounds', '1'))
const holdMs = Number(flag('hold', '0'))   // 可选的锁持有时间（模拟慢写入）

const { MemoryContainer } = await import(pathToFileURL(path.join(libDir, 'container.js')).href)
const { MemoryWriter } = await import(pathToFileURL(path.join(libDir, 'writer.js')).href)

const latencies = []
let ok = 0
let busy = 0
let other = 0
const busyMessages = []

for (let r = 0; r < rounds; r++) {
  // 每轮重新加载：模拟「每个进程独立开工，各自读一次盘」
  const c = new MemoryContainer(root)
  c.load()
  const writer = new MemoryWriter(c, { operator: workerId, useWriteLock: true })
  for (let i = 0; i < perRound; i++) {
    const t0 = performance.now()
    try {
      writer.remember({
        content: `跨进程写入 ${workerId}-${r}-${i}：关于记忆容器写入锁的说明。`,
        title: `跨进程-${workerId}-${r}-${i}`,
        memory_type: 'world',
        source_session: `xp-${workerId}`,
        source_message: `m${r}-${i}`,
      })
      ok++
    } catch (error) {
      const msg = String(error?.message ?? error)
      if (msg.includes('LOCK_BUSY')) {
        busy++
        if (busyMessages.length < 3) busyMessages.push(msg.slice(0, 110))
      } else {
        other++
      }
    }
    latencies.push(performance.now() - t0)
    if (holdMs > 0) await new Promise((r2) => setTimeout(r2, holdMs))
  }
}

process.stdout.write(JSON.stringify({ workerId, ok, busy, other, latencies, busyMessages }) + '\n')
