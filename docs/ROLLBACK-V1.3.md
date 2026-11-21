# MemoryV1.3 · 备份与回滚

> Teddy 2026-10-14 交代：「**V1.3 你要做好备份以备随时回滚**」。
> ⛔ 本文的每一步都**演练过**（演练证据见文末）——**没演练过的备份等于没有备份**。

## 一 · 备份在哪

```
~/Desktop/Harness/backups/memory-v13/<时间戳>-<标签>/
├── code.tar.gz        源码（src/test/scripts/docs + 配置 + README）
├── lib.tar.gz         已构建产物（宿主 lib + 客户端包）—— 能回"原样字节"，不依赖重构建
├── container.tar.gz   容器数据（记忆本体）
├── repo.bundle        完整 git 历史（单文件，不依赖原仓库也能 clone 出来）
├── MANIFEST.json      sha256 + 版本 + 提交 + 条目/层分布 + 当时的验收读数
└── （回滚锚点标签）    v1.3-pre-lite-<时间戳>
```

一次约 **48 MB**（其中 `repo.bundle` 46 MB 是全部历史）。

## 二 · 做一份新备份

```bash
cd ~/Desktop/Harness/plugin-dev/dsh-memory-container
node scripts/v13-backup.mjs --label <人话标签> --drill
```

- ⛔ **工作树不干净会被拒绝**（否则"回滚到哪一点"说不清）
- ⛔ **版本读不到会被拒绝**（从 `src/index.ts` 的 `PRODUCT` 唯一真源读）
- `--drill` = 备份完**立刻**恢复到一个临时目录并逐项校验

## 三 · 回滚

### 3.1 只看代码（最常见：Lite 改坏了）

```bash
git checkout <回滚锚点标签>          # 例：v1.3-pre-lite-202610140903
```
查标签：`git tag | grep pre-lite`

### 3.2 代码 + 产物 + 数据，整体回到那一刻

```bash
node scripts/v13-restore.mjs \
  --backup ~/Desktop/Harness/backups/memory-v13/<时间戳>-<标签> \
  --dest   /tmp/v13-restored \
  --verify
```
恢复出来的布局：`/tmp/v13-restored/repo/`（源码+产物）、`/tmp/v13-restored/container/`（数据）。
`--verify` 会做三件事：**哈希校验** → **用恢复出来的 lib 跑真测试** → **恢复出来的容器 load 一遍并对条目数**。

### 3.3 只回数据（代码没动、数据被改坏）

```bash
tar -xzf <备份>/container.tar.gz -C <目标父目录>
```

### 3.4 从零重建仓库（原仓库都没了）

```bash
git clone <备份>/repo.bundle memory-container-restored
```

## 四 · 顺序纪律（⛔ 别跳步）

1. **先校验再解包**：`v13-restore.mjs` 默认这么做 —— 坏备份解出来**比没有更危险**（你以为回去了，其实没有）
2. **先恢复到临时目录**，确认无误再覆盖真身
3. **数据回滚前先给当前数据再做一份备份**（⛔ 别用回滚覆盖掉唯一一份现场）

## 五 · 演练证据（这份备份为什么可信）

```
2026-10-14 09:03 备份 202610140903-pre-lite ｜ 提交 39e389d4 ｜ 包 0.14.0 ｜ 产品 MemoryV1.3（基线 MemoryV1.3）
  ✅ 哈希校验   code / lib / container / bundle 四件 sha256 全部一致
  ✅ 产物可执行 用**恢复出来的 lib** 跑通 71 条测试（decay-wiring + wake）
  ✅ 容器读得开 恢复出来的容器 load({verify:true}) ⇒ 123 条，层 {"hot":10,"archive":24,"longterm":88,"pending":1}
                ⇔ MANIFEST 记录**完全一致**
  ⇒ 结论：这份备份**能回滚**
```

---

*Helena（杨瑾）· 2026-10-14 · 人读版在 vault 同名文件*
