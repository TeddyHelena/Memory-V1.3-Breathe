# Benchmark-Synthetic

状态：**空骨架，待 B1 前建种子。**
目标：70%～80% 正式评分数据；GT 预置冻结，测试后不许改。

目录：
- `seed/`：项目、任务、版本、时间、约束的种子写入。
- `questions/`：按 A/B/C/D/E/F 编号的问题，与答案分离。
- `expected/`：冻结 Ground Truth。
- `VERSION` / `SHA256SUMS`：冻结后生成。

禁止：把真实用户隐私数据混入；把执行结果写回 expected。
