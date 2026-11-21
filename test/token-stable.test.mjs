import assert from 'node:assert/strict'
import test from 'node:test'

import { resolveAutoToken } from '../lib/index.js'

/**
 * `apiToken: 'auto'` 的 token **跨重载保持不变**（2026-10-16 · Teddy 拍）。
 *
 * ## 病（真身实测）
 * 修前每次插件 apply 都 `randomBytes(24)` ⇒ 宿主每次重载换 token；
 * 而浏览器页面里 `globalThis.__DSH_MEMORY_TOKEN__` 是**加载那一刻**注入的
 * ⇒ 页面静默失效：面板全空（球 0 节点 ⇒ 连线全无），提示只有一句「缺少或错误的 x-memory-token」，
 * 而面板的「重试」拿的还是旧 token ⇒ 重试也白搭。
 * 用户看到的现象是"更新把界面改坏了"，**实际是鉴权被换掉了**。
 *
 * ## 判据（⛔ 先定后跑）
 *   ① **稳定性**：同一份已有 token 反复取值 ⇒ 恒等于它（这是本条的**牙齿**）
 *   ② 首次（文件缺失）⇒ 生成一个合规新 token
 *   ③ 文件里是垃圾/太短 ⇒ **不许采信**，生成新的（否则等于把任意字符串当 token）
 *   ④ 对照（防"恒返回常量"骗过①）：两个不同的已有值 ⇒ 分别返回各自的值
 */

const HEX48 = /^[a-f0-9]{48}$/

test('① 稳定性：已有合规 token ⇒ 反复取值恒等（跨重载不变的根）', () => {
  const existing = 'a'.repeat(48)
  const a = resolveAutoToken(existing)
  const b = resolveAutoToken(existing)
  const c = resolveAutoToken(existing + '\n')   // 文件里带换行也要能认
  assert.equal(a, existing, '必须原样复用，⛔ 不许重生')
  assert.equal(b, a)
  assert.equal(c, a, '读文件带尾换行 ⇒ 仍要复用同一个')
})

test('② 首次：文件缺失 ⇒ 生成合规新 token', () => {
  const t = resolveAutoToken(null)
  assert.match(t, HEX48, `新 token 必须是 48 位 hex，实际 ${t}`)
  assert.notEqual(resolveAutoToken(null), t, '两次"首次"应当各生成一个（这里是随机源，⛔ 不要求相等）')
})

test('③ 垃圾/太短 ⇒ 不采信，生成新的（⛔ 不许把任意字符串当 token）', () => {
  for (const bad of ['', '   ', 'short', 'not-a-token-!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!', 'zz'.repeat(24)]) {
    const t = resolveAutoToken(bad)
    assert.match(t, HEX48, `输入 ${JSON.stringify(bad)} ⇒ 应当重新生成，实际 ${t}`)
  }
})

test('④ 对照：两个不同的已有值 ⇒ 各自返回各自（防"恒返回常量"骗过①）', () => {
  const x = '1'.repeat(48)
  const y = '2'.repeat(48)
  assert.equal(resolveAutoToken(x), x)
  assert.equal(resolveAutoToken(y), y)
  assert.notEqual(resolveAutoToken(x), resolveAutoToken(y), '⛔ 若两者相等，说明实现是"恒返回某个常量"')
})
