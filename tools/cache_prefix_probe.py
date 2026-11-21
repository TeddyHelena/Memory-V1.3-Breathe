#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
缓存前缀 A/B 探针（打真接口，读 prompt_cache_hit_tokens / prompt_cache_miss_tokens）

用途：验证「系统提示词里放了每分钟变化的内容」会不会让整个前缀的缓存失效。
这是 2026-09-15「时间移出系统提示词」那次改动的**可复现判据**。

实验设计（同一条 user 消息固定不变，只动系统提示词里那一行时间戳）：
  实验组：系统提示词字节恒定（= 当前插件注入体形态，不含时间）
  对照组：头部拼「当前时间」，每次请求按此刻重算（= 改动前的老口径）
每组打 4 次：T1 建缓存 → T2 同分钟复用 → 等 65s 跨分钟 → T3 首打 → T4 同分钟复用
判据：T3 的 prompt_cache_hit_tokens。为 0 ⇒ 整个前缀被按全价重算。

用法：
    python3 cache_prefix_probe.py [--key sk-xxx] [--lines 1500]
    key 来源优先级：--key → $DEEPSEEK_API_KEY → $MEMORY_PROBE_KEY_FILE 指向的文件
    （不硬编码任何本机路径；--lines 控制前缀大小，1500 行 ≈ 5.4 万 token）

2026-09-15 实测结果（54,034 token 前缀）：
    实验组 T1=T2=T3=T4 全部 hit=53,888（99.7%）
    对照组 T1=0、T2=53,888、T3=0、T4=53,888 —— **只要时间戳一变，整个前缀归零**
"""

import argparse
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime
from typing import List, Optional

MODEL = 'deepseek-v4.1-flash-expires-on-0910'
ENDPOINT = 'https://api.deepseek.com/chat/completions'
BASE = ('You are a terse assistant used in a cache-behavior probe. '
        'Reply to exactly one short sentence.')
USER = '回一个字。'


def load_key(explicit: Optional[str]) -> str:
    """key 来源优先级：--key 参数 → $DEEPSEEK_API_KEY → $MEMORY_PROBE_KEY_FILE。"""
    if explicit:
        return explicit
    if os.environ.get('DEEPSEEK_API_KEY'):
        return os.environ['DEEPSEEK_API_KEY']
    path = os.environ.get('MEMORY_PROBE_KEY_FILE')
    if path and os.path.exists(path):
        raw = open(path, encoding='utf-8').read()
        refs = raw.split('refs:', 1)[1].split('records:', 1)[0] if 'refs:' in raw else raw
        m = re.search(r'^\s+DEEPSEEK_API_KEY:\s*(\S+)\s*$', refs, re.M)
        if m:
            return m.group(1)
    sys.exit('没有可用的 API key：用 --key 传入，或导出 DEEPSEEK_API_KEY，'
             '或用 MEMORY_PROBE_KEY_FILE 指向 credentials 文件')


def stamp() -> str:
    n = datetime.now()
    return f'当前时间：{n.year}-{n.month:02d}-{n.day:02d} {n.hour:02d}:{n.minute:02d}（周二）'


def filler(lines: int) -> str:
    """高熵填充：每行唯一编号，避免被 tokenizer 压成几个 token。"""
    return '\n'.join(
        f'Line {i:04d}: cache prefix stability probe material; this paragraph exists only to '
        f'make the prompt long enough that a prefix break shows up plainly in prompt_cache_hit_tokens.'
        for i in range(1, lines + 1)
    )


def call(key: str, sysmsg: str, tag: str) -> dict:
    body = {
        'model': MODEL, 'stream': False, 'max_tokens': 8,
        'messages': [{'role': 'system', 'content': sysmsg}, {'role': 'user', 'content': USER}],
    }
    r = subprocess.run(['curl', '-s', '-m', '180', ENDPOINT,
                        '-H', 'Content-Type: application/json',
                        '-H', f'Authorization: Bearer {key}',
                        '-d', json.dumps(body)], capture_output=True, text=True)
    try:
        d = json.loads(r.stdout)
    except json.JSONDecodeError:
        return {'tag': tag, 'err': r.stdout[:80]}
    if 'error' in d:
        return {'tag': tag, 'err': d['error'].get('message', '?')[:80]}
    u = d['usage']
    return {
        'tag': tag, 't': datetime.now().strftime('%H:%M:%S'),
        'hit': u.get('prompt_cache_hit_tokens', 0),
        'miss': u.get('prompt_cache_miss_tokens', 0),
        'prompt': u.get('prompt_tokens', 0),
    }


def group(key: str, name: str, mutate_stamp: bool, fill: str) -> list[dict]:
    """4 次请求：同分钟两次 → 跨分钟 → 同分钟再一次"""
    rows = []

    def one(tag: str) -> None:
        # 老口径 = 每个模型步重算时间行 ⇒ 这里每次请求都按「此刻」重新拼
        head = f'\n\n{stamp()}\n\n' if mutate_stamp else ''
        rows.append(call(key, f'{BASE}{head}{fill}', tag))

    one('T1')
    one('T2')
    wait = (60 - datetime.now().second) + 3
    print(f'  [{name}] 等 {wait:.0f}s 跨分钟…', flush=True)
    time.sleep(wait)
    one('T3')
    one('T4')
    return rows


def show(name: str, rows: list[dict]) -> None:
    print(f'\n{name}')
    print('   #   时刻       prompt    命中(hit)   缺额(miss)   命中率')
    for r in rows:
        if 'err' in r:
            print(f"   {r['tag']}  ERR {r['err']}")
            continue
        pct = r['hit'] / r['prompt'] * 100 if r['prompt'] else 0
        print(f"   {r['tag']}  {r['t']}  {r['prompt']:7d}  {r['hit']:9d}  {r['miss']:10d}   {pct:5.1f}%")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--key', default=None)
    ap.add_argument('--lines', type=int, default=1500, help='填充行数（1500 ≈ 5.4 万 token）')
    args = ap.parse_args()

    key = load_key(args.key)
    fill = filler(args.lines)

    print('实验组：系统提示词字节恒定（时间已移出）')
    exp = group(key, '实验组', False, fill)
    print('对照组：老口径（头部拼当前时间）')
    ctl = group(key, '对照组', True, fill)

    show('实验组（系统提示词字节恒定）', exp)
    show('对照组（头部拼当前时间，每次重算）', ctl)

    def judge(rows: list[dict]) -> str:
        t3 = next((r for r in rows if r['tag'] == 'T3'), None)
        if not t3 or 'err' in t3:
            return '取不到 T3'
        state = '✅ 命中' if t3['hit'] > 0 else '❌ 全文重算'
        return f"跨分钟首打 hit={t3['hit']:,} / miss={t3['miss']:,}  {state}"

    print('\n判定 →  实验组: ' + judge(exp))
    print('        对照组: ' + judge(ctl))


if __name__ == '__main__':
    main()
