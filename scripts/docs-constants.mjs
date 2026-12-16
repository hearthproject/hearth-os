import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const readmePath = join(root, "README.md");
const outputPath = join(root, "docs/reference/runtime-constants.md");

const entries = [
  {
    name: "MAX_SUBAGENTS",
    file: "apps/server/src/subagents.ts",
    meaning: "单个 agent 工具实例可同时在跑的子代理数"
  },
  {
    name: "MAX_TOTAL_SUBAGENTS",
    file: "apps/server/src/subagents.ts",
    meaning: "任务级子代理累计上限（声明值，强制逻辑见 Team v2）"
  },
  {
    name: "MAX_TODOS",
    file: "packages/agent-runtime/src/harness/todo.ts",
    meaning: "运行期 todo 列表最大条数"
  },
  {
    name: "MAX_TODO_ITEMS",
    file: "apps/web/src/components/TodoChecklist.tsx",
    meaning: "Web 端 todo 编辑器最大条数（必须与 MAX_TODOS 一致）"
  },
  {
    name: "MAX_FILES",
    file: "apps/server/src/artifacts.ts",
    meaning: "单个任务可发布的产物文件上限"
  },
  {
    name: "MAX_FILES_PER_TASK",
    file: "apps/server/src/browser-evidence.ts",
    meaning: "单个任务保留的浏览器证据文件上限"
  },
  {
    name: "WECHAT_MAX_FILE_BYTES",
    file: "apps/server/src/im-media.ts",
    meaning: "微信单文件发送上限",
    unit: "bytes"
  },
  {
    name: "DEFAULT_MAX_FILE_BYTES",
    file: "apps/server/src/library/indexer.ts",
    meaning: "资料库单文件索引上限",
    unit: "bytes"
  },
  {
    name: "COMPACT_BUFFER_TOKENS",
    file: "packages/agent-runtime/src/runtime/helpers.ts",
    meaning: "上下文压缩预留缓冲 token",
    unit: "tokens"
  },
  {
    name: "MAX_SELF_MODIFICATIONS_PER_TASK",
    file: "apps/server/src/plugin-host.ts",
    meaning: "创造模式同一任务自动应用插件变更的上限"
  },
  {
    name: "MAX_SNAPSHOTS",
    file: "apps/server/src/plugin-package-snapshot.ts",
    meaning: "插件包与 lockfile 回滚快照保留份数"
  }
];

function parseNumber(expression) {
  const normalized = expression.replaceAll("_", "").replaceAll(" ", "");
  if (!/^[0-9+*()-]+$/.test(normalized)) {
    throw new Error(`Unsupported numeric expression: ${expression}`);
  }
  return Function(`"use strict"; return (${normalized});`)();
}

function formatValue(value, unit = "count") {
  if (unit === "tokens") return `${value} tokens`;
  if (unit === "bytes") {
    if (value >= 1024 * 1024) return `${value} (${(value / 1024 / 1024).toFixed(0)} MiB)`;
    if (value >= 1024) return `${value} (${(value / 1024).toFixed(0)} KiB)`;
  }
  return String(value);
}

function extract(entry) {
  const source = readFileSync(join(root, entry.file), "utf8");
  const pattern = new RegExp(`(?:export\\s+)?const\\s+${entry.name}\\s*=\\s*([0-9_+*()\\s]+);`);
  const match = source.match(pattern);
  if (!match) throw new Error(`Cannot find ${entry.name} in ${entry.file}`);
  return { ...entry, value: parseNumber(match[1]) };
}

function renderTable() {
  const rows = entries.map(extract);
  const lines = [
    "| 常量 | 值 | 含义 | 定义 |",
    "|---|---:|---|---|",
    ...rows.map(
      (row) => `| \`${row.name}\` | ${formatValue(row.value, row.unit)} | ${row.meaning} | \`${row.file}\` |`
    )
  ];
  return lines.join("\n");
}

function renderDocument(table) {
  return `# 运行时常量\n\n> 本页由 \`scripts/docs-constants.mjs\` 从代码生成，请勿手改。运行 \`npm run docs:constants\` 更新，\`npm run docs:constants:check\` 校验漂移。\n\n${table}\n`;
}

const table = renderTable();
const document = renderDocument(table);
const normalize = (text) => text.replace(/\r\n/g, "\n");
const readme = normalize(readFileSync(readmePath, "utf8"));
const begin = "<!-- BEGIN:CONSTANTS -->";
const end = "<!-- END:CONSTANTS -->";
if (!readme.includes(begin) || !readme.includes(end)) {
  throw new Error("README constants markers are missing");
}
const updatedReadme = readme.replace(
  new RegExp(`${begin}[\\s\\S]*?${end}`),
  `${begin}\n${table}\n${end}`
);

if (process.argv.includes("--check")) {
  let stale = false;
  try {
    const currentDoc = normalize(readFileSync(outputPath, "utf8"));
    if (currentDoc !== document) stale = true;
  } catch {
    stale = true;
  }
  if (readme !== updatedReadme) stale = true;
  if (stale) {
    console.error("Runtime constants are stale. Run: npm run docs:constants");
    process.exit(1);
  }
  console.log("Runtime constants are up to date.");
  process.exit(0);
}

writeFileSync(outputPath, document);
writeFileSync(readmePath, updatedReadme);
console.log(`Updated ${outputPath} and README.md`);
