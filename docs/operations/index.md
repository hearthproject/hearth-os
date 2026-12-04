---
title: 运维
description: 可观测性、容量、GPU 调度与运行维护。
---

# 运维

本分类面向部署和长期运行 Hearth OS 的读者，讲“怎么观察、怎么扩容、怎么维护”，不重复实现细节。

- [可观测性、Worker 与配额](./observability.md)：span、Prometheus 指标、结构化日志、worker 注册与租户配额。
- [容量与并发](./capacity.md)：单机容量、并发上限、排队与降级。
- [GPU 感知调度](./gpu-scheduling.md)：本地模型和高负载任务下的资源水位控制。
- [运行维护](./runtime-and-maintenance.md)：启动、暂停、备份、清理、升级与故障处理。
