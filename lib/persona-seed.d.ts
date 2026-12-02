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
import type { MemoryContainer } from './container.js';
import type { MemoryWriter } from './writer.js';
/** 引导收集来的身份字段（白名单在 identity.ts；这里只当键值袋用）。 */
type IdentityFields = Record<string, unknown>;
/**
 * 在空容器上种下 9 条 hot 锚点。
 * @returns {{seeded: boolean, reason?: string, ids?: string[]}}
 */
export declare function seedHotAnchors(deps: {
    container: MemoryContainer;
    writer?: MemoryWriter;
    identity?: {
        fields?: IdentityFields;
    };
}): {
    seeded: boolean;
    reason?: string;
    ids?: string[];
};
/**
 * 【2026-12-02】「配置在、但没变成锚点」⇒ 仍然要认识一遍。
 *
 * 这是 1124 老用户**重走向导**的入口：他们的身份早落盘了，
 * 可 hot 层一条锚点都没有（向导从不触发种锚点）。判据三条同时成立才算：
 *   ① 身份配过（name / callName 至少一个非空）；
 *   ② hot 层为空（`hot_order` 里一条都没有）；
 *   ③ 由调用方并入 `onboardingState.needed`（这里只说"该不该补"，不改状态文件）。
 * ⛔ 为什么不顺手在这一步补种：补完 hot 就不再是空 ⇒ 向导永远不弹 ⇒
 *    那 6 题从没落过盘的答案**再也问不回来**。宁可弹一次向导，也不许静默补个残缺人格。
 */
export declare function needsPersonaSeed(container: MemoryContainer, identity?: {
    fields?: IdentityFields;
}): boolean;
export {};
