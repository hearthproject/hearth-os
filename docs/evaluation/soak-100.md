# 100-session 合成 soak

更新：2026-11-29。脚本：`scripts/soak-100.ts`，命令 `npm run bench:soak`。

## 结果

100 个 session，4 个 in-process worker，每个并发 5；fake model 与 fake tools：

```json
{
  "completed": 100,
  "deadLetters": 0,
  "queued": 0,
  "leased": 0,
  "elapsedMs": 38,
  "throughputPerSecond": 2631.6,
  "queueP50Ms": 26,
  "queueP95Ms": 37,
  "heapUsedMb": 8.7
}
```

报告文件写在 `bench/reports/soak-100.json`（gitignored）；`apps/server/src/soak.test.ts` 用 20 个 session 的缩小版验证脚本可执行并产出合法 JSON。

## 这个数字说明什么

- lease / fencing token / drain / 死信路径在 100 并发 session 下不丢 job；
- 队列延迟 p50/p95 在合成 sleep 下很低，不能外推到真实模型；
- 没有真实 provider、真实工具或沙箱；`realModelCalls` 固定为 0。

## 不能说明什么

- 真实 LLM 的 P95、速率限制和费用；
- 多进程/远程 worker 的 HTTP 序列化成本；
- 大仓库合并、磁盘 IO、SQLite 写锁；
- 长时间运行的内存稳定性（只记录单次快照）。
