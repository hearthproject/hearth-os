---
title: '多模态消息与工具输出'
description: 'Hearth 的图片消息、blob 存储、模型协议映射、token 预算与隐私边界。'
---

# 多模态消息与工具输出

图片证据已经端到端可用：聊天上传、blob 存储、模型协议、工具截图、PDF 页面渲染、压缩计账和网页缩略图。真实模型质量不在本页基准范围内，见“限制”。

## 消息模型

`AgentMessage` 保留 `content: string` 作为规范文本字段，并增加可选 `parts`：

```ts
type AgentContentPart =
  | { type: "text"; text: string }
  | {
      type: "image";
      mediaType: string;
      path?: string;
      data?: string;
      alt?: string;
      width?: number;
      height?: number;
      tokens?: number;
    }
  | { type: "file"; mediaType: string; path: string; name?: string };
```

图片可以带本地 `path`（构建请求时读取）或 base64 `data`。这种增量结构避免重写只需要文本的调用点。工具可以附截图，而不必把 base64 嵌进对话文本。

`width`、`height`、`tokens` 是元数据。`estimateImageTokens` 使用常见的高细节公式：

```text
85 + ceil(width / 512) * ceil(height / 512) * 170
```

1920×1080 截图为 2,125 token。尺寸未知时回退到 1,024 token；这个回退刻意保守，让压缩在截图悄悄撑爆上下文窗口之前触发。

工具结果暴露同样的可选 `parts`。运行时把它们复制进 `tool` 消息和 journal，重放与恢复仍保留证据。

## 生产者

| 生产者 | 图片 | 说明 |
|---|---|---|
| `capture_screen` | `desktop.png` | 整个桌面；路径部分含尺寸和 token |
| `browser_screenshot` | `browser-screenshots/page-*.png` | 视口或整页；路径部分 |
| `render_pdf_page` | PNG data part | 按受限宽度渲染一页 PDF，默认 1,440、最大 2,048；适用于没有文本层的扫描件 |
| 聊天上传 | blob URL | `POST /api/attachments` 存内容寻址 blob，消息携带 image part |

`read_document` 仍提取文本层，是原生数字 PDF 的便宜路径。`render_pdf_page` 是扫描件、图表和版式问题的回退。

图片只在服务端构建模型请求时读取，journal 不存第二份字节。页面渲染在内存中完成并返回 base64 data part，不写文件。

## Blob 存储

聊天上传使用内容寻址存储：

- id 是字节的 SHA-256，同一图片上传两次只存一份；
- 保留原文件扩展名用于 `content-type` 检测；
- `GET /api/blobs/:id` 与 `GET /api/attachments/:id` 返回同一份字节，使用 `immutable` 缓存和 `nosniff`；
- 只接受 64 字符小写十六进制 id，触碰磁盘前拒绝路径穿越；
- `prune(referencedIds)` 删除未被引用的 blob。调用方提供活跃 id 集合，没有隐式孤儿清扫。

HTML、SVG、XML 和 JavaScript 附件以 `text/plain` 提供。上传的标记是证据，永远不是可执行内容。

## 协议映射

| 协议 | 用户图片 | 工具图片 |
|---|---|---|
| OpenAI Chat | `image_url` data URL | 工具文本消息加一条用户图片消息 |
| OpenAI Responses | `input_image` | `function_call_output` 数组，含 `input_text` + `input_image` |
| Anthropic Messages | `image` 块，`source.base64` | `tool_result` 内容块 |
| Gemini | `inlineData` part | function response 加一条用户 `inlineData` part |

路径和 data part 在构建请求时都转成 base64 data URL。拒绝图片内容的模型收到纯文本请求，而不是失败轮次；工具文本仍写明文件和尺寸。

## 上下文预算

`estimateMessageTokens` 把图片 `tokens` 与文本一起计算。压缩时旧图片像其他旧工具输出一样被摘要；最近消息保留 parts。压缩不会静默丢掉图片而不留文本占位，恢复的会话仍能知道证据存在。

## 网页渲染

- 聊天气泡把图片附件渲染为缩略图；点击打开工作区预览面板。
- 工作区面板列出附件与产物，共用预览目标。
- Alt 文本是附件名，屏幕阅读器和加载失败仍能识别图片。
- 工具结果图片从任务产物或 blob 路由提供；浏览器永远拿不到原始本地路径。

## 隐私与失败模式

- 图片 part 中的本地路径只在服务端。客户端提供的路径必须授权后才能进入模型适配器。
- 图片可能含个人数据、凭据或客户记录。脱敏只作用于文本，不作用于像素；不要上传任务不需要的截图。
- 图片文件缺失或不可读时降级为文本说明，不崩溃当前轮。
- 不按扩展名猜测不支持的格式；文件按普通附件处理。
- 超大图片由生产者限制（`render_pdf_page` 宽度上限）；聊天上传沿用现有附件大小限制。
- Blob GC 由调用方驱动。从不传活跃 id 集合的部署会一直积累 blob，直到磁盘上限。
- Journal 存 parts 而不是字节，删除 blob 或产物会留下无法解析的引用。界面必须显示不可用状态，而不是坏图。
- 不支持视觉的模型只收到文本。截图的准确率声明需要真实视觉模型运行；本仓只测试请求形状和 token 计账。

## 限制

- 未做真实视觉模型的质量基准；只验证了请求形状、尺寸估算、压缩计账和渲染路径。
- 没有自动 blob 清扫；需要部署方定期调用 `prune`。
- 图片脱敏不是像素级能力；敏感截图必须由用户自行裁剪或不上传。
