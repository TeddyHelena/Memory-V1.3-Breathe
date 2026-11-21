#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
会话缓存诊断：JSONL 会话日志 → 缓存指标 JSON

读取（由 session_log_extract.js 解出的）会话日志，逐条 assistant/message 事件取 usage，
统计「缓存命中 / 全失效」分布、逐轮明细、上下文曲线。

用法:
    python3 cache_bench_from_session.py <session.jsonl> [输出.json]
        # 默认输出: $MEMORY_ARCHIVE_DIR/cache-bench-<session前8位>.json

判据（诚实标注）:
  - 缓存全失效 = 该次调用 cacheReadTokens == 0（deepseek 线上报的 prompt_cache_hit_tokens）
  - 成本折算用 cost-meter 价目表；金额是折算值，不是账单原始值（账单看 ledger.json）
"""

import json
import sys
import os
import datetime

# 归档目录：默认取环境变量，其次取当前工作目录下的 archive/（不硬编码任何本机路径）
VAULT_DOCS = os.environ.get("MEMORY_ARCHIVE_DIR") or os.path.join(os.getcwd(), "archive")
# 本机价目表（~/.dsh/storages/cost-meter/ledger.json → config.prices.default）
P_MISS, P_HIT, P_OUT = 0.22, 0.007, 0.66   # ¥ / 百万 token


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    src = sys.argv[1]
    recs, session = [], ""
    with open(src, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                d = json.loads(line)
            except json.JSONDecodeError:
                continue
            if d.get("type") == "session":
                session = d.get("id", "")
            if d.get("type") == "assistant/message":
                recs.append(d)

    turns, series = {}, []
    for i, r in enumerate(recs):
        u = r["data"].get("usage") or {}
        inp = u.get("inputTokens", 0)
        cr = u.get("cacheReadTokens", 0)
        out = u.get("outputTokens", 0)
        tot = inp + cr
        series.append([i, tot, cr, r["time"], r["data"].get("turn")])
        t = r["data"].get("turn")
        e = turns.setdefault(t, {"turn": t, "start": r["time"], "end": r["time"], "calls": 0,
                                 "ctxMax": tot, "missCalls": 0, "missTokens": 0,
                                 "hitTokens": 0, "outTokens": 0})
        e["end"] = r["time"]
        e["calls"] += 1
        e["ctxMax"] = max(e["ctxMax"], tot)
        if cr == 0:
            e["missCalls"] += 1
            e["missTokens"] += inp
        else:
            e["hitTokens"] += cr
        e["outTokens"] += out

    def hm(ms):
        return datetime.datetime.fromtimestamp(ms / 1000).strftime("%m-%d %H:%M")

    turn_list = []
    for t in sorted(turns):
        e = turns[t]
        turn_list.append({
            "turn": t, "start": hm(e["start"]),
            "durMin": round((e["end"] - e["start"]) / 60000, 1),
            "calls": e["calls"], "ctxMax": e["ctxMax"],
            "missCalls": e["missCalls"], "missTokens": e["missTokens"],
            "hitTokens": e["hitTokens"], "outTokens": e["outTokens"],
        })

    miss = sum(x["missTokens"] for x in turn_list)
    hit = sum(x["hitTokens"] for x in turn_list)
    out = sum(x["outTokens"] for x in turn_list)
    calls = sum(x["calls"] for x in turn_list)
    miss_calls = sum(x["missCalls"] for x in turn_list)
    ctx = miss + hit
    cm, ch, co = miss / 1e6 * P_MISS, hit / 1e6 * P_HIT, out / 1e6 * P_OUT

    data = {
        "session": session, "window": [hm(series[0][3]), hm(series[-1][3])],
        "prices": {"miss": P_MISS, "hit": P_HIT, "out": P_OUT},
        "totals": {
            "calls": calls, "missCalls": miss_calls, "ctxTokens": ctx,
            "missTokens": miss, "hitTokens": hit, "outTokens": out,
            "cwr": round(hit / ctx * 100, 1) if ctx else 0,
            "costMiss": round(cm, 2), "costHit": round(ch, 2), "costOut": round(co, 2),
            "costTotal": round(cm + ch + co, 2),
            "missShareOfCost": round(cm / (cm + ch + co) * 100, 1),
            "missShareOfBilled": round(miss / (miss + hit) * 100, 1) if (miss + hit) else 0,
            "avgMissTokens": round(miss / miss_calls) if miss_calls else 0,
            "avgMissCost": round(miss / miss_calls / 1e6 * P_MISS, 4) if miss_calls else 0,
            "counterfactualCost": round(miss / 1e6 * P_HIT, 2),
        },
        "turns": turn_list,
        "series": series,
    }

    dst = sys.argv[2] if len(sys.argv) > 2 else f"{VAULT_DOCS}/cache-bench-{session[:8] or 'session'}.json"
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    print(f"written: {dst}")
    T = data["totals"]
    print(f"  调用 {T['calls']} · 全失效 {T['missCalls']} · 命中率 {T['cwr']}% · "
          f"折算成本 ¥{T['costTotal']}（其中全失效 ¥{T['costMiss']}）")


if __name__ == "__main__":
    main()
