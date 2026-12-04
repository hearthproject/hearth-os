---
title: '记忆文件'
description: 'Hearth 记忆的 Markdown 真源、目录布局、迁移、手改与回滚。'
outline: false
---

# 记忆文件

<p class="lead">记忆正文默认放在应用数据目录的 <code>memory/</code> 下，一条记忆一个 Markdown 文件。文件是唯一真源；SQLite 只保存可重建的检索索引、事件与审计。</p>

## 目录布局

```text
<DATA_DIR>/memory/
  README.md
  settings.json
  entries/
    preferences/<id>.md
    facts/<id>.md
    projects/<id>.md
    commitments/<id>.md
    experiences/<id>.md
    methods/<id>.md
  versions/<id>/v<version>.md
  conflicts/<id>.md
  recalls/YYYY-MM.jsonl
  forgets/<id>.json
  tombstones/<contentHash>.md
  consolidations/<id>.md
  method-trials/<id>.jsonl
  quarantine/
  .migration.json
  .manifest.json
  MIGRATION.json
```

- `entries/` 是当前记忆；正文就是记忆内容。
- `versions/` 是只追加的历史版本。
- `recalls/` 是召回审计，按月追加 JSONL。
- `forgets/`、`tombstones/` 证明内容已被遗忘，并阻止自动复活。
- `.manifest.json` 只是快速发现变化的派生清单，丢了可以全量扫描重建。

## 文件格式

每条记忆是 YAML frontmatter + Markdown 正文：

```markdown
---
id: <uuid>
kind: preference | fact | project | commitment | experience | method
status: candidate | active | conflict | forgotten | superseded
tier: instructions | curated | episodic | prospective | review
scope: global | project:<id> | chat | delivery | workspace | general
subjectKey: <稳定主题键>
tags: []
source: { type: user, id: null, label: 用户, excerpt: null }
confidence: low | medium | high
sensitivity: normal | sensitive | secret
allowRecall: true
importance: 0.0-1.0
retention: session | 30d | 1y | permanent
contentHash: sha256:...
createdAt: ...
updatedAt: ...
version: 1
---

正文
```

写入顺序：先写临时文件，再原子 rename 到目标路径；条目先更新，版本与审计记录随后追加。事件日志照旧发出，用于审计和 UI 实时刷新。

## 偏好与常驻

- 助手可以用 `propose_memory` 或 `POST /api/memory/propose` 提出候选；候选默认 `status: candidate`、`tier: review`，不会被召回。
- 用户确认一条偏好候选时，它会自动转为 `tier: curated` 并开始常驻注入；确认事实、项目或承诺候选时转为 `tier: episodic`，只在相关时召回。
- 常驻受 `alwaysOnMaxItems` 和 `alwaysOnMaxChars` 双重预算限制，超出预算的偏好不会挤掉规则。
- 用户也可以在卡片上手动切换常驻状态；取消常驻会退回按需召回。

## 手工编辑

- 改正文：视为用户纠正，版本 +1，来源改为“用户手改”，信任提高；重启或点“重建索引”后生效。
- 删除文件：视为遗忘，写 tombstone 和遗忘回执；索引中的记录变为 `forgotten`。
- 新增文件：校验 frontmatter 后作为新记忆进入索引。
- 格式错误：原文件移动到 `quarantine/`，不删除；修正后可以移回 `entries/` 再重建索引。

## 迁移

首次启动时，如果 `memory/.migration.json` 不存在而数据库里有记忆，会：

1. 用 `VACUUM INTO` 备份数据库到 `backups/memory-before-files-<timestamp>.sqlite`。
2. 把记忆、版本、冲突、召回、遗忘回执、墓碑、合并记录和设置导出为文件。
3. 校验文件数量与 ID 集合，写 `.migration.json` 和 `MIGRATION.json`。
4. 之后文件优先；数据库只做索引。

迁移是幂等的：有 marker 时不会重复导出；文件已存在时文件优先，不会被旧数据库覆盖。

## 重建与回滚

- 页面“重建索引”或 `POST /api/memory/reindex`：清空记忆索引表，按文件全量重建；不会改动文件。
- 删除 SQLite 后重新启动：会用空索引启动，再从文件重建，记忆内容和召回审计不丢。
- 旧备份恢复：备份归档现在同时包含数据库和 `memory/` 文件；如果归档里没有文件，会从恢复后的数据库重新导出。
- 回滚到数据库模式：`new MemoryService(service, clock, { storage: "database" })` 只用于应急；正常路径不再使用。

## 相关接口

- `GET /api/memory/storage`：目录、模式、迁移标记、文件/索引条数。
- `POST /api/memory/reindex`：从文件重建索引。
- `GET /api/memory/preview?text=...&scope=chat`：预览下一轮会注入哪些记忆、原因和字符数。
- `POST /api/memory/:id/feedback`：有用/没用。
- `POST /api/memory/:id/supersede`：替代更新，不产生冲突。
- `POST /api/memory/:id/method-decision`：方法试用、采纳、回滚。
