# breathe-suite（设计骨架，未实现）

MemoryV1.3-Breathe 全维度能力测试执行器。**当前只建目录与契约，不跑专项测试。**

## 硬约束
- 独立容器 + fake clock；不碰生产。
- 四层证据：GT / 原始召回 / 注入 / Agent 输出，分别落 JSONL。
- Benchmark-Synthetic 与 Benchmark-Real 分开评分，不混总算。
- 数据集只读；执行器不许回写 expected/。
- 固定模型、Prompt、Embedding/Reranker/QueryRewrite 版本；跨模型单开轮。
- 每个 P0/P1 修复进 `regression/`；随机抽用例重复 3 次。

## 计划命令
```bash
node run.mjs --suite A --case A1-01 --dataset synthetic
node run.mjs --suite D --case D2-01 --fault
node report.mjs --run reports/<runid>
```

## 产出
`reports/<runid>/{manifest.json,results.jsonl,report.md,dashboard.html}`
