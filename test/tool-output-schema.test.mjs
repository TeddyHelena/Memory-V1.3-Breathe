import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

/**
 * 工具输出 schema 的机械守卫：**返回值的键必须在声明的 properties 里**。
 *
 * ── 为什么必须有它（2026-10-04，Ryan 那边炸了）────────────────────────
 * 他的 DSH 上调 `memory_load` 得到：
 *
 *   Error: tool "memory_load" returned invalid output:
 *   "value.source_session" is not a declared property (additionalProperties: false);
 *   "value.source_message" is not a declared property
 *
 * 也就是：**工具返回了 schema 里没声明的字段** → 宿主按 `additionalProperties: false`
 * 直接判非法、把结果换成错误。DSH 的输出校验器我们这边也有（`INVALID_TOOL_OUTPUT`），
 * 所以这不是"他机器特殊"，是**这一类错没有任何测试会红**。
 *
 * 为什么之前一直没暴露：返回里有这两个字段的前提是**条目 frontmatter 里有**
 * ——老条目（h01/l48 这种）没有，新建的条目（走 writer 写入、带 source_session）
 * 才有。夹具里放的是老条目，就永远测不出来。**这是"夹具缺陷掩盖真 bug"的又一例。**
 *
 * 判据：对每个 `defineTool({...})`：
 *   ① `execute` 里所有 return 出去的键 ⊆ `output.schema.properties` 的键
 *   ② 展开（`...withoutUndefined({...})`）也要算进来——Ryan 撞的就是这种
 * 只检查静态可判定的部分：动态拼出来的键（如 `...rest`）不会被误报。
 */

const SRC = path.join(import.meta.dirname, '..', 'src', 'index.ts')

/** 从对象字面量里取"直接写出来的键名" */
function keysOfObjectLiteral(node, sf, insideSpread = false) {
  const keys = []
  if (!node || !ts.isObjectLiteralExpression(node)) return keys
  for (const prop of node.properties) {
    if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop) || ts.isMethodDeclaration(prop)) {
      const name = prop.name && ts.isStringLiteralLike(prop.name) ? prop.name.text : prop.name?.getText(sf)
      if (name) keys.push(name)
    } else if (ts.isSpreadAssignment(prop)) {
      // return { ok: true, ...withoutUndefined({ a, b }) } —— 把内层对象字面量的键也算上
      const inner = prop.expression
      const collect = (n) => {
        if (ts.isObjectLiteralExpression(n)) keys.push(...keysOfObjectLiteral(n, sf))
        else if (ts.isCallExpression(n)) { for (const a of n.arguments) collect(a) }
      }
      collect(inner)
    }
  }
  return keys
}

/** return 出去的东西不一定就是裸对象字面量。
 *
 *  2026-10-06（S1 · P0-1b）之后，四个写工具的 return 都长这样：
 *      return withoutUndefined({ ok: true, version: outcome.version, ... })
 *  不认这层包壳，扫描器就"一个 return 都收不到"——**又退化成 10-04 那次假绿**。
 *  所以这里递归拆包：对象字面量、包壳调用、括号表达式都认。 */
function keysOfReturnExpression(expr, sf) {
  if (!expr) return []
  if (ts.isObjectLiteralExpression(expr)) return keysOfObjectLiteral(expr, sf)
  if (ts.isParenthesizedExpression(expr)) return keysOfReturnExpression(expr.expression, sf)
  if (ts.isCallExpression(expr)) {
    const out = []
    for (const a of expr.arguments) out.push(...keysOfReturnExpression(a, sf))
    return out
  }
  return []
}

/** 语法上**保证不是 undefined** 的值表达式。
 *
 *  为什么需要这个判据：第一版收口守卫只会喊"这里有个裸对象"，于是把
 *  `{ ok: false, error: \`条目不存在: ${args.id}\` }` 这类**永远不可能是 undefined**
 *  的错误返回也判成违规。守卫一旦有假阳性，下一个人就会把它关掉——
 *  那比没有守卫更糟。所以这里只认真正有风险的那一类：取值来自变量 / 属性访问 /
 *  下标访问 / 未知函数调用 / 可能返回 undefined 的条件表达式。 */
function isDefinitelyDefined(node, sf) {
  if (!node) return true
  if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return true
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return true
  if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) return true
  if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) return true
  if (ts.isNewExpression(node)) return true
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return true
  if (ts.isPrefixUnaryExpression(node) || ts.isTypeOfExpression(node)) return true
  if (ts.isParenthesizedExpression(node)) return isDefinitelyDefined(node.expression, sf)
  if (ts.isConditionalExpression(node)) {
    return isDefinitelyDefined(node.whenTrue, sf) && isDefinitelyDefined(node.whenFalse, sf)
  }
  if (ts.isCallExpression(node)) {
    // 只放行"返回值必然存在"的调用：收口函数本身，以及几个基础转换。
    const callee = node.expression.getText(sf)
    return ['withoutUndefined', 'String', 'Number', 'Boolean', 'JSON.stringify'].includes(callee)
  }
  return false // 变量 / 属性访问 / 下标 / await / 未知调用 —— 都可能求值为 undefined
}

/** 裸对象字面量里"可能求值为 undefined"的字段；空数组 = 这个对象是安全的。 */
function riskyKeysInObjectLiteral(node, sf) {
  const risky = []
  if (!node || !ts.isObjectLiteralExpression(node)) return risky
  for (const prop of node.properties) {
    if (ts.isSpreadAssignment(prop)) {
      const e = prop.expression
      if (ts.isCallExpression(e) && e.expression.getText(sf) === 'withoutUndefined') continue
      risky.push(`...${e.getText(sf).slice(0, 32)}`)
      continue
    }
    if (ts.isPropertyAssignment(prop) && !isDefinitelyDefined(prop.initializer, sf)) {
      risky.push(`${prop.name.getText(sf)} ← ${prop.initializer.getText(sf).slice(0, 40)}`)
    }
  }
  return risky
}

/** 扫描一份源码，产出 [{tool, declared:[], returned:[]}] */
export function scanToolSchemas(text, fileName = SRC) {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS)
  const tools = []
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.expression.getText(sf) === 'defineTool') {
      const arg = node.arguments[0]
      if (arg && ts.isObjectLiteralExpression(arg)) {
        let name = null
        let declared = []
        const returned = []
        // 【S1 · P0-1b】裸对象 return 里"可能求值为 undefined"的字段：收口必须机械。
        const riskyReturns = []
        for (const prop of arg.properties) {
          // ⚠️ 对象字面量里的 `execute() {}` 是 MethodDeclaration，不是 PropertyAssignment。
          // 2026-10-04 踩过：只认 PropertyAssignment ⇒ 跳过整个 execute ⇒ 一个 return 都收不到
          // ⇒ "没有违规"永远成立（**假绿**）。自检那条测试就是为这个存在的。
          const pname = prop.name && (ts.isStringLiteralLike(prop.name) ? prop.name.text : prop.name.getText(sf))
          if (pname === 'name' && ts.isPropertyAssignment(prop) && ts.isStringLiteralLike(prop.initializer)) {
            name = prop.initializer.text
          }
          if (pname === 'output' && ts.isPropertyAssignment(prop) && ts.isObjectLiteralExpression(prop.initializer)) {
            for (const op of prop.initializer.properties) {
              if (ts.isPropertyAssignment(op) && op.name.getText(sf) === 'schema' && ts.isObjectLiteralExpression(op.initializer)) {
                for (const sp of op.initializer.properties) {
                  if (ts.isPropertyAssignment(sp) && sp.name.getText(sf) === 'properties') {
                    declared = keysOfObjectLiteral(sp.initializer, sf)
                  }
                }
              }
            }
          }
          if (pname === 'execute') {
            const fn = ts.isPropertyAssignment(prop) ? prop.initializer : prop
            const body = fn.body ?? fn
            const record = (expr) => {
              returned.push(...keysOfReturnExpression(expr, sf))
              riskyReturns.push(...riskyKeysInObjectLiteral(expr, sf))
            }
            if (!ts.isBlock(body)) {
              // 写法三：`execute: (args) => <表达式>`
              record(body)
            } else {
              const walk = (n) => {
                // ⚠️ **不下潜到嵌套函数**：`hits.map((h) => ({ id: h.id, ... }))` 里那个对象
                //    不是"工具的返回"。2026-10-06 踩过：下潜之后 memory_search 被误报
                //    7 个"未声明字段"（其实是 hit 的字段）——守卫的假阳性同样会让人把它关掉。
                if (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n)) return
                if (ts.isReturnStatement(n) && n.expression) record(n.expression)
                ts.forEachChild(n, walk)
              }
              for (const stmt of body.statements) walk(stmt)
            }
          }
        }
        if (name) tools.push({ name, declared, returned, riskyReturns })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return tools
}

const text = fs.readFileSync(SRC, 'utf-8')
const tools = scanToolSchemas(text)

// 调试开关（DSH_DEBUG_TOOL_SCHEMA=1）：扫到了什么，肉眼过一遍。
// 有它才能分辨"真的没有违规"和"扫描器什么都没收到"——这两种情况都显示 0 违规。
if (process.env.DSH_DEBUG_TOOL_SCHEMA === '1') {
  console.log(`\n扫描到 ${tools.length} 个工具：`)
  for (const t of tools) {
    const und = [...new Set(t.returned)].filter((k) => !t.declared.includes(k))
    const risky = t.riskyReturns.length ? '⚠ 未收口: ' + t.riskyReturns.join(', ') : ''
    console.log(`  ${t.name.padEnd(18)} 声明 ${String(t.declared.length).padStart(2)} 个字段 | ` +
      `返回 ${String(new Set(t.returned).size).padStart(2)} 个键 | ` +
      `${und.length ? '❌ ' + und.join(',') : '✓ 无未声明'} ${risky}`)
  }
  const ml = tools.find((t) => t.name === 'memory_load')
  if (ml) {
    console.log(`\n  memory_load 声明含 source_session: ${ml.declared.includes('source_session')}` +
      ` | 返回含 source_session: ${new Set(ml.returned).has('source_session')}`)
  }
  console.log()
}

test('扫描器确实读到了 return（收不到 return = 假绿，不是通过）', () => {
  assert.ok(tools.length >= 7, `只扫到 ${tools.length} 个工具，应 ≥7`)
  const withReturns = tools.filter((t) => t.returned.length > 0)
  // current_time 由别的文件注册（或走另一条注册路径），不在本扫描范围内——允许它没有 return，
  // 但**必须有绝大多数工具有 return**，否则就是扫描器坏了（这正是 10-04 那次假绿的形态）。
  assert.ok(withReturns.length >= 6, `只有 ${withReturns.length} 个工具扫到 return（应 ≥6）——扫描器可能又坏了`)
  for (const t of tools) assert.ok(t.declared.length > 0, `${t.name} 没扫到声明的 properties`)
})

test('★ 工具返回的键必须都在声明的 output schema 里（Ryan 那个 bug 的判据）', () => {
  const bad = []
  for (const t of tools) {
    const undeclared = [...new Set(t.returned)].filter((k) => !t.declared.includes(k))
    if (undeclared.length) bad.push(`${t.name}: 返回了未声明的字段 ${undeclared.join(', ')}`)
  }
  assert.deepEqual(bad, [], '检测到"返回值里有 schema 里没声明"的字段：\n  ' + bad.join('\n  '))
})

test('每个工具都要声明 ok（协议字段；error 不是所有工具都返回，不强制）', () => {
  for (const t of tools) assert.ok(t.declared.includes('ok'), `${t.name} 缺少 ok 字段`)
})

test('★ 工具返回必须过 withoutUndefined 收口（值里出现 undefined = 宿主整条拒收）', () => {
  // 为什么这条必须机械：2026-10-06 审计 P0-1 —— 判重吸收分支不带 version /
  // temporal_state，而 `remember` 是**无条件赋值**这两个字段，于是返回里带 undefined，
  // 宿主按 "value is not lossless JSON" 整条拒收，模型看到失败会反复重试，
  // 而**数据副作用其实已经提交**。上方三行注释从 2026-09-30 就写着"不许出现 undefined"，
  // 说明靠注释约束不住分支 —— 只能靠闸门。
  //
  // 判据只认"真的可能为 undefined"的字段（变量 / 属性访问 / 未知调用 / 危险条件式），
  // 字面量、模板串、`...withoutUndefined({...})` 一律放行 —— 守卫不能有假阳性。
  const bad = tools
    .filter((t) => t.riskyReturns.length > 0)
    .map((t) => `${t.name}: ${t.riskyReturns.join(' | ')}`)
  assert.deepEqual(
    bad,
    [],
    '以下工具的返回没有收口，任分支缺字段就会整条被宿主拒收：\n  ' + bad.join('\n  '),
  )
})

test('自检：收口扫描抓得住裸对象里的危险字段（抓不住 = 上面那条也是假绿）', () => {
  const planted = scanToolSchemas(`
    defineTool({
      name: 'bare_tool',
      output: { schema: { type: 'object', properties: { ok: { type: 'boolean' } } }, render: () => [] },
      async execute() { return { ok: true, version: outcome.version } },
    })
  `, 'planted-bare.ts')
  assert.equal(planted.length, 1, '负控失败：连工具都没扫到')
  assert.ok(planted[0].riskyReturns.length > 0, '负控失败：危险字段没被计到 → 上面那条守卫守不住')
})

test('自检：收口扫描不误伤安全写法（假阳性会让守卫被关掉）', () => {
  const safe = scanToolSchemas(`
    defineTool({
      name: 'safe_tool',
      output: { schema: { type: 'object', properties: { ok: { type: 'boolean' }, error: { type: 'string' } } }, render: () => [] },
      async execute(args) {
        if (!args.id) return { ok: false, error: \`条目不存在: \${args.id}\` }
        return withoutUndefined({ ok: true, id: args.id })
      },
    })
  `, 'planted-safe.ts')
  assert.equal(safe.length, 1)
  assert.deepEqual(safe[0].riskyReturns, [], '负控失败：安全写法被误判 → 守卫会被关掉')
})

test('自检：扫描器能抓到人为植入的同类违规（守卫必须会红）', () => {
  const planted = `
    defineTool({
      name: 'fake_tool',
      parameters: { id: { type: 'string' } },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { ok: { type: 'boolean' }, error: { type: 'string' }, title: { type: 'string' } },
        },
        render: () => [],
      },
      async execute() {
        return { ok: true, ...withoutUndefined({ title: 'x', sneaky_field: 'y' }) }
      },
    })
  `
  const [fake] = scanToolSchemas(planted, 'fake.ts')
  assert.ok(fake, '自检：没扫到植入的工具')
  const undeclared = [...new Set(fake.returned)].filter((k) => !fake.declared.includes(k))
  assert.deepEqual(undeclared, ['sneaky_field'], `自检失败：应抓到 sneaky_field，实际 ${JSON.stringify(undeclared)}`)
})
