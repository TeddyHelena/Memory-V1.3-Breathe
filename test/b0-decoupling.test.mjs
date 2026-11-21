import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

/**
 * B-0 接线守卫：**会话事件订阅不许被 `verifyUserQuote` 一刀切掉**。
 *
 * 外审第 3 条（当时判为"B 段硬前置"）指出：整段包在 `verifyUserQuote && canListen` 里 ⇒
 * 关掉那个配置，touch 永不落盘（引擎会算在死时间戳上）。
 *
 * 到 C 段之后，同一个开关**连带关掉三件事**，比当初说的更严重：
 *   · `turn/start` 轮次号捕获 ⇒ 账本退化为"集合变了才算一次"；
 *   · **`routeQuery` 捕获 ⇒ 面②（动态段）直接返回空** —— 整个动态召回不工作；
 *   · touch 与投递账本**都不落盘**。
 *
 * 判据（源码级守卫 —— 插件接线脱离宿主没法端到端测，这是本仓既有的 L-2⑥ 同款做法）：
 *   ① 订阅条件必须是 `canListen`；
 *   ② ⛔ 仓里不许再出现 `verifyUserQuote && canListen` 这种把两件事绑一起的写法；
 *   ③ `sessionBuffer.record`（原话比对）**必须**单独被 `verifyUserQuote` 把住
 *      —— 别修成"谁也管不着"；
 *   ④ handler 体内必须仍有 `routeQuery =`：面② 的数据源不许被顺手删掉。
 */

const SRC = path.join(import.meta.dirname, '..', 'src', 'index.ts')
const raw = fs.readFileSync(SRC, 'utf-8')

/**
 * ⛔ 守卫必须看**代码**，不看散文。
 * 实测踩过：第一版直接匹配原文，结果命中的是我在注释里**引用**的那句旧写法
 * （"整段包在 `verifyUserQuote && canListen` 里"），于是守卫对着注释报红。
 * 这里先把注释去掉再判 —— 同时保留原始文本给"取值"类的检查用。
 */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '')
}
const src = stripComments(raw)

/** 取 `ctx.on('session/event', ...)` 那一段（到它的注册名结束） */
function handlerBody(text) {
  const at = text.indexOf("ctx.on('session/event'")
  assert.ok(at > 0, '找不到会话事件订阅')
  const end = text.indexOf("'memory-container.session-buffer'", at)
  assert.ok(end > at, '找不到订阅注册名（结构变了就更新这条守卫，⛔ 别直接删）')
  return text.slice(at, end)
}

test('① 订阅条件必须是 canListen（不是 verifyUserQuote && canListen）', () => {
  assert.match(src, /if \(canListen\) \{\s*\n\s*ctx\.on\('session\/event'/,
    '会话事件订阅的条件不是 canListen —— 有东西又被绑到 verifyUserQuote 上了')
})

test('② 仓里不许再出现把两件事绑一起的写法', () => {
  assert.ok(!/verifyUserQuote\s*&&\s*canListen/.test(src),
    '仍存在 `verifyUserQuote && canListen` —— 那会一刀切掉轮次号/query/落盘三件事')
})

test('③ 原话比对必须单独被 verifyUserQuote 把住（别修成谁也管不着）', () => {
  assert.match(src, /if \(config\.verifyUserQuote\) sessionBuffer\.record/,
    '原话比对没有被自己的开关把住 —— 那是"写入必须指到用户原话"的纪律开关，不能丢')
})

test('④ 面② 的数据源（routeQuery）必须仍在 handler 里', () => {
  const body = handlerBody(src)
  assert.match(body, /routeQuery\s*=/, 'routeQuery 不在 handler 里了 —— 动态段会永远返回空')
  assert.match(body, /injectionLedger\.recordDelivery|router\.flushTouch/,
    'handler 里既没有账本记账也没有 touch 落盘 —— 卷起的那部分又没了')
})
