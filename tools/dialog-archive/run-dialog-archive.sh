#!/bin/bash
# ============================================================
# com.helena.dialog-archive 的入口包装
#
# 为什么要有这一层（2026-10-07 补）：
#   原先 plist 直接 exec 应用内部的 node 路径。
#   Harness 升级后那个路径没了 → launchd **spawn 失败** →
#   dialog-archive.js 根本没跑起来 → **连一行日志都没有**。
#   结果：归档静默停摆 8 天（2026-09-28 → 10-06），
#   直到有人顺手核对 .archive-state.json 的 mtime 才发现。
#
#   教训：**"跑失败"和"没跑"必须留下不同的痕迹。**
#   这一层只干一件事：在真正执行前确认依赖可用，不可用就大声写进 archive.log 再退出非 0。
#
# 依赖选择：用 ~/.local/bin/node（独立的 node，不随 app 布局变），
#   而不是应用内部路径 —— 定时任务的依赖必须比被监测对象更稳定。
# ============================================================

set -uo pipefail

APP_DIR="$HOME/Library/Application Support/helena-persona-loop"
LOG="$APP_DIR/archive.log"
NODE="$HOME/.local/bin/node"
SCRIPT="$APP_DIR/dialog-archive.js"

stamp() { date +"%Y-%m-%dT%H:%M:%S%z"; }

if [ ! -x "$NODE" ]; then
  echo "[$(stamp)] ❌ 归档未运行：node 不可执行（${NODE}）—— 请检查 ~/.local/lib/nodejs" >> "$LOG"
  exit 1
fi

if [ ! -f "$SCRIPT" ]; then
  echo "[$(stamp)] ❌ 归档未运行：脚本缺失（${SCRIPT}）" >> "$LOG"
  exit 1
fi

exec "$NODE" "$SCRIPT" "$@"
