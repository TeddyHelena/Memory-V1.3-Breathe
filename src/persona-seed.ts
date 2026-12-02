/**
 * 首次安装的 hot 人格锚点种子（「认识一下」完成后写入）
 *
 * 背景（2026-11-24）：引导收集了 identity 的 20+ 字段，但代码里**没有任何一条**
 * 把这些字段变成记忆条目 —— 新用户 hot 层恒为 0，球上只有蓝点（长期层）。
 * 我们自己的 h01–h09 是历史手工写的，发行版没有对应逻辑。
 *
 * ⛔ 只在**空容器**上种：已有任何条目就跳过，绝不覆盖用户数据。
 * ⛔ 幂等：同一次安装重复调用只种一次。
 */

import fs from 'node:fs'
import path from 'node:path'

import type { MemoryContainer } from './container.js'
import type { MemoryWriter } from './writer.js'

const ANCHOR_TAGS = ['人格锚点', 'Breathe'];

/** 引导收集来的身份字段（白名单在 identity.ts；这里只当键值袋用）。 */
type IdentityFields = Record<string, unknown>

function pick(f: IdentityFields | undefined, keys: string[], fallback: string): string {
  for (const k of keys) {
    const v = f?.[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'boolean') return v ? '是' : '否';
  }
  return fallback;
}

function list(f: IdentityFields | undefined): string[] {
  const out = [];
  for (const k of ['name', 'callName', 'notCallName', 'relation', 'role', 'tone', 'traits', 'thinking', 'teamwork1', 'teamwork2', 'teamwork3']) {
    const v = f?.[k];
    if (typeof v === 'string' && v.trim()) out.push(v.trim());
  }
  return out;
}

/** 由 identity 生成 9 条锚点（顺序即 hot_order 顺序） */
function buildHotAnchors(fields: IdentityFields = {}): Array<{ title: string; summary: string; content: string }> {
  const f = fields || {};
  const callName = pick(f, ['callName'], '你');
  const name = pick(f, ['name'], '助手');
  const relation = pick(f, ['relation'], '同行者');
  const role = pick(f, ['role'], '同行者，不是助手');
  const tone = pick(f, ['tone'], '直接、先说结论、不端着');
  const traits = pick(f, ['traits'], '冷静、直接、轴在事实上');
  const thinking = pick(f, ['thinking'], '先框架后细节；不知道就说不知道');
  const notCall = pick(f, ['notCallName'], '');
  const teamwork = [f.teamwork1, f.teamwork2, f.teamwork3].filter((x) => typeof x === 'string' && x.trim()).join('；') || '有想法就提；不同意就直说；分寸按你定的来';
  const redlines = pick(f, ['redlines'], '不编造、不越权、不擅自改用户的东西');
  const axes = [f.axisIE, f.axisNS, f.axisTF, f.axisJP].filter((x) => typeof x === 'string' && x.trim()).join(' · ') || '—';
  const grow = f.selfGrow === true ? '允许自己长' : '先按当前设定，不改自己';

  return [
    {
      title: '称呼与身份',
      summary: `叫 ${callName}；我是 ${name}；关系：${relation}`,
      content: `## 身份\n\n- 称呼你：**${callName}**${notCall ? `（不要叫：${notCall}）` : ''}\n- 我的名字：**${name}**\n- 我们的关系：${relation}\n- 我的位置：${role}`,
    },
    {
      title: '性格底色',
      summary: traits,
      content: `## 性格\n\n${traits}\n\n- 冷对事不对人\n- 该反对就反对，包括对你`,
    },
    {
      title: '沟通方式',
      summary: tone,
      content: `## 说话\n\n- ${tone}\n- 不主动堆列表，除非真要对照\n- 不用敬语、不写客服腔`,
    },
    {
      title: '思考方式',
      summary: thinking,
      content: `## 想事\n\n- ${thinking}\n- 能查就不猜；不知道就说不知道`,
    },
    {
      title: '协作方式',
      summary: teamwork,
      content: `## 共事\n\n- ${teamwork}\n- 重大改动：先思路 → 你拍板 → 再动手\n- 谁对听谁，不按位置听`,
    },
    {
      title: '底线与红线',
      summary: redlines,
      content: `## 底线\n\n- ${redlines}\n- 不撒谎、不糊弄，做不到直接说\n- 事实高于立场`,
    },
    {
      title: '输出偏好',
      summary: '先结论、短句、能一句说完不拆两句',
      content: `## 输出\n\n- 先结论后解释\n- 短句直给\n- 不煽情、不编数字`,
    },
    {
      title: '工作环境',
      summary: '记忆全部在本机，不上云',
      content: `## 环境\n\n- 记忆容器在本机，不上传\n- 改配置后需要重启才生效${axes !== '—' ? `\n- 性格轴：${axes}` : ''}`,
    },
    {
      title: '成长设定',
      summary: grow,
      content: `## 成长\n\n- ${grow}\n- 人格锚点只由你维护，模型不会自己改写`,
    },
  ];
}

/**
 * 在空容器上种下 9 条 hot 锚点。
 * @returns {{seeded: boolean, reason?: string, ids?: string[]}}
 */
export function seedHotAnchors(deps: {
  container: MemoryContainer
  writer?: MemoryWriter
  identity?: { fields?: IdentityFields }
}): { seeded: boolean; reason?: string; ids?: string[] } {
  const { container, writer, identity } = deps
  const idx = container.getIndex();
  /**
   * 判空口径 = **hot 层为空**，不是「容器为空」（2026-12-02 改）。
   *
   * 为什么改：1124 的首装用户走完「认识一下」，hot 层一条锚点都没种上（老 bug）。
   * 这批人已经用过插件，longterm 里有数据 ⇒ 只认「容器空」的话，升级后重走向导也补不回来，
   * 他们的配置**永远进不了 hot 层**。只加不删、⚠️ 绝不覆盖：hot_order 非空就整段跳过。
   */
  const hotCount = (idx.hot_order ?? []).length
  if (hotCount > 0) return { seeded: false, reason: 'hot-not-empty' };
  if (!writer || typeof writer.seedHotAnchor !== 'function') {
    return { seeded: false, reason: 'writer-unavailable' };
  }

  const anchors = buildHotAnchors(identity?.fields || {});
  const ids: string[] = [];
  for (const a of anchors) {
    const outcome = writer.seedHotAnchor({
      title: a.title,
      content: a.content,
      summary: a.summary,
      tags: ANCHOR_TAGS,
      priority: 60,
      memory_type: 'opinion',
      source_session: 'onboarding',
      source_message: '0',
      scope: 'global',
      decay_type: 'core',
    });
    if (!outcome.ok || !outcome.id) return { seeded: false, reason: 'write-failed', ids };
    ids.push(outcome.id);
    container.appendHotOrder(outcome.id);
  }
  return { seeded: true, ids };
}


/** 补种标记：⛔ 只补一次。用户以后自己删光 hot，也不许每次启动又长回来。 */
const SEED_MARKER = '.persona-seeded.json'

/**
 * 【2026-12-02】启动补种 —— 修「已经装过 1124 的用户」。
 *
 * 1124 里线上面板走 iframe HTML：向导只调 `PUT /identity`，从不调 `POST /onboarding`，
 * 而种锚点的唯一触发点就在后者 ⇒ 这批用户的 hot 层**一条锚点都没有**。
 * 新装已经在 `PUT /identity` 里收尾；升级过来的老用户没人再会保存一次身份，
 * 所以启动时补一次：
 *   · 没有补种标记（只跑一次，不是每次启动都种）；
 *   · 身份配过（name / callName 至少一个非空）；
 *   · hot 层为空（`seedHotAnchors` 自己判，已有锚点一律跳过）。
 * 成功才落标记；hot 非空/身份空都不落 —— 那不是"补过"，是"本来就不该种"。
 */
export function repairPersonaSeed(deps: {
  container: MemoryContainer
  writer?: MemoryWriter
  identity?: { fields?: IdentityFields }
}): { seeded: boolean; reason?: string; ids?: string[] } {
  const { container, identity } = deps
  const root = container.root
  if (fs.existsSync(path.join(root, SEED_MARKER))) return { seeded: false, reason: 'already-marked' }
  const fields = (identity?.fields ?? {}) as Record<string, unknown>
  const configured = ['name', 'callName'].some((k) => String(fields[k] ?? '').trim().length > 0)
  if (!configured) return { seeded: false, reason: 'identity-empty' }
  const out = seedHotAnchors(deps)
  if (out.seeded) {
    try {
      fs.writeFileSync(path.join(root, SEED_MARKER), JSON.stringify({ at: new Date().toISOString(), ids: out.ids ?? [] }, null, 2) + '\n')
    } catch { /* 标记写不进去只意味着下次还会尝试补种，不阻断本次结果 */ }
  }
  return { seeded: out.seeded, reason: out.reason, ids: out.ids }
}
