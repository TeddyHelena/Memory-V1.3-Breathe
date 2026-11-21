# 安装 Memory-V1.3-Breathe（1115）

> 给 DSH 助手看的安装指令。附件是本条指令 + 一个 zip。
> 目标：把 Breathe 0.16.3 的**手动记忆链**预览版装进本机 DSH。
> 性质：预览包，不是覆盖旧 Breathe 的正式发版；装前必须备份。

## 一、先验包

1. 计算 zip 的 SHA-256，必须等于同目录 `.sha256` 文件里的值。
2. 解压后确认根目录有：
   - `package.json`
   - `lib/index.js`
   - `lib/memory-ui.html`
   - `lib/chains.js`
   - `src/chains.ts`
3. 记录当前 DSH 的 Memory 插件路径（通常是 `~/.dsh/profiles/desktop/node_modules/dsh-memory-container` 的 symlink 目标）。

## 二、备份，不许跳

```bash
TS=$(date +%Y%m%d-%H%M%S)
mkdir -p ~/.dsh/backups
tar -czf ~/.dsh/backups/memory-profile-$TS.tgz -C ~/.dsh/profiles/desktop cordis.patch.yml
tar -czf ~/.dsh/backups/memory-container-$TS.tgz -C "$HOME/Documents/Obsidian Vault/00_记忆系统" dsh-memory-container
readlink ~/.dsh/profiles/desktop/node_modules/dsh-memory-container > /tmp/memory-old-target
```

## 三、停 DSH

让用户 **Cmd+Q 完全退出** DSH。  
不要只关窗口；不要在有写入进行时替换插件。

## 四、解压到独立目录

```bash
DEST="$HOME/Desktop/Harness/plugin-dev/dsh-memory-container-breathe-1115"
rm -rf "$DEST"
mkdir -p "$DEST"
unzip -q "/path/to/Memory-V1.3-Breathe（1115）.zip" -d /tmp/breathe-1115
rsync -a "/tmp/breathe-1115/Memory-V1.3-Breathe（1115）/" "$DEST"/
ln -sfn "$HOME/Desktop/Harness/plugin-dev/dsh-memory-container/node_modules" "$DEST/node_modules"
```

## 五、切 symlink

```bash
ln -sfn "$DEST" ~/.dsh/profiles/desktop/node_modules/dsh-memory-container
readlink ~/.dsh/profiles/desktop/node_modules/dsh-memory-container
```

必须指向 `$DEST`，不是旧目录。

## 六、重启后验收

1. 让用户重新打开 DSH，点左侧「记忆」→「记忆链」。
2. 确认：
   - 链标签区可上下滚动，不挤左侧「系统」；
   - 「＋ 新建链」按钮无边框、和标签同一套样式；
   - 右上角刷新是矢量图标，不是「刷新」两个字；
   - 新建一条测试链，空链显示「还没有记忆」；
   - 删除测试链后，记忆条目数量不变。
3. 不要修改 `chains.json` 或 `index.json` 来“修”显示问题。

## 七、回滚

```bash
OLD=$(cat /tmp/memory-old-target)
ln -sfn "$OLD" ~/.dsh/profiles/desktop/node_modules/dsh-memory-container
tar -xzf ~/.dsh/backups/memory-container-$TS.tgz -C "$HOME/Documents/Obsidian Vault/00_记忆系统"
```

回滚后 Cmd+Q 重启。旧容器覆盖会丢掉安装后新增的记忆，回滚前先确认。

## 八、停止条件

遇到以下情况停手并报告，不要硬改：

- SHA 不匹配；
- 解压后缺 `lib/chains.js`；
- 当前已有进行中的记忆写入；
- 容器目录不是 `00_记忆系统/dsh-memory-container`；
- 重启后链页报 `链注册表不可用`。
