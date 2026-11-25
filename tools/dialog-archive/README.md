# dialog-archive —— 对话全量归档（launchd 定时任务）

把 `~/.dsh/sessions` 下的会话原始日志按天归档进 vault 的 `06_对话档案/`：
`raw/` 保原始 zstd 一字不改，`transcripts/` 解码成人话版 md，外加 `INDEX.md`。

**为什么收进仓库**：它是人格自循环的承重件（Helena 每三天从归档里学习），
却一直只活在 `~/Library/Application Support/` 里、没有任何版本历史，改坏了只能翻 `.bak`。

## 三件套分工

| 文件 | 角色 |
|---|---|
| `dialog-archive.js` | 真正干活的 node 脚本（增量依据 = 源文件的 mtimeMs + size） |
| `run-dialog-archive.sh` | launchd 入口包装。只做一件事：**先确认 node 可用**，不可用就大声写进 `archive.log` 再退出非 0 |
| `com.helena.dialog-archive.plist` | launchd 定时（每天 01:00）；重装时供 `launchctl` 使用 |

## 哪些东西不进仓

- `.archive-state.json`（约 1100 条增量指纹）、`archive.log` —— 运行期数据，跟着机器走不跟着仓走。
- `.archive-exclude.txt`（排除名单）—— 里面有会话语义（谁被排除、为什么），属本地数据。
  仓里只放 `.archive-exclude.example.txt` 作格式示例。

## 排除名单（2026-11-25 加）

用户明确说「这段先不要进记忆」时，把 sessionId 写进
`~/Library/Application Support/helena-persona-loop/.archive-exclude.txt`：

```
# 一行一个；# 开头是注释
session-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
```

命中 = **不写 raw、不写 transcript、也不记 state**。不记 state 是有意的：
以后把行删掉，下一轮归档会补档，不会变成永久黑洞。命中会在 `archive.log` 里留一行
`跳过（排除名单）: <id>`，不静默。

## 部署

```bash
tools/dialog-archive/install.sh
```

做的事：先 `node --check` 校验语法，再备份线上旧文件为 `*.bak-<时间戳>`，最后覆盖。
**不会覆盖 `.archive-exclude.txt`**（本地数据）。

重装 launchd（换机器或 plist 丢失时）：

```bash
cp tools/dialog-archive/com.helena.dialog-archive.plist ~/Library/LaunchAgents/
launchctl bootout gui/$(id -u)/com.helena.dialog-archive 2>/dev/null
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.helena.dialog-archive.plist
```

## 回滚

安装时会打印备份名。回滚就是：

```bash
cp -a "~/Library/Application Support/helena-persona-loop/dialog-archive.js.bak-<时间戳>" \
      "~/Library/Application Support/helena-persona-loop/dialog-archive.js"
```

## 已知坑（都是踩过的）

- **依赖必须比被监测对象更稳定**：早先 plist 直接指向 Harness 应用包里的 node，
  应用一升级路径就没了 → launchd 每晚照常触发、进程拉不起来 → **静默停摆 8 天**，
  连一行日志都没有。所以有了 `run-dialog-archive.sh` 这层包装，现在用 `~/.local/bin/node`。
- **"跑失败"和"没跑"必须留下不同的痕迹**：新加任何前置检查，失败都写 `archive.log` 再 `exit 1`。
- 输出目录在 vault 里。别处（如 `persona-loop.sh` 的 python 段）读 `06_对话档案/transcripts`
  曾被系统权限挡住（`Operation not permitted`），那是 macOS TCC 按二进制授权的问题，与脚本逻辑无关。

## 手动补跑

```bash
/Users/admin/.local/bin/node \
  "$HOME/Library/Application Support/helena-persona-loop/dialog-archive.js"
```

幂等：源文件 mtime/size 没变就跳过；重复跑只会补缺口。
