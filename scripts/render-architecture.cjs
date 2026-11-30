const fs = require('fs');

const W = 2400, H = 1720;
const C = {
  bg: '#F4F7FB', panel: '#FBFCFE', card: '#FFFFFF',
  border: '#E4EAF2', borderSoft: '#EBF0F7', ink: '#172033', ink2: '#42506A',
  muted: '#74829A', faint: '#9AA8BD',
  blue: '#2563EB', blueSoft: '#EAF1FE',
  teal: '#0E8587', tealSoft: '#E4F5F4',
  violet: '#6C5BD4', violetSoft: '#F0EDFC',
  amber: '#B4680B', amberSoft: '#FCF0DF',
  slate: '#5B6B84', slateSoft: '#EEF2F7'
};
const FONT = "'Microsoft YaHei UI','Microsoft YaHei','PingFang SC','Noto Sans SC','Segoe UI',sans-serif";
const MONO = "'Cascadia Mono','Consolas','SFMono-Regular',monospace";
const S = [];
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function t(x, y, s, o = {}) {
  const { size = 14, fill = C.ink2, weight = 400, anchor = 'start', family = FONT, opacity = 1, ls = 0 } = o;
  S.push(`<text x="${x}" y="${y}" font-family="${family}" font-size="${size}" fill="${fill}" font-weight="${weight}" text-anchor="${anchor}" opacity="${opacity}"${ls ? ` letter-spacing="${ls}"` : ''}>${esc(s)}</text>`);
}
function r(x, y, w, h, o = {}) {
  const { fill = '#fff', stroke = 'none', sw = 1, rx = 14, opacity = 1, filter = '', dash = '' } = o;
  S.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" opacity="${opacity}"${filter ? ` filter="${filter}"` : ''}${dash ? ` stroke-dasharray="${dash}"` : ''}/>`);
}
function txtW(s, size) {
  let w = 0;
  for (const ch of s) w += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? size : size * 0.56;
  return w;
}
const ICONS = {
  web: '<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M3 9h18M8 4v5"/>',
  chat: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4H6.5A2.5 2.5 0 0 1 4 12.5z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  sync: '<path d="M20 7h-9a5 5 0 0 0-5 5"/><path d="m17 4 3 3-3 3"/><path d="M4 17h9a5 5 0 0 0 5-5"/><path d="m7 20-3-3 3-3"/>',
  gateway: '<path d="M12 2 3.5 7v10L12 22l8.5-5V7z"/><path d="M8 12h8M12 8v8"/>',
  tasks: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="m8 8 1.5 1.5L12 7M8 14l1.5 1.5L12 13"/>',
  schedule: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  shield: '<path d="M12 3 4.5 6v6c0 4.5 3 7.6 7.5 9 4.5-1.4 7.5-4.5 7.5-9V6z"/><path d="m9 12 2 2 4-4"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/><path d="m3 17 9 5 9-5"/>',
  pulse: '<path d="M3 12h4l2-6 4 12 2-6h6"/>',
  plug: '<path d="M9 3v6M15 3v6"/><path d="M6 9h12v3a6 6 0 0 1-6 6 6 6 0 0 1-6-6z"/><path d="M12 18v3"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/>',
  spark: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 17v3M17.5 18.5h3"/>',
  folder: '<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 9h18"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M12.5 15H17"/>',
  gem: '<path d="M7 3h10l4 6-9 12L3 9z"/><path d="M3 9h18M9 3l3 18 3-18"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>',
  db: '<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11M15 9v11"/>',
  key: '<circle cx="8" cy="8" r="4"/><path d="m11 11 8 8M16 16l2-2M19 19l2-2"/>',
  home: '<path d="m3 11 9-8 9 8"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>'
};
function icon(name, x, y, size, color, sw = 1.7) {
  S.push(`<g transform="translate(${x} ${y})" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"><g transform="scale(${size / 24})">${ICONS[name] || ICONS.gateway}</g></g>`);
}
function band(o) {
  const { x, y, w, h, n, title, en, note, accent, soft } = o;
  r(x, y, w, h, { fill: C.panel, stroke: '#E5EBF4', rx: 24, filter: 'url(#bandShadow)' });
  r(x + 22, y + 17, 34, 34, { fill: soft, stroke: 'none', rx: 11 });
  t(x + 39, y + 39, n, { size: 12, fill: accent, weight: 700, family: MONO, anchor: 'middle' });
  t(x + 68, y + 39, title, { size: 21, fill: C.ink, weight: 700 });
  const enX = x + 68 + txtW(title, 21) + 12;
  t(enX, y + 38, en, { size: 10.5, fill: C.faint, weight: 600, ls: 1.3 });
  t(x + w - 24, y + 38, note, { size: 12.5, fill: C.muted, anchor: 'end' });
}
function narrowCard(o) {
  const { x, y, w = 318, h = 116, title, tag, lines = [], accent = C.blue, soft = C.blueSoft, iconName = 'gateway' } = o;
  r(x, y, w, h, { fill: C.card, stroke: C.border, rx: 16, filter: 'url(#cardShadow)' });
  r(x + 16, y + 14, 28, 28, { fill: soft, stroke: 'none', rx: 9 });
  icon(iconName, x + 21, y + 19, 18, accent, 1.8);
  t(x + 52, y + 33, title, { size: 16.5, fill: C.ink, weight: 700 });
  t(x + 52, y + 51, tag, { size: 10.5, fill: C.muted, family: MONO });
  lines.forEach((line, i) => t(x + 16, y + 72 + i * 18.5, line, { size: 13.2, fill: C.ink2 }));
}
function wideCard(o) {
  const { x, y, w = 537, h = 156, title, tag, lines = [], accent = C.blue, soft = C.blueSoft, iconName = 'gateway', featured = false, foot = '', footY = null, sub = '' } = o;
  r(x, y, w, h, { fill: C.card, stroke: featured ? accent : C.border, sw: featured ? 1.7 : 1.1, rx: 17, filter: 'url(#cardShadow)' });
  r(x + 18, y + 14, 36, 36, { fill: soft, stroke: 'none', rx: 11 });
  icon(iconName, x + 24, y + 20, 24, accent, 1.7);
  t(x + 66, y + 38, title, { size: 18.5, fill: C.ink, weight: 700 });
  const tw = txtW(tag, 11) + 18;
  r(x + w - 18 - tw, y + 14, tw, 22, { fill: '#F5F7FA', stroke: '#E7ECF4', rx: 11 });
  t(x + w - 18 - tw / 2, y + 29, tag, { size: 10.8, fill: C.muted, family: MONO, anchor: 'middle' });
  const compact = h <= 130;
  const start = y + (foot ? 68 : (compact ? 66 : 72));
  const step = h <= 130 ? 21 : (foot ? 21 : 23);
  lines.forEach((line, i) => t(x + 18, start + i * step, line, { size: compact ? 13.4 : 14, fill: C.ink2 }));
  if (sub) t(x + 18, y + h - 14, sub, { size: 11.2, fill: C.muted });
  if (foot) {
    const fy = footY === null ? y + h - 36 : footY;
    r(x + 18, fy, w - 36, 24, { fill: '#FFF9EF', stroke: '#EDCF9A', sw: 1, rx: 12, dash: '3 3' });
    t(x + w / 2, fy + 16, foot, { size: 11.3, fill: '#96590A', anchor: 'middle' });
  }
}
function statTile(x, y, value, label, color) {
  r(x, y, 250, 64, { fill: 'rgba(255,255,255,0.82)', stroke: C.borderSoft, rx: 15 });
  t(x + 18, y + 41, value, { size: 23, fill: color, weight: 700 });
  t(x + 78, y + 39, label, { size: 12, fill: C.muted });
}
function arrowLine(x1, y1, x2, y2, o = {}) {
  const { color = C.blue, width = 1.8, dash = '', marker = 'mBlue', opacity = 1 } = o;
  S.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${width}" opacity="${opacity}"${dash ? ` stroke-dasharray="${dash}"` : ''}${marker ? ` marker-end="url(#${marker})"` : ''} stroke-linecap="round"/>`);
}
function arrowPath(d, o = {}) {
  const { color = C.teal, width = 1.8, dash = '', marker = 'mTeal', opacity = 1, fill = 'none' } = o;
  S.push(`<path d="${d}" fill="${fill}" stroke="${color}" stroke-width="${width}" opacity="${opacity}"${dash ? ` stroke-dasharray="${dash}"` : ''}${marker ? ` marker-end="url(#${marker})"` : ''} stroke-linecap="round" stroke-linejoin="round"/>`);
}

S.push(`<defs>
  <linearGradient id="logo" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#12A3A4"/><stop offset="1" stop-color="#2563EB"/></linearGradient>
  <linearGradient id="topline" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0E8587"/><stop offset="0.45" stop-color="#2563EB"/><stop offset="0.75" stop-color="#6C5BD4"/><stop offset="1" stop-color="#B4680B"/></linearGradient>
  <radialGradient id="glowTeal"><stop offset="0" stop-color="#8FDFDC" stop-opacity="0.55"/><stop offset="1" stop-color="#8FDFDC" stop-opacity="0"/></radialGradient>
  <radialGradient id="glowViolet"><stop offset="0" stop-color="#C9C2F4" stop-opacity="0.5"/><stop offset="1" stop-color="#C9C2F4" stop-opacity="0"/></radialGradient>
  <pattern id="dots" width="40" height="40" patternUnits="userSpaceOnUse"><circle cx="1.4" cy="1.4" r="1.4" fill="#C6D2E3"/></pattern>
  <filter id="cardShadow" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#20365F" flood-opacity="0.075"/></filter>
  <filter id="bandShadow" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="5" stdDeviation="12" flood-color="#20365F" flood-opacity="0.045"/></filter>
  <marker id="mBlue" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="#2563EB"/></marker>
  <marker id="mTeal" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="#0E8587"/></marker>
  <marker id="mAmber" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="#B4680B"/></marker>
  <marker id="mSlate" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="#8493A8"/></marker>
</defs>`);

r(0, 0, W, H, { fill: C.bg, rx: 0 });
S.push(`<circle cx="140" cy="30" r="440" fill="url(#glowTeal)"/>`);
S.push(`<circle cx="2290" cy="90" r="430" fill="url(#glowViolet)"/>`);
S.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="url(#dots)" opacity="0.42"/>`);
S.push(`<rect x="0" y="0" width="${W}" height="7" fill="url(#topline)"/>`);

// header
r(64, 74, 46, 46, { fill: 'url(#logo)', rx: 14 });
icon('home', 75, 85, 24, '#FFFFFF', 2.1);
t(124, 61, 'SOURCE-DERIVED ARCHITECTURE · 2026-11-10', { size: 11.5, fill: C.muted, weight: 600, family: MONO, ls: 0.8 });
t(124, 112, 'Hearth 本地代理操作系统', { size: 40, fill: C.ink, weight: 700 });
t(124, 149, '单进程 Fastify 控制平面 · SQLite 事件账本 · 可插拔执行器 · 可审计副作用', { size: 16.5, fill: C.ink2 });
statTile(1530, 76, '1', '本地 Node 进程', C.blue);
statTile(1808, 76, '7', '执行器 ID', C.teal);
statTile(2086, 76, 'v28', 'SQLite schema', C.amber);

// band 1
band({ x: 64, y: 196, w: 1700, h: 192, n: '01', title: '触点与入口', en: 'CHANNELS & CLIENTS', note: '全部经本地回环访问控制平面', accent: C.violet, soft: C.violetSoft });
const b1y = 248, b1h = 116;
narrowCard({ x: 88, y: b1y, w: 318, h: b1h, title: 'React Web 前端', tag: 'apps/web', iconName: 'web', accent: C.violet, soft: C.violetSoft, lines: ['React 18 · Vite · TanStack Query', 'REST + EventSource(/api/events)', '路由：会话/任务/收件箱/运行时'] });
narrowCard({ x: 421, y: b1y, w: 318, h: b1h, title: '飞书 / Lark 通道', tag: 'feishu.ts', iconName: 'chat', accent: C.blue, soft: C.blueSoft, lines: ['SDK 长连接；本地聊天客户端', '去重 · 附件 · 审批命令', '流式消费 /api/chat'] });
narrowCard({ x: 754, y: b1y, w: 318, h: b1h, title: '邮件与信息源', tag: 'email.ts', iconName: 'mail', accent: C.amber, soft: C.amberSoft, lines: ['IMAP 同步 → SourceRegistry', 'SMTP 发送经 effects 执行', '正文 / 附件进入来源库'] });
narrowCard({ x: 1087, y: b1y, w: 318, h: b1h, title: 'Windows 桌面助手', tag: 'windows-helper', iconName: 'monitor', accent: C.teal, soft: C.tealSoft, lines: ['配对 token · 回环本地服务', 'PowerShell UIA：observe/control', '帧与设备命令存 SQLite'] });
narrowCard({ x: 1420, y: b1y, w: 318, h: b1h, title: '同步对等节点', tag: 'sync.ts', iconName: 'sync', accent: C.blue, soft: C.blueSoft, lines: ['Peer token · /api/sync/events', '冲突检测 + 人工解决', '限制可同步的事件前缀'] });

// entry bus
const entryXs = [247, 580, 913, 1246, 1579];
entryXs.forEach((x) => S.push(`<line x1="${x}" y1="364" x2="${x}" y2="408" stroke="#9FB0C8" stroke-width="1.5" stroke-linecap="round"/>`));
S.push(`<line x1="247" y1="408" x2="1579" y2="408" stroke="#9FB0C8" stroke-width="1.5" stroke-linecap="round"/>`);
arrowLine(520, 408, 520, 432, { color: C.blue, marker: 'mBlue', width: 2 });
t(540, 401, '127.0.0.1:4317 · 本地回环', { size: 12, fill: C.muted });

// band 2
band({ x: 64, y: 432, w: 1700, h: 440, n: '02', title: '本地控制平面', en: 'LOCAL CONTROL PLANE', note: 'Fastify 单进程组合根', accent: C.blue, soft: C.blueSoft });
wideCard({ x: 88, y: 492, w: 537, h: 156, title: 'Fastify 本地 API 网关', tag: 'app.ts:806', iconName: 'gateway', accent: C.blue, soft: C.blueSoft, lines: ['REST · multipart · SSE · 静态站点托管', '默认 127.0.0.1:4317；本地访问守卫', 'buildServer() 是全部服务的组合根'] });
wideCard({ x: 645, y: 492, w: 537, h: 156, title: '任务 / 目标应用层', tag: 'service.ts:136', iconName: 'tasks', accent: C.blue, soft: C.blueSoft, lines: ['HearthService：事件总线 + 应用逻辑', 'queued → running → waiting_* → 终态', 'updateTask() 校验迁移并追加事件'] });
wideCard({ x: 1202, y: 492, w: 537, h: 156, title: '调度器与租约', tag: 'scheduler.ts:941', iconName: 'schedule', accent: C.blue, soft: C.blueSoft, lines: ['runTask()：lease + epoch 围栏旧写者', '重试 · 交接 · 委派 · 上下文包 · 预算', '原生默认 12 轮 / 40 工具 / 200k / 15m'], sub: '回退：deepseek → codex → native → hermes → qoder → workbuddy → kimi' });
wideCard({ x: 88, y: 664, w: 537, h: 160, title: '上下文 / 记忆 / 本体', tag: 'context · memory', iconName: 'layers', accent: C.violet, soft: C.violetSoft, lines: ['上下文包、压缩与 blob 存储', '记忆、来源注册、本体投影', '为执行器准备可复现输入'] });
wideCard({ x: 645, y: 664, w: 537, h: 160, title: '主动运行 / 看门狗 / 定时', tag: 'proactive · heartbeat', iconName: 'pulse', accent: C.teal, soft: C.tealSoft, lines: ['主动任务与计划触发', '心跳、看门狗、邮件同步', 'Kill switch 可停止调度器'] });
wideCard({ x: 1202, y: 664, w: 537, h: 160, title: '审批与副作用', tag: 'approvals.ts:98', iconName: 'shield', accent: C.amber, soft: C.amberSoft, lines: ['动作解析 · 摘要 · 策略守卫 · TTL', '每任务仅一个 pending 审批', 'ApprovalManager → effects / reconcile'], foot: '已实现：github.* · outbox.local-write · email.smtp-send' });

// control-plane micro flow
S.push(`<path d="M 630 562 L 639 570 L 630 578 Z" fill="#2563EB" opacity="0.7"/>`);
S.push(`<path d="M 1187 562 L 1196 570 L 1187 578 Z" fill="#2563EB" opacity="0.7"/>`);
S.push(`<path d="M 1462 651 L 1470 660 L 1478 651 Z" fill="#2563EB" opacity="0.7"/>`);

// execution handoff
arrowLine(1250, 872, 1250, 962, { color: C.teal, marker: 'mTeal', width: 2 });
t(1266, 894, '调度 → 执行', { size: 12, fill: C.teal, weight: 600 });

// band 3
band({ x: 64, y: 912, w: 1700, h: 380, n: '03', title: '执行平面', en: 'EXECUTION PLANE', note: '可插拔 ExecutorAdapter', accent: C.teal, soft: C.tealSoft });
r(88, 962, 1652, 42, { fill: '#EDF8F7', stroke: '#BFE3E2', rx: 13 });
icon('plug', 104, 974, 18, C.teal, 1.8);
t(132, 989, 'ExecutorAdapter 统一契约', { size: 14.5, fill: C.ink, weight: 700 });
t(330, 989, 'canRun(task) · execute(task, ctx) · resume?(session)', { size: 12.4, fill: C.muted, family: MONO });
t(1722, 988, 'executor-adapter.ts:90', { size: 10.8, fill: C.muted, family: MONO, anchor: 'end' });

[356, 910, 1470].forEach((x) => {
  S.push(`<line x1="${x}" y1="1004" x2="${x}" y2="1012" stroke="#9FCBCB" stroke-width="1.4"/>`);
  S.push(`<circle cx="${x}" cy="1012" r="2" fill="#0E8587"/>`);
});

wideCard({ x: 88, y: 1016, w: 537, h: 118, title: 'Native Agent Runtime', tag: 'agent-runtime', iconName: 'cpu', accent: C.teal, soft: C.tealSoft, featured: true, lines: ['自有 ReAct 循环 · 工具 · 检查点 · 压缩', 'token / 轮次 / 工具预算；finish_task / ask_user', '桌面捕获仅此路径；不支持 GitHub'] });
wideCard({ x: 645, y: 1016, w: 537, h: 118, title: '多协议模型网关', tag: 'model-client.ts', iconName: 'spark', accent: C.teal, soft: C.tealSoft, lines: ['openai-chat · openai-responses', 'anthropic-messages · gemini', '密钥经 SecretBox 加密落盘'] });
wideCard({ x: 1202, y: 1016, w: 537, h: 118, title: '工作区与产物', tag: 'workspace.ts', iconName: 'folder', accent: C.teal, soft: C.tealSoft, lines: ['复制输入；GitHub 仓库 / 网页快照', '可选安装 Python / Node 运行时', '产物发布并落 artifacts'] });
wideCard({ x: 88, y: 1142, w: 537, h: 118, title: 'Codex SDK 执行器', tag: 'codex-executor', iconName: 'terminal', accent: C.teal, soft: C.tealSoft, lines: ['Codex SDK；workspace-write', 'approvalPolicy: never；默认禁网/禁搜索', '会话结果归一化为执行输出'] });
wideCard({ x: 645, y: 1142, w: 537, h: 118, title: 'DeepSeek Harness', tag: 'deepseek-executor', iconName: 'gem', accent: C.teal, soft: C.tealSoft, lines: ['官方 SDK / JSON-RPC', '会话恢复 · 审批与上下文事件', '一等执行器'] });
wideCard({ x: 1202, y: 1142, w: 537, h: 118, title: '外部 CLI 执行器', tag: 'external-executor.ts:64', iconName: 'external', accent: C.teal, soft: C.tealSoft, lines: ['Hermes · Qoder SDK · WorkBuddy · Kimi', 'stream-json 解析 · resume session id', '按 canRun 选择，能力因 adapter 而异'] });


// execution results into facts
[356, 910, 1470].forEach((x) => S.push(`<line x1="${x}" y1="1260" x2="${x}" y2="1312" stroke="#9FB0C8" stroke-width="1.5" stroke-linecap="round"/>`));
S.push(`<line x1="356" y1="1312" x2="1470" y2="1312" stroke="#9FB0C8" stroke-width="1.5" stroke-linecap="round"/>`);
arrowLine(356, 1312, 356, 1332, { color: C.slate, marker: 'mSlate', width: 2 });
t(520, 1305, '结果经 HearthService → appendEvents()', { size: 12, fill: C.muted });

// band 4
band({ x: 64, y: 1332, w: 1700, h: 300, n: '04', title: '事实层', en: 'SYSTEM OF RECORD', note: 'append-only event log = 唯一事实源', accent: C.amber, soft: C.amberSoft });
wideCard({ x: 88, y: 1388, w: 399, h: 220, title: 'SQLite 事件账本', tag: 'database.ts', iconName: 'db', accent: C.amber, soft: C.amberSoft, featured: true, lines: ['events 只追加；seq 单调；schema v28', 'appendEvents()：BEGIN IMMEDIATE', '同事务写事件 + 更新投影；WAL'], foot: 'node:sqlite DatabaseSync · 单写者', footY: 1536 });
wideCard({ x: 505, y: 1388, w: 399, h: 220, title: '业务投影表', tag: 'applyEvent()', iconName: 'table', accent: C.blue, soft: C.blueSoft, lines: ['tasks · runs · approvals · effects', 'context · memory · ontology · intake', 'rebuildProjections() 可清空重放'] });
wideCard({ x: 922, y: 1388, w: 399, h: 220, title: '本地文件事实', tag: '.hearth/', iconName: 'folder', accent: C.teal, soft: C.tealSoft, lines: ['workspaces · artifacts · git-cache', 'sources · outbox · device-frames', 'backups · context/blobs · attachments'] });
wideCard({ x: 1339, y: 1388, w: 399, h: 220, title: '密钥与备份', tag: 'SecretBox', iconName: 'key', accent: C.violet, soft: C.violetSoft, lines: ['master.key；AES-256-GCM', '备份：scrypt + AES-256-GCM', '模型 / 执行器设置加密存储'] });
[[505, '投影只由事件驱动 · 可重建'], [922, '.hearth/：默认本地数据目录'], [1339, '无外部 KMS；密钥不出本机']].forEach(([x, note]) => {
  S.push(`<line x1="${x + 18}" y1="1530" x2="${x + 381}" y2="1530" stroke="#EEF2F7" stroke-width="1"/>`);
  t(x + 18, 1552, note, { size: 11.5, fill: C.muted });
});

// external-effect boundary
r(1380, 878, 359, 28, { fill: '#FFF9EF', stroke: '#E5C183', rx: 14, dash: '4 3' });
t(1396, 897, '外部世界 · GitHub / SMTP / 本地 outbox', { size: 11.8, fill: '#96590A' });
arrowPath('M 1560 824 V 878', { color: C.amber, dash: '4 4', marker: 'mAmber', width: 1.7 });

// feedback loop: event log -> SSE
arrowPath('M 88 1500 H 52 Q 48 1500 48 1496 V 564 Q 48 560 52 560 H 88', { color: C.teal, dash: '6 5', marker: 'mTeal', width: 1.8 });
S.push(`<text x="34" y="1050" transform="rotate(-90 34 1050)" font-family="${FONT}" font-size="12" fill="${C.teal}" text-anchor="middle" letter-spacing="0.6">事件回放 / SSE</text>`);

// right rail
function railCard(x, y, w, h, title, tag, accent) {
  r(x, y, w, h, { fill: C.card, stroke: C.border, rx: 20, filter: 'url(#cardShadow)' });
  r(x + 20, y + 20, 4, 18, { fill: accent, rx: 2 });
  t(x + 34, y + 36, title, { size: 16.5, fill: C.ink, weight: 700 });
  t(x + w - 20, y + 35, tag, { size: 10.4, fill: C.faint, family: MONO, anchor: 'end', ls: 0.6 });
}
const RX = 1804, RW = 532;

railCard(RX, 196, RW, 176, '一句话判读', 'TL;DR', C.blue);
t(RX + 22, 264, 'Hearth 是本地、单进程的代理操作系统。', { size: 14, fill: C.ink2 });
t(RX + 22, 288, 'Fastify 控制平面调度可插拔执行器；', { size: 14, fill: C.ink2 });
t(RX + 22, 312, 'SQLite 事件账本是状态与副作用的唯一事实源。', { size: 14, fill: C.ink2 });
r(RX + 22, 328, 300, 26, { fill: C.blueSoft, stroke: 'none', rx: 13 });
t(RX + 38, 346, '模块化单体 · 不是微服务集群', { size: 12, fill: C.blue, weight: 600 });

railCard(RX, 388, RW, 540, '主流程 01–07', 'PRIMARY FLOW', C.teal);
const flow = [
  ['01', '入口接入', 'Web / 飞书 / 桌面 / 邮件 / 同步 → Fastify'],
  ['02', '应用建模', 'HearthService 创建任务 / 目标并追加事件'],
  ['03', '调度决策', 'Scheduler 取租约，准备 workspace 与上下文'],
  ['04', '执行分发', 'ExecutorAdapter 选择 native / codex / deepseek / CLI'],
  ['05', '审批闸门', '高风险动作进入 waiting_approval'],
  ['06', '事实落账', 'appendEvents() 同事务写事件 + 投影'],
  ['07', '反馈闭环', 'SSE 失效前端缓存；效果经 outbox / reconcile']
];
flow.forEach(([n, label, desc], i) => {
  const y = 450 + i * 68;
  S.push(`<circle cx="${RX + 28}" cy="${y - 4}" r="11" fill="${C.tealSoft}" stroke="#BFE3E2" stroke-width="1"/>`);
  t(RX + 28, y, n, { size: 9.6, fill: C.teal, weight: 700, family: MONO, anchor: 'middle' });
  t(RX + 50, y, label, { size: 14.2, fill: C.ink, weight: 700 });
  t(RX + 50, y + 19, desc, { size: 12.7, fill: C.muted });
});

railCard(RX, 944, RW, 360, '边界与约束', 'BOUNDARIES', C.amber);
const bounds = [
  '本地回环：默认仅 127.0.0.1:4317，无多租户。',
  '单写者：一个 SQLite；WAL；events 只追加。',
  '执行器不等价：native 无 GitHub；桌面捕获仅 native。',
  '副作用有限：仅 github.* / outbox / SMTP 三类。',
  '同步收窄：排除审批、来源、设备、安全等前缀。',
  '界面缺口：Operations / Security / Sync 未路由。'
];
bounds.forEach((line, i) => {
  const y = 1016 + i * 48;
  S.push(`<circle cx="${RX + 30}" cy="${y - 5}" r="3" fill="${C.amber}" opacity="0.8"/>`);
  t(RX + 44, y, line, { size: 12.8, fill: C.ink2 });
});
t(RX + 24, 1280, '以上均由源码路径核实，不以 README / docs 为准。', { size: 11, fill: C.faint });

railCard(RX, 1320, RW, 312, '代码锚点', 'SOURCE', C.teal);
const anchors = [
  'apps/server/src/app.ts:806 · buildServer()',
  'apps/server/src/service.ts:136 · HearthService',
  'apps/server/src/scheduler.ts:941 · runTask()',
  'apps/server/src/executor-adapter.ts:90 · 契约',
  'packages/agent-runtime/src/runtime.ts:23',
  'packages/eventlog/src/database.ts:1546',
  'apps/server/src/effects.ts:38 · 三类效果',
  'apps/server/src/sync.ts:45 · 事件分页'
];
anchors.forEach((line, i) => t(RX + 22, 1382 + i * 27, line, { size: 11.3, fill: C.ink2, family: MONO }));
t(RX + 22, 1600, '行号用于定位，随代码演进可能偏移。', { size: 11, fill: C.faint });

// footer
r(64, 1650, 2272, 52, { fill: 'rgba(255,255,255,0.8)', stroke: C.borderSoft, rx: 16 });
t(86, 1682, '基于源码逆向整理 · 未采用 README / docs 叙述', { size: 12.3, fill: C.muted });
S.push(`<line x1="920" y1="1675" x2="968" y2="1675" stroke="#2563EB" stroke-width="2" stroke-linecap="round"/>`);
t(980, 1679, '同步调用 / 数据流', { size: 11.8, fill: C.muted });
S.push(`<line x1="1210" y1="1675" x2="1258" y2="1675" stroke="#0E8587" stroke-width="2" stroke-dasharray="6 5" stroke-linecap="round"/>`);
t(1270, 1679, '事件回放 / SSE', { size: 11.8, fill: C.muted });
S.push(`<line x1="1500" y1="1675" x2="1548" y2="1675" stroke="#B4680B" stroke-width="2" stroke-dasharray="4 4" stroke-linecap="round"/>`);
t(1560, 1679, '审批后外部副作用', { size: 11.8, fill: C.muted });
t(2316, 1679, 'loopback only · 127.0.0.1', { size: 10.6, fill: C.faint, family: MONO, anchor: 'end' });

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">\n${S.join('\n')}\n</svg>`;
fs.mkdirSync('assets', { recursive: true });
fs.writeFileSync('assets/Hearth-Architecture-Light.svg', svg, 'utf8');
const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:${W}px;height:${H}px;overflow:hidden;background:#F4F7FB}svg{display:block}</style></head><body>${svg}</body></html>`;
fs.writeFileSync('assets/.hearth-arch-preview.html', html, 'utf8');
console.log('wrote SVG', Buffer.byteLength(svg), 'bytes; nodes', S.length);
