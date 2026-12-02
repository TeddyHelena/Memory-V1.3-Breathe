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
export declare function repairPersonaSeed(deps: {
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
export {};
