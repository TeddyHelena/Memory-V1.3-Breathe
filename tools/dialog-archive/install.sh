#!/bin/bash
# ============================================================
# 把本目录的归档脚本部署到 launchd 实际运行的位置。
#
# 存在理由：源的唯一真源在仓库里（有历史、能回滚），但 launchd 只能跑
# ~/Library/Application Support 下的副本 —— 两边会漂。这个脚本把"漂"变成一次显式操作。
#
# ⛔ 不覆盖 .archive-exclude.txt：那是本地数据（谁被排除、为什么），不进仓。
# ============================================================

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/Library/Application Support/helena-persona-loop"
NODE="$HOME/.local/bin/node"
STAMP="$(date +%Y%m%d-%H%M%S)"

if [ ! -x "$NODE" ]; then
  echo "❌ 找不到可执行的 node：$NODE（先确认 ~/.local/bin/node 存在）" >&2
  exit 1
fi

# 先验语法，再动线上文件 —— 别把坏脚本部署到定时任务里
"$NODE" --check "$HERE/dialog-archive.js"
echo "✓ 语法校验通过"

mkdir -p "$DEST"
for f in dialog-archive.js run-dialog-archive.sh; do
  if [ -f "$DEST/$f" ]; then
    cp -a "$DEST/$f" "$DEST/$f.bak-$STAMP"
    echo "  备份：$DEST/$f.bak-$STAMP"
  fi
  cp -a "$HERE/$f" "$DEST/$f"
done
chmod +x "$DEST/run-dialog-archive.sh"

echo "✓ 已部署到 $DEST"

if diff -q "$HERE/dialog-archive.js" "$DEST/dialog-archive.js" >/dev/null; then
  echo "✓ 线上与仓库一致"
else
  echo "⚠️ 线上与仓库仍不一致，请检查权限" >&2
  exit 1
fi

if [ ! -f "$DEST/.archive-exclude.txt" ]; then
  echo "提示：线上还没有排除名单。需要时把 .archive-exclude.example.txt 复制过去再填。"
fi

echo
echo "回滚：cp -a \"$DEST/dialog-archive.js.bak-$STAMP\" \"$DEST/dialog-archive.js\""
