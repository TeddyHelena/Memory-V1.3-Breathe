#!/usr/bin/env node
/**
 * memory-cli.mjs —— 候选区人工转正入口（headless 环境可用，不依赖任何前端资源）
 *
 * 用途（TechDesign §13.1）：
 *   list-pending              列出全部候选条目
 *   confirm <id>              转正（默认落到 longterm；opinion 会自动进 hot_order）
 *   discard <id>              丢弃（写墓碑，不进正式记忆）
 *
 * 用法：
 *   node tools/memory-cli.mjs <cmd> [args] --root <容器根目录>
 *   容器根目录也可用环境变量 MEMORY_CONTAINER_ROOT 提供。
 *
 * 纪律：复用 writer.ts 的同一事务方法，不另写旁路写逻辑（TechDesign §13.1）。
 */

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libDir = path.join(here, '..', 'lib')
// 用 file:// URL 包一层：Windows/相对路径下裸路径 import 可能被当成包名解析
const { MemoryContainer } = await import(pathToFileURL(path.join(libDir, 'container.js')).href)
const { MemoryWriter } = await import(pathToFileURL(path.join(libDir, 'writer.js')).href)

const argv = process.argv.slice(2)
const command = argv[0]

/** 解析 --root / --target-layer 之类参数 */
function flag(name, fallback = undefined) {
  const at = argv.indexOf(`--${name}`)
  if (at >= 0 && argv[at + 1] && !argv[at + 1].startsWith('--')) return argv[at + 1]
  return fallback
}

const root = flag('root', process.env.MEMORY_CONTAINER_ROOT)
if (!root) {
  console.error('缺少容器路径：用 --root <目录> 或设置 MEMORY_CONTAINER_ROOT')
  process.exit(2)
}

function usage() {
  console.log(`用法: node tools/memory-cli.mjs <cmd> [args] --root <容器根目录>

命令:
  list-pending                                        列出候选条目
  confirm <id> [--target-layer longterm|archive|hot]  转正（默认 longterm）
  discard <id>                                        丢弃候选`)
}

try {
  const container = new MemoryContainer(path.resolve(root))
  container.load()
  const writer = new MemoryWriter(container, {
    operator: 'cli',
    allowPurge: false,
    log: { info: () => {}, warn: (m) => console.error(`[warn] ${m}`), error: (m) => console.error(`[error] ${m}`) },
  })

  if (command === 'list-pending') {
    const pending = writer.listPending()
    if (pending.length === 0) {
      console.log('（无候选条目）')
    } else {
      console.log(`候选条目 ${pending.length} 条：`)
      for (const item of pending) {
        console.log(`  ${item.id}  [${item.memory_type ?? '未分类'}]  ${item.title}  (updated ${item.created ?? '-'})`)
      }
    }
    process.exit(0)
  }

  if (command === 'confirm') {
    const id = argv[1]
    if (!id) { usage(); process.exit(2) }
    const targetLayer = flag('target-layer', 'longterm')
    const outcome = writer.confirm(id, { targetLayer, operator: 'cli' })
    const hot = outcome.hot_order ? `；已进 hot_order（${outcome.hot_order.after.length} 条常驻）` : ''
    console.log(`✅ 已转正：${id} → ${outcome.layer}${hot}`)
    process.exit(0)
  }

  if (command === 'discard') {
    const id = argv[1]
    if (!id) { usage(); process.exit(2) }
    writer.discard(id, { operator: 'cli' })
    console.log(`✅ 已丢弃候选：${id}（写墓碑，不进正式记忆）`)
    process.exit(0)
  }

  usage()
  process.exit(command ? 2 : 0)
} catch (error) {
  console.error(`❌ 操作失败：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
