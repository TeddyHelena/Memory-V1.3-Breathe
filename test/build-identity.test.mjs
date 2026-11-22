import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { buildIdentity, captureBuild } from '../lib/build-identity.js'

/**
 * D0 · 部署状态物化：**"现在跑的是哪一版"要能机械回答**。
 *
 * 为什么单独立一条（2026-10-09，实测踩过）：
 *   插件目录是软链、`lib/` 就是生产加载路径 ⇒ **改了盘上的代码、不重启等于没改**。
 *   而 `/selftest` 的 `product` 块是**硬编码字面量** ⇒ 它回答的是"这版代码自称是谁"，
 *   答不了"盘上和进程内是不是同一个构建"。那次我改了 `lib/` 之后，
 *   唯一能发现进程还是旧的办法，是**人工去比 productVersion 字符串**。
 *
 * 判据（四条，缺一不可）：
 *   ① 可复现：同样的盘算两次哈希必须相同；
 *   ② 敏感：改一个字节 ⇒ 哈希必须变（否则 stale 检测是假的）；
 *   ③ 诚实：清单里找不到的文件必须**如实列出**，⛔ 不许静默跳过；
 *   ④ **阳性对照**：capture 之后不动盘 ⇒ `stale` 必须是 `false`（别写成永远 true）。
 */

// ⛔ 引用模块导出的同一份清单：测试里再抄一份必然分叉（第一版就抄错了一个文件名）

const REAL_LIB = path.join(import.meta.dirname, '..', 'lib')

/**
 * 夹具 = **真实 lib/ 的一份拷贝**（⛔ 不另造一份"我以为的产物清单"）。
 * 为什么：第一版测试自己抄了一份文件名清单，于是**清单写错时单测全绿**
 * （实测：清单写 `ingestion.js`、真名 `ingest.js` ⇒ 模块漏哈希，只有真身验收抓到）。
 * 拿真实产物当夹具之后，"清单 vs 真实产物"这条判据才真的咬得住。
 */
function fixture(mutate = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-build-'))
  fs.cpSync(REAL_LIB, dir, { recursive: true })
  mutate(dir)
  return dir
}

test('① 可复现：同一份盘算两次，哈希相同', () => {
  const dir = fixture()
  assert.equal(captureBuild(dir).hash, captureBuild(dir).hash)
})

test('② 敏感：改一个字节，哈希必须变（否则 stale 检测是假的）', () => {
  const dir = fixture()
  const before = captureBuild(dir).hash
  fs.appendFileSync(path.join(dir, 'container.js'), '\n// 改一字节\n')
  assert.notEqual(captureBuild(dir).hash, before, '改了内容哈希却没变 —— stale 检测形同虚设')
})

test('③ 诚实：找不到的产物必须如实列出（不许静默跳过）', () => {
  const dir = fixture((d) => fs.rmSync(path.join(d, 'route', 'gate.js')))
  const b = captureBuild(dir)
  assert.deepEqual(b.missing, ['route/gate.js'], `缺失清单不对：${JSON.stringify(b.missing)}`)
  assert.ok(b.files >= 10, `计数应仍然可观（少一个而已），实际 ${b.files}`)
})

test('④ 阳性对照：capture 之后不动盘 ⇒ stale 必须是 false', () => {
  const dir = fixture()
  const captured = captureBuild(dir)
  const id = buildIdentity(dir, captured)
  assert.equal(id.stale, false, `没动盘却报 stale —— 那会天天喊"要重启"`)
  assert.equal(id.loadedHash, id.diskHash)
})

test('⑤ 盘上换了 ⇒ stale 必须是 true，且两份哈希都留痕', () => {
  const dir = fixture()
  const captured = captureBuild(dir)
  fs.appendFileSync(path.join(dir, 'index.js'), '\n// 部署后改了代码\n')
  const id = buildIdentity(dir, captured)
  assert.equal(id.stale, true, '盘上换了却没报 stale —— 这正是"改了没重启"要抓的')
  assert.notEqual(id.loadedHash, id.diskHash)
  assert.ok(id.loadedAt, '必须留下启动时刻')
})

test('⑥ 清单必须与真实产物对得上（这条才抓得住"清单自己写错"）', () => {
  // ⛔ 为什么必须有这条：夹具曾经是"测试自己抄的一份清单" ⇒ 清单写错时全绿。
  //    实测踩过：清单里写着 `ingestion.js`，而真实产物叫 `ingest.js` ——
  //    于是一个模块**完全没进哈希**（它变了 D0 也看不出来），而单测全绿；
  //    抓到它的是真身验收（/selftest → build.missing）。
  //    现在夹具就是真实 lib/ 的拷贝，这条判据才真的咬得住。
  const b = captureBuild(REAL_LIB)
  assert.deepEqual(b.missing, [], `构建清单里有对不上的文件：${JSON.stringify(b.missing)} —— 它们不进哈希 = 改了看不见`)
  assert.ok(b.files >= 10, `参与哈希的文件太少（${b.files}），清单可能被削过`)
})

// ── 【2026-11-22 补】构建哈希必须覆盖**每一个**运行期模块 ──────────────────
// 修前 `BUILD_FILES` 是手写的 18 文件清单，而 `lib/` 有几十个 `.js`：
// `api.js` / `lock.js` / `decay-sweep.js` / `subjects.js` / `idem.js` / `chain-render.js`
// 全在清单外 ⇒ 改这些文件、重新构建，`diskHash` 不动 ⇒ **stale 恒为 false**。
// 实测：当天修 `idem.ts` 后哈希还是 5fd4298d，只能靠手工 grep 才敢确认。
// 这条用例逐个改"以前不在清单里"的模块，任何一个没让 stale 变 true 就算红。
test('⑦ 覆盖全部运行期模块：改任何一个 lib/*.js 都必须判 stale', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-buildid-all-'))
  try {
    fs.cpSync(path.resolve(import.meta.dirname, '..', 'lib'), dir, { recursive: true })
    const captured = captureBuild(dir)
    assert.ok(captured.files >= 40, `覆盖数应接近真实模块数，实际只有 ${captured.files}`)
    for (const rel of ['idem.js', 'api.js', 'lock.js', 'decay-sweep.js', 'subjects.js', 'chain-render.js']) {
      const f = path.join(dir, rel)
      assert.ok(fs.existsSync(f), `夹具里应有 ${rel}`)
      const orig = fs.readFileSync(f, 'utf-8')
      fs.writeFileSync(f, `${orig}\n// build-identity 回归标记\n`, 'utf-8')
      assert.equal(buildIdentity(dir, captured).stale, true, `⛔ 改了 ${rel} 却没判 stale`)
      fs.writeFileSync(f, orig, 'utf-8')
    }
    assert.equal(buildIdentity(dir, captured).stale, false, '⛔ 没改却判 stale：哈希不稳定')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
