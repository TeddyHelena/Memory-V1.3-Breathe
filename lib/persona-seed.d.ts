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
/** 由 identity 生成 9 条锚点（顺序即 hot_order 顺序） */
export declare function buildHotAnchors(fields?: {}): {
    title: string;
    summary: any;
    content: string;
}[];
/**
 * 在空容器上种下 9 条 hot 锚点。
 * @returns {{seeded: boolean, reason?: string, ids?: string[]}}
 */
export declare function seedHotAnchors({ container, writer, identity }: {
    container: any;
    writer: any;
    identity: any;
}): {
    seeded: boolean;
    reason: string;
    ids?: undefined;
} | {
    seeded: boolean;
    reason: string;
    ids: any[];
} | {
    seeded: boolean;
    ids: any[];
    reason?: undefined;
};
