/**
 * 【L2 · 2026-10-15】契约裁决的**机械验证**（⛔ 不许停在散文断言）
 *
 * 三条裁决（Teddy 拍）：
 *   L2-T1 `expires` 为正、`valid_to` 只读别名
 *   L2-T2 `temporal_state` 为准、`status` 只读溯源
 *   **终态判据**：判"到期/能不能用"只准 `temporalState` 一个出口
 *
 * ⚠️ 判据射程（Teddy 拍 A2）：**只管"能不能用"的决策点**；
 *    展示/统计/UI 读 `status` 是允许的，**豁免必须写明理由**。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

const ROOTC = process.cwd()
const CONTRACT = fs.readFileSync(path.join(ROOTC, 'src', 'contract', 'fields.ts'), 'utf-8')

test('L2-T1 契约里 expires 是"正"、valid_to 是"只读别名"', () => {
  const ex = /name: 'expires'[\s\S]*?why: '([^']+)'/.exec(CONTRACT)?.[1] ?? ''
  const vt = /name: 'valid_to'[\s\S]*?why: '([^']+)'/.exec(CONTRACT)?.[1] ?? ''
  assert.match(ex, /正名/, `expires 的契约要标为"正"：现在是「${ex}」`)
  assert.match(vt, /只读别名/, `valid_to 的契约要标为"只读别名"：现在是「${vt}」`)
})

test('L2-T2 契约里 status 标了"只读溯源"且指向 temporalState', () => {
  const st = /name: 'status'[\s\S]*?why: '([^']+)'/.exec(CONTRACT)?.[1] ?? ''
  assert.match(st, /只读溯源/, `status 要标"只读溯源"：现在是「${st}」`)
  assert.match(st, /temporalState|temporal_state/, 'status 的契约要指向 temporal_state（否则读者不知道去问谁）')
})

test('L2-终态判据：判"到期"只准 temporalState（决策点），豁免带理由', () => {
  // ⛔ 豁免（每条都有理由，⛔ 不许无理由放行）：
  //   · policy.ts            —— `temporalState` 本体 = 唯一判定出口
  //   · hot-invalidation.ts  —— `expiryOf` 算的是**到期时刻（值）**，不是"能不能用"的决策 ⇒ 不在射程
  //   · client/**            —— **展示/统计/UI**（A2 明确允许）
  const ALLOWED_FILES = new Set(['policy.ts', 'hot-invalidation.ts'])
  const offenders = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!/\.(ts|tsx)$/.test(e.name)) continue
      const rel = path.relative(path.join(ROOTC, 'src'), p)
      if (rel.startsWith('client' + path.sep)) continue          // 展示层豁免（A2）
      if (ALLOWED_FILES.has(e.name)) continue
      const src = fs.readFileSync(p, 'utf-8')
      src.split('\n').forEach((line, i) => {
        if (/\.status\s*===\s*'expired'|status\s*===\s*'expired'/.test(line)) {
          offenders.push(`${rel}:${i + 1}: ${line.trim().slice(0, 76)}`)
        }
      })
    }
  }
  walk(path.join(ROOTC, 'src'))
  assert.deepEqual(offenders, [],
    '⛔ 这些**决策点**自己拿 `status` 判"到期" —— 终态判据要求经 `temporalState`：\n' + offenders.join('\n'))
})

test('L2-兼容：valid_to 仍在契约里（⛔ 不删盘上契约）', () => {
  assert.match(CONTRACT, /name: 'valid_to'/, 'valid_to 必须仍在契约里（只读别名，旧代码继续读得到）')
})

// ══ 【L2 · 迁移第九件】活性哨兵（2026-10-15 生产事故逼出来的）═══════════════
// 事故：记忆系统静默缺席 35 分钟，零告警；账本断档 1h50m 而它零读取方 ⇒ 断档永远没人发现。
// ⇒ "写者死了"与"冻结成功"看起来一模一样 ⇒ 迁移窗口的"冻结"不可判定。
test('L2-哨兵①：写入静默超阈值 ⇒ 红（造一个 30 小时没写的容器）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-'))
  const stale = new Date(Date.now() - 30 * 3600_000)
  fs.writeFileSync(path.join(tmp, 'injection-ledger.jsonl'), '{}\n')
  fs.utimesSync(path.join(tmp, 'injection-ledger.jsonl'), stale, stale)
  const r = spawnSync('node', ['scripts/aliveness-check.mjs', '--root', tmp], { encoding: 'utf-8' })
  assert.equal(r.status, 1, '30 小时没写必须红：' + r.stdout + r.stderr)
  assert.match(r.stderr + r.stdout, /写入静默/, '要说清是"写入静默"而不是笼统失败')
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('L2-哨兵②：见证文件一个都没有 ⇒ 红（不许把"全缺"当绿）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-empty-'))
  const r = spawnSync('node', ['scripts/aliveness-check.mjs', '--root', tmp], { encoding: 'utf-8' })
  assert.equal(r.status, 1, '空目录必须红：' + r.stdout + r.stderr)
  assert.match(r.stderr + r.stdout, /一个都不存在/, '要说清"见证文件全缺"')
  fs.rmSync(tmp, { recursive: true, force: true })
})
