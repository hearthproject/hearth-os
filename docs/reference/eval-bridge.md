---
title: 评测桥接接口
description: Hearth OS 为 hearth-eval 提供的受控任务、trace、产物与评分接口。
---

# 评测桥接接口

Hearth OS 通过一组窄接口把运行时暴露给评测控制面。Eval 不读 OS 数据库，只经 HTTP 创建真实任务、分页读取 trace、取产物和调用评分。

所有 `/api/eval/*` 响应都带 `x-hearth-eval-bridge: 1.0.0`。健康端点额外返回 `bridgeVersion` 与端点清单。

## 健康检查

```http
GET /api/eval/health
```

返回：

```json
{
  "status": "ok",
  "bridgeVersion": "1.0.0",
  "endpoints": [...]
}
```

## 创建受控任务

```http
POST /api/eval/tasks
Content-Type: application/json

{
  "externalRef": "EXP-.../case/rep",
  "title": "任务标题",
  "goal": "目标正文",
  "inputs": [{"kind":"file","label":"input","value":"..."}],
  "expectedOutputs": ["result.md"],
  "executorId": "native",
  "runMode": "offline",
  "outputDir": "...",
  "timeoutMs": 600000,
  "harnessVariantId": "optional",
  "taskKind": "workspace"
}
```

- `externalRef` 幂等：相同 `externalRef` 已存在时返回 `200` 与 `created: false`，不重复创建。
- 新任务返回 `201` 与 `created: true`。
- 校验失败返回 `400 INVALID_EVAL_TASK`；未知 harness variant 返回 `400 UNKNOWN_HARNESS_VARIANT`；创建被业务拒绝返回 `400 EVAL_TASK_REJECTED`。

## 读取任务

```http
GET /api/eval/tasks/:taskId
```

不存在返回 `404 TASK_NOT_FOUND`。

## 取消任务

```http
POST /api/eval/tasks/:taskId/cancel
```

把任务状态置为 `cancelled`，返回更新后的任务。

## 分页读取轨迹

```http
GET /api/eval/tasks/:taskId/trace?afterSeq=0&limit=500
```

`afterSeq` 默认 0，`limit` 默认 500、最大 1000。返回：

```json
{ "taskId": "...", "events": [], "hasMore": false, "nextSeq": 0 }
```

每个事件包含 `seq`、`type`、`payload`、`createdAt`。下一页用上一次的 `nextSeq` 作为 `afterSeq`。

## 读取产物清单

```http
GET /api/eval/tasks/:taskId/artifacts
```

返回 `outputDir` 与 `artifacts`。每项包含 `relativePath`、`mimeType`、`bytes`、`sha256`；文本类且小于 2 MB 的产物附 `content`，二进制只给元数据。

## 模型评分

```http
POST /api/eval/judge
Content-Type: application/json

{
  "taskId": "...",
  "criteria": [{"id":"quality","label":"质量","rubric":"...","points":100}],
  "deterministic": [{"criterionId":"exists","passed":true,"reason":"..."}],
  "locale": "zh-CN"
}
```

- 已提供 deterministic 结果的 criterion 直接采用，不再调用模型。
- 其余 criterion 由绑定的原生模型按 rubric 评分，返回 `criteria`、`overallConfidence`、`usage` 与 `promptHash`。
- 没有绑定模型返回 `409 NO_MODEL_BOUND`；模型调用失败返回 `502 JUDGE_FAILED`。
- 模型未返回的 criterion 记为 `passed: false`、`confidence: 0`，不静默算通过。

## 错误语义

| 状态 | 错误码 | 含义 |
|---|---|---|
| 400 | `INVALID_EVAL_TASK` | 创建任务字段不合法 |
| 400 | `UNKNOWN_HARNESS_VARIANT` | harness variant 不存在 |
| 400 | `EVAL_TASK_REJECTED` | 业务层拒绝创建 |
| 400 | `INVALID_TRACE_QUERY` | trace 分页参数不合法 |
| 404 | `TASK_NOT_FOUND` | 任务不存在 |
| 409 | `NO_MODEL_BOUND` | 评分需要原生模型绑定 |
| 502 | `JUDGE_FAILED` | 模型评分调用失败 |

## 不在这个接口里

没有 operator 操作接口，也没有读取 OS SQLite 的入口。普通任务查看、取消和健康检查由 Eval 的 adapter 通过这组接口完成；审批、人工接管和运行时内部状态仍只在 OS 侧。
