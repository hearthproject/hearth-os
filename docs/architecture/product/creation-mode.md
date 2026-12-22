---
title: 标准模式与创造模式
description: 说明 Hearth 的两种能力模式为什么做成插件贡献、会话与任务如何记录模式、创造模式的自改闭环与失败回滚边界。
---

# 标准模式与创造模式

<p class="lead">标准模式只使用已安装的能力；创造模式允许 Agent 用一句话改造 Hearth 自身。两种模式都不是宿主里的 if 分支，而是 generation 里的 <code>modes</code> 插件贡献。</p>

## 为什么模式要做成插件

Hearth 的能力面已经由固定 generation 决定：工具、提示词、执行器、路由、UI、触发器和运行期工具工厂都是贡献。如果把"标准/创造"写成宿主代码里的开关，每新增一种模式都要改调度器、提示词组装和工具过滤三处，第三方也无法提供自己的模式。

因此模式是一条贡献：`ModeContributionV1` 声明工具 include/exclude、提示词段白名单、`selfModification` 和风险等级。第一方提供 `hearth.mode.standard` 与 `hearth.mode.creation`，第三方插件可以注册自己的模式而不需要改宿主。

| 维度 | 标准模式 | 创造模式 |
|---|---|---|
| 工具面 | 全部已安装工具，不含 `plugin_manager` / `plugin_customize` | 全部已安装工具，含插件管理工具 |
| 提示词 | 全部提示词段 | 原生系统提示词 + 创造模式闭环说明 |
| `plugin_inspect` | 可用（只读） | 可用 |
| 自改权限 | 无 | 有，但仍走审批与 operation 账本 |
| 默认 | 是 | 否 |

## 会话与任务

模式属于会话设置 `capabilityMode`，默认 `standard`。创建任务时写入任务记录 `capability_mode`，生命周期内固定：同一会话下一轮可以换模式，但已经在跑的任务不会中途换工具面。

任务固定 generation，模式只筛选该 generation 的可见面，所以换模式不会产生新的 generation。未知模式 id（插件被移除或拼写错误）不做过滤，调度器写一条 notice 后按默认工具面执行，不会静默放开自改能力。

## 创造模式的闭环

```mermaid
sequenceDiagram
    participant U as 用户
    participant A as Agent（创造模式）
    participant I as plugin_inspect
    participant C as plugin_customize
    participant H as PluginHost
    U->>A: 一句话需求
    A->>I: list_capabilities / get_generation
    I-->>A: Service 签名、工具、事件、slot、诊断
    A->>C: plan + apply_and_probe
    C->>H: 预检、stage、挂载候选 generation、真实 probe
    alt probe 通过
        H-->>C: 新 generation
        C-->>A: generationId + probes
        H->>H: 任务 generation 前移 + 入队 continuation
        A->>A: 本轮结束后自动续跑，新能力直接可用
    else probe 失败
        H->>H: 回滚到应用前 generation
        C-->>A: failed checks + rollback
    end
    A-->>U: 能力说明、使用方法、回滚路径
```

规则：

- 先读真实契约，再写计划；计划里必须带 base generation 与回滚点。
- `plugin_customize` 提供两种动作：`create` 用一句话直达（只给 `goal` 和真正要交付的贡献，宿主按当前 generation 与 profile 补全 manifest、权限、回滚点、插件 id 与代码哈希），`apply_and_probe` 提交完整或部分计划（缺省字段同样自动补全，显式字段仍按原样校验）。
- `codeFiles[].sha256` 可选：省略时宿主按内容计算，填了就必须匹配，篡改仍报 `CODE_FILE_HASH_MISMATCH`。
- 生成的插件代码在本次调用的 staging 目录内构建，其构建随本次工具调用一并获批；第三方包的构建脚本仍需单独批准。
- probe 失败自动回滚，修复重试最多两次；同一任务自动应用最多三次，超出后停下来请求用户确认。
- 应用成功后任务固定到新 generation，并自动续跑一轮；用户在同一个会话里继续对话就能看到新能力。
- 生成代码、构建脚本、新增网络/文件系统权限、密钥访问需要遵守宿主返回的批准要求；声明式低风险变更可以直接应用。
- 创建/修改宿主代码或需要进程内替换的插件必须声明 `restart-required`，不承诺热替换。

## 边界

- 创造模式的插件管理工具只对 `native` 执行器暴露；Codex 与 DeepSeek Harness 执行器按各自能力运行，不注入管理工具。
- 被委派的子 Agent 不继承 `plugin_manager` / `plugin_customize`，只有 Lead 能改 profile。
- 模式插件被禁用后，选择该模式的会话回退到默认工具面并得到 notice，而不是拿到半套能力。
- 回滚恢复 generation、operation 账本状态，以及插件包与 lockfile 快照（最近 10 份）；快照缺失时 generation 仍回滚并写诊断。

## 已验证场景

白盒验收（`apps/server/src/creation-mode.test.ts`）覆盖五种需求与两类失败：

| 场景 | 结果 |
|---|---|
| 「给我加一个 echo_created 工具」（宿主组件夹具） | 应用后任务 generation 前移，续跑一轮后新工具出现在工具面 |
| 「每天 9 点整理周报」 | 生成 cron trigger 与 workflow，续跑后 trigger/workflow 均在固定 generation 中 |
| 「加一段提示词和一个卡片」 | 新提示词段与 UI contribution 在应用后可见 |
| 「加一个 echo_created 工具」但只给一句话 + `index.js`（不写 sha256/manifest 细节） | 宿主补全 worker manifest 并应用，续跑一轮后真实调用该工具返回 `echo:one sentence` |
| probe 失败 | 自动回滚，任务 generation 不变，不写 `plugin.self_modified`，旧能力面继续可用 |
| 标准模式 | 不出现 `plugin_manager` / `plugin_customize`，只有 `plugin_inspect` |

## 一句话入口

插件中心顶部提供「一句话创建能力」：输入一句需求后新建一个创造模式会话并预填这句话。创建走 `plugin_customize.create`，用户只需描述能力，不需要写计划、manifest 或哈希。入口仍遵守本文的审批与回滚边界，也不会把标准模式会话静默升级成可自改。
