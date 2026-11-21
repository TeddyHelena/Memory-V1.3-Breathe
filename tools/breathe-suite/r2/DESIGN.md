# RUN-01-R2 影子实验设计（已拍板）

## 边界
- 不修改生产 Router；A 是真实基线，B/C 只写影子结果。
- 三臂独立：A=原始 Router；B=A 的 L1 候选 + 多目标条件准入；C=子意图独立召回+合并+soft coverage，不读 B 的 gate 结果。
- 单目标/模糊/负向/低置信（<0.7）一律回退 A。

## 意图结构
```json
{"intent_type":"single|multi_aspect|multi_project|multi_project_compare|ambiguous",
 "sub_intents":[],"target_dimensions":[],"project_scope":[],"confidence":0,
 "fallback_reason":null,"source":"rule|model"}
```
- 规则层：连接词、并列对象、比较、否定、显式项目名。
- 模型层：只产出结构，不决定注入；低置信/冲突/缺字段回退规则。
- 校验：sub_intents 必须能映射回原查询，不允许凭空加目标。

## 臂定义
- B：仅对识别为多目标且 confidence≥0.7 的 case，把 L1 已召回且映射到目标的候选加入 main；不补 L1 缺失，不读 C 子查询。
- C：对每个 sub_intent 独立 searchLongterm，合并去重；仅加目标候选；相关性底线=最高分 50%；soft coverage 不做硬配额；不读 B gate 放宽。
- 单目标/负例/模糊：B=C=A。

## 记录
每 case：query、intent（规则/模型/最终）、L1 hits、A/B/C main、drop_reason、coverage、chars、target/noise。
每次运行写 manifest：dataset hash、execution commit、intent mode、hash、repeat。

## 验收（建议阈值，非永久）
单目标 Top1 不降；多目标覆盖 > A；负例拒答不降；Target Precision 降 ≤5pp；新增 non-target ≤1 条/query；平均 Token +≤15%；3 次回放一致。
