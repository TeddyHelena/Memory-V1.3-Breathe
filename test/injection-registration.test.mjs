import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

import { CHANNEL_CONTRACT, auditContract } from '../lib/injection.js'

/**
 * 注入登记的机械审计（V1.2 纪律一：「动态内容永远不进系统提示词」）。
 *
 * ── 为什么必须有它 ────────────────────────────────────────────────
 * 契约表（CHANNEL_CONTRACT）本身有 `auditContract()` 自检，但那只检查**表自己**——
 * 表写得再漂亮，只要**实际注册**跟表不一致就白搭。V1.2 当年就是这么栽的：
 * 设计文档三处写明"main 走用户轮次注入"，实现挂进了 `systemPrompt.section()`，
 * 36 轮里被追加 43 份副本、上下文 53% 是重复。**而当时没有任何自动检查会红。**
 *
 * 本测试把"登记"与"注册"钉在一起：
 *   ① 每一处 `ctx.systemPrompt.section/context` 必须在契约表里有条目（没登记不许注入）
 *   ② 用的 API 必须与契约声明的通道一致（section ⇒ systemPrompt；context ⇒ runtimeContext）
 *   ③ `section()` 上不许挂 volatile（这正是当年那件事：volatile 进系统提示词 = 每轮全价）
 *   ④ 契约表里也不许有"声明了却没人注册"的僵尸条目
 *
 * 判据来源：提案 §四-1「把它扩到写路径与工具返回」——写路径与工具返回都不碰系统提示词，
 * 所以真正的落点是把"谁允许往提示词里写"这件事变成会红的检查，而不是靠人记得。
 */

const SRC = path.join(import.meta.dirname, '..', 'src')

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'client') continue // 客户端 bundle 不碰宿主提示词
      walk(p, out)
    } else if (entry.name.endsWith('.ts')) out.push(p)
  }
  return out
}

/** 找出全部 systemPrompt.section/context 注册（AST 口径，别用正则——今天已经栽过一次） */
function findRegistrations() {
  const found = []
  for (const file of walk(SRC)) {
    const text = fs.readFileSync(file, 'utf-8')
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS)
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const api = node.expression.name.text
        const callee = node.expression.expression.getText(sf)
        if ((api === 'section' || api === 'context') && callee.endsWith('systemPrompt')) {
          const arg = node.arguments[0]
          let name = null
          if (arg && ts.isObjectLiteralExpression(arg)) {
            for (const prop of arg.properties) {
              if (ts.isPropertyAssignment(prop) && prop.name.getText(sf) === 'name' && ts.isStringLiteral(prop.initializer)) {
                name = prop.initializer.text
              }
            }
          }
          found.push({
            name,
            api,
            file: path.relative(SRC, file),
            line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          })
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return found
}

const registrations = findRegistrations()
const byName = new Map(CHANNEL_CONTRACT.map((c) => [c.name, c]))

test('契约表自身通过自检（auditContract）', () => {
  assert.deepEqual(auditContract(), [])
})

test('扫描器自检：必须正好扫到那三段（扫不到 = 扫描器坏了，不是代码干净）', () => {
  assert.deepEqual(
    registrations.map((r) => `${r.name}@${r.api}`).sort(),
    ['memory-container:hot@section', 'memory-container:route@context', 'memory-container:voice@section'],
  )
})

test('每一处注入注册都能在契约表里找到（没登记不许注入）', () => {
  assert.ok(registrations.length > 0, '一个注入注册都没扫到 —— 扫描器坏了，不是代码干净')
  const undeclared = registrations.filter((r) => !r.name || !byName.has(r.name))
  assert.deepEqual(
    undeclared.map((r) => `${r.file}:${r.line} [${r.name ?? '（没写 name）'}]`),
    [],
    '有注入段没在 CHANNEL_CONTRACT 里登记',
  )
})

test('注册用的 API 与契约声明的通道一致（section↔systemPrompt，context↔runtimeContext）', () => {
  const bad = []
  for (const r of registrations) {
    const c = byName.get(r.name)
    if (!c) continue
    const want = r.api === 'section' ? 'systemPrompt' : 'runtimeContext'
    if (c.channel !== want) bad.push(`${r.name}: 用 ${r.api}() 注册，契约却声明 channel=${c.channel}`)
  }
  assert.deepEqual(bad, [])
})

test('section() 上不许挂 volatile —— 当年就是这一条（每轮全价重算）', () => {
  const bad = []
  for (const r of registrations) {
    const c = byName.get(r.name)
    if (c && r.api === 'section' && c.stability === 'volatile') {
      bad.push(`${r.name}: volatile 内容挂在系统提示词 section 上（宿主会每轮追加一整份副本）`)
    }
  }
  assert.deepEqual(bad, [])
})

test('契约表里不许有"声明了却没人注册"的僵尸条目', () => {
  const registered = new Set(registrations.map((r) => r.name))
  const zombies = CHANNEL_CONTRACT.filter((c) => !registered.has(c.name)).map((c) => c.name)
  assert.deepEqual(zombies, [], '契约表声明了这些段，但代码里没有对应注册——表在撒谎')
})

test('写路径与工具返回不碰系统提示词（纪律一的适用边界写死在这里）', () => {
  // 写路径（writer/ingest/container）与工具注册（ctx.tools.register）里不许出现 systemPrompt.*
  const offenders = []
  for (const file of walk(SRC)) {
    const rel = path.relative(SRC, file)
    if (!/^(writer|ingest|container|idem|session-buffer|api)\.ts$/.test(rel)) continue
    const text = fs.readFileSync(file, 'utf-8')
    if (/systemPrompt\s*\.\s*(section|context)\s*\(/.test(text)) offenders.push(rel)
  }
  assert.deepEqual(offenders, [], '写路径不得自己往提示词里注入内容（投递只允许在 index.ts 里显式声明后发生）')
})
