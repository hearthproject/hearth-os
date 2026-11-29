# Multimodal end-to-end（2026-11-29）

## 覆盖链路

`apps/server/src/multimodal-e2e.test.ts` 用一条测试串起：

1. `POST /api/attachments` 上传 PNG（multipart）。
2. 内容寻址 blob：`GET /api/blobs/:id` 返回 `image/png`，文件名等于 sha256。
3. `runAgent` 以 `initialUserParts` 把上传图送入模型；fake OpenAI 服务在第一次请求中收到 `image_url`。
4. 模型返回 `screen_capture` 工具调用；工具返回 image part。
5. 第二次模型请求收到工具图片（OpenAI Chat 以一条附加 user image 消息表达）。
6. 运行结束后关闭 journal，再通过 `replayJournalMessages` 从磁盘重放，工具消息仍带 image part。

## 命令

```powershell
cd D:\App\hearth-os
npx vitest run apps/server/src/multimodal-e2e.test.ts
```

## 结果

1 个测试通过。不调用真实模型、不调用真实桌面截图；使用 fake HTTP model 与固定 PNG fixture。

## 限制

- 测试验证的是 runtime + journal 的持久化，不是浏览器 DOM 的真实拖拽；UI 上传路径由 `chat-routes.test.ts` 的 multipart 用例覆盖。
- 真实 provider 的图片编码差异仍由 `model-client-protocols.test.ts` 的请求体断言覆盖。
