# Hearth Agent 运行时包说明

Hearth 的通用 Agent 内核：工具循环、操作账本、沙箱契约、上下文压缩、checkpoint、cassette replay。

## 安装

在仓库内构建 tarball：

```bash
cd packages/agent-runtime
npm pack
```

在另一个项目：

```bash
npm install /path/to/hearth-agent-runtime-0.9.1.tgz
```

## 最小例子

```js
import { createBuiltinTools, defaultTaskPermissions } from "@hearth/agent-runtime";

const tools = createBuiltinTools();
const permissions = defaultTaskPermissions({
  workspaceRoot: process.cwd(),
  outDir: process.cwd(),
  networkHosts: []
});

console.log(tools.length, permissions.sandboxMode);
```

运行：

```bash
node examples/minimal.mjs
```

## 边界

- 这个包只包含 runtime，不包含 server、Web 控制面或模型供应商适配器。
- `@hearth/core` 已打进 `dist/index.js`；第三方依赖（canvas、pdfjs、exceljs 等）仍由 npm 解析。
- 当前源码版本是 `0.9.1`，尚未发布到公共 npm；GitHub 最新 Release 仍是 `v0.9.0`，本地先用 tarball 安装。
