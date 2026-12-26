export declare function terms(text: string): Set<string>;
export declare function entryTerms(meta: {
    title?: string;
    summary?: string;
    tags?: readonly string[];
}): Set<string>;
export declare function sharesTerm(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean;
export declare function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number;
