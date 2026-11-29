# ADR-0003：内容寻址 cassette 与 strict replay

## Context

Agent 行为受模型、提示词、工具结果、环境共同影响。只存聊天记录无法复现；只存模型输出无法解释工具差异。面试和排障都需要“同输入同行为”的可验证重放。

## Decision

1. cassette 以内容哈希寻址：模型请求、响应、工具调用、工具结果、环境摘要分别存 blob。
2. replay 默认 strict：命中缺失/哈希不符即失败，不静默调用真实模型。
3. divergence 分 13 类（模型、提示词、工具 schema、工具结果、环境、时间、随机、权限、预算、上下文压缩、执行器、版本、未知）。
4. 归因用 A/B：固定其他变量，只替换一个维度，输出 divergence 分类。

## Consequences

- 存储增长受内容去重控制，但需要 GC 策略和配额。
- strict replay 会让“小改动”也失败，必须提供 `--allow-divergence` 的显式诊断模式，不能默认放宽。
- 不能承诺“任意模型可重放”；只承诺“cassette 覆盖的输入可重放”。

## Exit criteria

当 replay 无法解释某类差异时，新增 divergence 类别并补回归案例，而不是把它归为 unknown。
