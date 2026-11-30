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
  red: '#B54747', redSoft: '#FBEAEA',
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
function fitT(x, y, s, maxW, o = {}) {
  let size = o.size || 13;
  while (size > 9 && txtW(s, size) > maxW) size -= 0.15;
  t(x, y, s, { ...o, size });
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
  schedule: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  spark: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 17v3M17.5 18.5h3"/>',
  route: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8.5 6h7M7.2 8.2l3.6 7.6M16.8 8.2l-3.6 7.6"/>',
  tasks: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="m8 8 1.5 1.5L12 7M8 14l1.5 1.5L12 13"/>',
  event: '<path d="M4 18V6M4 18h16"/><path d="m7 15 3-4 3 2 4-6"/><circle cx="7" cy="15" r="1.2"/><circle cx="10" cy="11" r="1.2"/><circle cx="13" cy="13" r="1.2"/><circle cx="17" cy="7" r="1.2"/>',
  shield: '<path d="M12 3 4.5 6v6c0 4.5 3 7.6 7.5 9 4.5-1.4 7.5-4.5 7.5-9V6z"/><path d="m9 12 2 2 4-4"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>',
  db: '<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11M15 9v11"/>',
  pulse: '<path d="M3 12h4l2-6 4 12 2-6h6"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/>',
  folder: '<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 9h18"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M12.5 15H17"/>',
  key: '<circle cx="8" cy="8" r="4"/><path d="m11 11 8 8M16 16l2-2M19 19l2-2"/>',
  home: '<path d="m3 11 9-8 9 8"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16 9"/>',
  pause: '<circle cx="12" cy="12" r="9"/><path d="M9 8v8M15 8v8"/>',
  retry: '<path d="M20 7h-7a6 6 0 0 0-6 6v1"/><path d="m17 4 3 3-3 3"/><path d="M4 17h7a6 6 0 0 0 6-6v-1"/><path d="m7 20-3-3 3-3"/>'
};
function icon(name, x, y, size, color, sw = 1.7) {
  S.push(`<g transform="translate(${x} ${y})" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"><g transform="scale(${size / 24})">${ICONS[name] || ICONS.route}</g></g>`);
}
function band(o) {
  const { x, y, w, h, n, title, en, note, accent, soft } = o;
  r(x, y, w, h, { fill: C.panel, stroke: '#E5EBF4', rx: 24, filter: 'url(#bandShadow)' });
  r(x + 22, y + 17, 34, 34, { fill: soft, stroke: 'none', rx: 11 });
  t(x + 39, y + 39, n, { size: 12, fill: accent, weight: 700, family: MONO, anchor: 'middle' });
  t(x + 68, y + 39, title, { size: 21, fill: C.ink, weight: 700 });
  const enX = x + 68 + txtW(title, 21) + 12;
  t(enX, y + 38, en, { size: 10.5, fill: C.faint, weight: 600, ls: 1.3 });
  t(x + w - 24, y + 38, note, { size: 12.3, fill: C.muted, anchor: 'end' });
}
function card(o) {
  const {
    x, y, w, h, title, tag, lines = [], accent = C.blue, soft = C.blueSoft,
    iconName = 'route', titleSize = 16.2, bodySize = 12.9, lineGap = 19,
    bodyY = null, featured = false, badge = '', badgeColor = null, dash = ''
  } = o;
  r(x, y, w, h, {
    fill: C.card, stroke: featured ? accent : C.border, sw: featured ? 1.55 : 1.05,
    rx: 16, filter: 'url(#cardShadow)', dash
  });
  r(x + 14, y + 12, 32, 32, { fill: soft, stroke: 'none', rx: 10 });
  icon(iconName, x + 20, y + 18, 20, accent, 1.7);
  fitT(x + 56, y + 32, title, w - 74, { size: titleSize, fill: C.ink, weight: 700 });
  if (tag) fitT(x + 56, y + 49, tag, w - 72, { size: 10.3, fill: C.muted, family: MONO });
  if (badge) {
    const bw = txtW(badge, 9.5) + 16;
    r(x + w - 14 - bw, y + 11, bw, 20, { fill: badgeColor || soft, stroke: 'none', rx: 10 });
    t(x + w - 14 - bw / 2, y + 25, badge, { size: 9.5, fill: accent, weight: 700, anchor: 'middle', family: MONO });
  }
  const start = bodyY === null ? y + (h <= 105 ? 68 : 72) : bodyY;
  const gap = h <= 105 ? Math.min(lineGap, 17) : lineGap;
  lines.forEach((line, i) => fitT(x + 16, start + i * gap, line, w - 32, { size: bodySize, fill: C.ink2 }));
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
  <linearGradient id="topline" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0E8587"/><stop offset="0.42" stop-color="#2563EB"/><stop offset="0.72" stop-color="#6C5BD4"/><stop offset="1" stop-color="#B4680B"/></linearGradient>
  <radialGradient id="glowTeal"><stop offset="0" stop-color="#8FDFDC" stop-opacity="0.55"/><stop offset="1" stop-color="#8FDFDC" stop-opacity="0"/></radialGradient>
  <radialGradient id="glowViolet"><stop offset="0" stop-color="#C9C2F4" stop-opacity="0.5"/><stop offset="1" stop-color="#C9C2F4" stop-opacity="0"/></radialGradient>
  <pattern id="dots" width="40" height="40" patternUnits="userSpaceOnUse"><circle cx="1.4" cy="1.4" r="1.4" fill="#C6D2E3"/></pattern>
  <filter id="cardShadow" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#20365F" flood-opacity="0.075"/></filter>
  <filter id="bandShadow" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="5" stdDeviation="12" flood-color="#20365F" flood-opacity="0.045"/></filter>
  <marker id="mBlue" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="#2563EB"/></marker>
  <marker id="mTeal" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="#0E8587"/></marker>
  <marker id="mAmber" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="#B4680B"/></marker>
  <marker id="mSlate" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="#8493A8"/></marker>
  <marker id="mViolet" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="#6C5BD4"/></marker>
  <marker id="mRed" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="#B54747"/></marker>
</defs>`);

r(0, 0, W, H, { fill: C.bg, rx: 0 });
S.push(`<circle cx="140" cy="30" r="440" fill="url(#glowTeal)"/>`);
S.push(`<circle cx="2290" cy="90" r="430" fill="url(#glowViolet)"/>`);
S.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="url(#dots)" opacity="0.42"/>`);
S.push(`<rect x="0" y="0" width="${W}" height="7" fill="url(#topline)"/>`);

// header
r(64, 74, 46, 46, { fill: 'url(#logo)', rx: 14 });
icon('home', 75, 85, 24, '#FFFFFF', 2.1);
t(124, 61, 'SOURCE-DERIVED WORKFLOW · 2026-11-10', { size: 11.5, fill: C.muted, weight: 600, family: MONO, ls: 0.8 });
t(124, 112, 'Hearth 端到端任务流程', { size: 40, fill: C.ink, weight: 700 });
t(124, 149, '一条请求如何变成可审计的任务、执行、审批与副作用', { size: 16.5, fill: C.ink2 });
function statTile(x, y, value, label, color) {
  r(x, y, 250, 64, { fill: 'rgba(255,255,255,0.82)', stroke: C.borderSoft, rx: 15 });
  t(x + 18, y + 41, value, { size: 23, fill: color, weight: 700 });
  t(x + 78, y + 39, label, { size: 12, fill: C.muted });
}
statTile(1530, 76, '2', '主要分流：chat / task', C.blue);
statTile(1808, 76, '8', '任务状态', C.teal);
statTile(2086, 76, '3', '可执行副作用类别', C.amber);

// band 1
band({ x: 64, y: 196, w: 1700, h: 364, n: '01', title: '入口与分流', en: 'ENTRY & ROUTING', note: '交互入口走 /api/chat；旁路直接形成任务或来源', accent: C.violet, soft: C.violetSoft });
const entryY = 244, entryH = 100;
card({ x: 88, y: entryY, w: 318, h: entryH, title: 'React Web 前端', tag: 'apps/web', iconName: 'web', accent: C.violet, soft: C.violetSoft, lines: ['REST + EventSource；会话 / 附件', '执行器选择 · 主对话入口'] });
card({ x: 421, y: entryY, w: 318, h: entryH, title: '飞书 / Lark 通道', tag: 'feishu.ts', iconName: 'chat', accent: C.blue, soft: C.blueSoft, lines: ['SDK 长连接 · 去重 · 审批命令', '流式消费 /api/chat'] });
card({ x: 754, y: entryY, w: 318, h: entryH, title: '定时任务', tag: 'schedules.ts:363', iconName: 'schedule', accent: C.teal, soft: C.tealSoft, lines: ['tick → trigger → createTask()', 'idempotencyKey 去重'] });
card({ x: 1087, y: entryY, w: 318, h: entryH, title: '主动建议', tag: 'proactive.ts:293', iconName: 'spark', accent: C.teal, soft: C.tealSoft, lines: ['建议由用户确认后转为任务', '不直接产生外部副作用'] });
card({ x: 1420, y: entryY, w: 318, h: entryH, title: '邮件 / 来源', tag: 'email.ts:271', iconName: 'mail', accent: C.amber, soft: C.amberSoft, lines: ['IMAP → SourceRegistry.ingest', '来源条目随后作为任务输入'] });

// entry buses
S.push(`<line x1="247" y1="344" x2="247" y2="356" stroke="#9FB0C8" stroke-width="1.5" stroke-linecap="round"/>`);
S.push(`<line x1="580" y1="344" x2="580" y2="356" stroke="#9FB0C8" stroke-width="1.5" stroke-linecap="round"/>`);
S.push(`<line x1="247" y1="356" x2="580" y2="356" stroke="#9FB0C8" stroke-width="1.5" stroke-linecap="round"/>`);
arrowLine(253, 356, 253, 370, { color: C.blue, marker: 'mBlue', width: 1.8 });
t(304, 350, '交互入口', { size: 10.6, fill: C.muted, family: MONO });
S.push(`<line x1="913" y1="344" x2="913" y2="356" stroke="#9FB0C8" stroke-width="1.5" stroke-dasharray="4 4" stroke-linecap="round"/>`);
S.push(`<line x1="1246" y1="344" x2="1246" y2="356" stroke="#9FB0C8" stroke-width="1.5" stroke-dasharray="4 4" stroke-linecap="round"/>`);
S.push(`<line x1="1579" y1="344" x2="1579" y2="356" stroke="#9FB0C8" stroke-width="1.5" stroke-dasharray="4 4" stroke-linecap="round"/>`);
S.push(`<line x1="913" y1="356" x2="1579" y2="356" stroke="#9FB0C8" stroke-width="1.5" stroke-dasharray="4 4" stroke-linecap="round"/>`);
arrowLine(1488, 356, 1488, 370, { color: C.teal, marker: 'mTeal', width: 1.7, dash: '4 4' });
t(958, 350, '旁路入口', { size: 10.6, fill: C.teal, family: MONO });

// routing row
card({ x: 88, y: 370, w: 330, h: 110, title: 'Fastify /api/chat', tag: 'chat-routes.ts:306', iconName: 'chat', accent: C.blue, soft: C.blueSoft, lines: ['校验 → 会话 / 用户消息落账', 'SSE：routing → task / chat → done'] });
card({ x: 438, y: 370, w: 370, h: 110, title: '意图路由', tag: 'chat.ts:51', iconName: 'route', accent: C.blue, soft: C.blueSoft, lines: ['planExecution() 选执行器能力', 'decideRoute()：chat / task', '模型失败 → 关键词启发式'] });
card({ x: 828, y: 370, w: 390, h: 110, title: 'chat 分支', tag: 'completeChat()', iconName: 'pulse', accent: C.teal, soft: C.tealSoft, lines: ['记忆 + 个人上下文 + 最近 24 条消息', '流式答复；不创建任务、不产副作用'] });
card({ x: 1238, y: 370, w: 500, h: 110, title: '旁路任务入口', tag: 'bypass decideRoute()', iconName: 'tasks', accent: C.amber, soft: C.amberSoft, lines: ['定时 / 主动建议 → createTask()', '邮件 → SourceRegistry → 后续任务输入', '不进入会话式意图分流'] });
arrowLine(418, 425, 438, 425, { color: C.blue, marker: 'mBlue', width: 2 });
arrowLine(808, 425, 828, 425, { color: C.teal, marker: 'mTeal', width: 2 });
arrowLine(623, 480, 623, 492, { color: C.blue, marker: 'mBlue', width: 2 });
arrowPath('M 1488 480 V 524 H 816', { color: C.teal, marker: 'mTeal', width: 1.7, dash: '5 5' });
t(1016, 519, '旁路也汇入 createTask()', { size: 10.4, fill: C.teal });

// task branch connector
r(438, 492, 370, 58, { fill: '#EFF4FF', stroke: '#BAD0F7', rx: 14 });
t(456, 517, 'task 分支', { size: 15, fill: C.ink, weight: 700 });
t(456, 535, '执行器可用性 + 回退顺序 → 写任务', { size: 11.7, fill: C.ink2 });
arrowLine(623, 550, 623, 636, { color: C.blue, marker: 'mBlue', width: 2.2 });
t(638, 594, 'createTask()', { size: 10.5, fill: C.blue, family: MONO });

// band 2
band({ x: 64, y: 578, w: 1700, h: 412, n: '02', title: '任务落账与执行循环', en: 'TASK LIFECYCLE', note: 'runTask() 内可循环多次 attempt', accent: C.blue, soft: C.blueSoft });
card({ x: 88, y: 636, w: 330, h: 122, title: '任务输入与契约', tag: 'CreateTaskInput', iconName: 'tasks', accent: C.violet, soft: C.violetSoft, lines: ['来源 ≤ 20；条目必须 ready', 'goal / kind / expectedOutputs', '权限、网络主机、模板与方法'] });
card({ x: 438, y: 636, w: 420, h: 122, title: 'createTask()', tag: 'service.ts:149', iconName: 'tasks', accent: C.blue, soft: C.blueSoft, featured: true, lines: ['校验输入 → 组装 inputs', 'status = queued；append task.created', 'bus.publish(event)'], badge: 'TASK' });
card({ x: 878, y: 636, w: 360, h: 122, title: '状态与消息', tag: 'state.ts:3', iconName: 'event', accent: C.blue, soft: C.blueSoft, lines: ['updateTask() 校验合法迁移', 'task.updated → 写入状态消息', '投影在同一事务内更新'] });
card({ x: 1258, y: 636, w: 480, h: 122, title: 'runTask() 调度入口', tag: 'scheduler.ts:941', iconName: 'schedule', accent: C.blue, soft: C.blueSoft, featured: true, lines: ['lease + epoch 阻止旧写者继续', '委派 / method / handoff / follow-up', '循环 attempt，直到完成或停下'] });
arrowLine(418, 697, 438, 697, { color: C.violet, marker: 'mViolet', width: 1.6, dash: '4 4' });
arrowLine(858, 697, 878, 697, { color: C.blue, marker: 'mBlue', width: 2 });
arrowLine(1238, 697, 1258, 697, { color: C.blue, marker: 'mBlue', width: 2 });
arrowLine(1498, 758, 1498, 782, { color: C.blue, marker: 'mBlue', width: 2 });
t(1512, 775, 'runAttempt()', { size: 10.4, fill: C.blue, family: MONO });

r(88, 782, 1650, 196, { fill: '#F7FAFE', stroke: '#DCE6F3', rx: 20 });
t(108, 810, '单次尝试 · runAttempt()', { size: 14.5, fill: C.ink, weight: 700 });
t(1068, 810, '一次任务可包含多轮 attempt；上下文、产物与线程可续接', { size: 11.5, fill: C.muted });
const pipeline = [
  { x: 108, title: '01  RunRecord', tag: 'attempt++', iconName: 'event', accent: C.teal, soft: C.tealSoft, lines: ['创建 run；parentRunId 串联', '复制上一轮 out/ 作为起点'] },
  { x: 433, title: '02  prepareWorkspace', tag: 'workspace.ts', iconName: 'folder', accent: C.teal, soft: C.tealSoft, lines: ['输入 / GitHub / 来源快照', '可选准备 Python / Node 运行时'] },
  { x: 758, title: '03  上下文与提示', tag: 'memory + context', iconName: 'cpu', accent: C.teal, soft: C.tealSoft, lines: ['memory.recall；method 注入', 'contextBroker.compile；构建 prompt'] },
  { x: 1083, title: '04  adapter.execute', tag: 'executor-adapter', iconName: 'terminal', accent: C.teal, soft: C.tealSoft, lines: ['native / codex / deepseek / CLI', 'resume session；progress 事件'] },
  { x: 1408, title: '05  校验与发布', tag: 'fence + artifacts', iconName: 'check', accent: C.teal, soft: C.tealSoft, lines: ['lease fence；delivery 修复 ×2', 'publishArtifacts；finalResponse'] }
];
pipeline.forEach((item, i) => {
  card({ x: item.x, y: 824, w: 310, h: 96, title: item.title, tag: item.tag, iconName: item.iconName, accent: item.accent, soft: item.soft, lines: item.lines, titleSize: 14.4, bodySize: 12.2, lineGap: 16.5, bodyY: 890 });
  if (i < pipeline.length - 1) arrowLine(item.x + 310, 872, pipeline[i + 1].x, 872, { color: C.teal, marker: 'mTeal', width: 1.7 });
});
r(108, 936, 1610, 28, { fill: '#FFF9EF', stroke: '#E5C183', rx: 14, dash: '5 4' });
t(126, 955, '失败策略  classifyFailure → diagnose → retry_same / handoff / ask_user / reconcile / fail', { size: 11.6, fill: '#96590A', weight: 600 });
t(1698, 955, '可回到循环', { size: 10.4, fill: '#96590A', anchor: 'end', family: MONO });

// band 3
band({ x: 64, y: 1008, w: 1700, h: 372, n: '03', title: '结果、审批与副作用', en: 'OUTCOMES & EFFECTS', note: '审批只发生在外部动作之前', accent: C.amber, soft: C.amberSoft });
const branchBusY = 1078;
S.push(`<line x1="263" y1="${branchBusY}" x2="1563" y2="${branchBusY}" stroke="#AEBACB" stroke-width="1.6" stroke-linecap="round"/>`);
arrowPath('M 1718 872 H 1782 V 1078', { color: C.slate, marker: '', width: 1.5 });
t(1692, 1068, 'attempt 结果', { size: 10.4, fill: C.muted, anchor: 'end', family: MONO });
[268, 628, 983, 1458].forEach((x) => arrowLine(x, branchBusY, x, 1100, { color: C.slate, marker: 'mSlate', width: 1.6 }));

card({ x: 88, y: 1100, w: 360, h: 128, title: 'completed', tag: 'run.completed', iconName: 'check', accent: C.teal, soft: C.tealSoft, featured: true, lines: ['执行器返回非空 finalResponse', '无 Goal → 直接 completed', '有 Goal → judgeCompletion 闸门'] });
card({ x: 468, y: 1100, w: 320, h: 128, title: 'waiting_input', tag: 'ask_user / handoff', iconName: 'pause', accent: C.amber, soft: C.amberSoft, lines: ['执行器主动索取信息', 'pendingInput / follow-up 保留', '用户补充后可再入调度循环'] });
card({ x: 808, y: 1100, w: 350, h: 128, title: 'waiting_approval', tag: 'approval template', iconName: 'shield', accent: C.amber, soft: C.amberSoft, featured: true, lines: ['外部动作前进入审批态', '每个任务仅允许 1 个 pending', '参数摘要 + TTL + 策略校验'] });
card({ x: 1178, y: 1100, w: 560, h: 128, title: 'failed', tag: 'failure policy', iconName: 'retry', accent: C.red, soft: C.redSoft, lines: ['classifyFailure → diagnoseFailure', 'retry_same / handoff / ask_user / reconcile / fail', 'shadow 模式只记录；failed 仍可再 queued'] });

arrowLine(268, 1228, 268, 1250, { color: C.teal, marker: 'mTeal', width: 1.7 });
arrowLine(628, 1228, 628, 1250, { color: C.amber, marker: 'mAmber', width: 1.7 });
arrowLine(983, 1228, 983, 1250, { color: C.amber, marker: 'mAmber', width: 1.7 });
arrowLine(1458, 1228, 1458, 1250, { color: C.red, marker: 'mRed', width: 1.7, dash: '5 4' });

card({ x: 88, y: 1250, w: 360, h: 108, title: '完成判定', tag: 'judgeCompletion()', iconName: 'check', accent: C.teal, soft: C.tealSoft, lines: ['pass → completed；Goal → done', 'needs_human / blocked → waiting_input', '其他非 pass → 进入失败策略'], titleSize: 14.6, bodySize: 11.7, lineGap: 17.2, bodyY: 1316 });
card({ x: 468, y: 1250, w: 320, h: 108, title: '恢复同一任务', tag: 'follow-up', iconName: 'pulse', accent: C.amber, soft: C.amberSoft, lines: ['queued / running 续接同一任务', '沿用 run lineage 与产物目录', '不会新建一条任务'], titleSize: 14.6, bodySize: 11.7, lineGap: 17.2, bodyY: 1316 });
card({ x: 808, y: 1250, w: 350, h: 108, title: '审批决定', tag: 'approvals.ts:319', iconName: 'key', accent: C.amber, soft: C.amberSoft, lines: ['重验 actionDigest + policy', 'approve → 创建 effect', 'reject → recoverable（无副作用）'], titleSize: 14.6, bodySize: 11.7, lineGap: 17.2, bodyY: 1316 });
card({ x: 1178, y: 1250, w: 560, h: 108, title: 'EffectExecutor', tag: 'effects.ts:38', iconName: 'external', accent: C.amber, soft: C.amberSoft, featured: true, lines: ['仅执行 github.* / outbox.local-write / email.smtp-send', 'success → completed；仍有 follow-up → recoverable', 'failure → recoverable；uncertain → 人工对账'], titleSize: 14.6, bodySize: 11.7, lineGap: 17.2, bodyY: 1316 });
arrowLine(1158, 1304, 1178, 1304, { color: C.amber, marker: 'mAmber', width: 2 });
t(1152, 1298, 'approve', { size: 9.8, fill: C.amber, anchor: 'end', family: MONO });

// failure loop back to scheduler
arrowPath('M 1738 1164 H 1782 V 900 H 1738', { color: C.red, marker: 'mRed', width: 1.6, dash: '5 4' });
S.push(`<text x="1774" y="1026" transform="rotate(-90 1774 1026)" font-family="${FONT}" font-size="10.5" fill="${C.red}" text-anchor="middle">重试 / 交接</text>`);

// band 4
band({ x: 64, y: 1398, w: 1700, h: 222, n: '04', title: '事实落账与反馈', en: 'EVENTS & FEEDBACK', note: '事件账本是唯一事实源；投影可重放', accent: C.violet, soft: C.violetSoft });
card({ x: 88, y: 1472, w: 430, h: 116, title: 'SQLite 事件账本', tag: 'database.ts', iconName: 'db', accent: C.violet, soft: C.violetSoft, featured: true, lines: ['appendEvents()：事件 + 投影同事务', 'task.* / run.* / approval.* / effect.*', 'WAL；单写者；seq 单调递增'], titleSize: 15.2, bodySize: 12.1, lineGap: 17.4, bodyY: 1540 });
card({ x: 538, y: 1472, w: 350, h: 116, title: '业务投影', tag: 'applyEvent()', iconName: 'table', accent: C.blue, soft: C.blueSoft, lines: ['tasks / runs / approvals / effects', 'context / memory / sources', 'rebuildProjections() 可重放'], titleSize: 15.2, bodySize: 12.1, lineGap: 17.4, bodyY: 1540 });
card({ x: 908, y: 1472, w: 340, h: 116, title: 'SSE /api/events', tag: 'app.ts:3591', iconName: 'pulse', accent: C.teal, soft: C.tealSoft, lines: ['after=seq 游标；先回放再订阅', '15s heartbeat；可按 taskId 过滤', '断线后从最后游标续传'], titleSize: 15.2, bodySize: 12.1, lineGap: 17.4, bodyY: 1540 });
card({ x: 1268, y: 1472, w: 470, h: 116, title: 'Web 增量刷新', tag: 'App.tsx:61 · EventBridge', iconName: 'web', accent: C.blue, soft: C.blueSoft, lines: ['subscribeToEvents() → invalidateQueries()', 'tasks / approvals / sources / memory …', '状态消息与产物即时出现在界面'], titleSize: 15.2, bodySize: 12.1, lineGap: 17.4, bodyY: 1540 });
arrowLine(518, 1530, 538, 1530, { color: C.violet, marker: 'mViolet', width: 2 });
arrowLine(888, 1530, 908, 1530, { color: C.blue, marker: 'mBlue', width: 2 });
arrowLine(1248, 1530, 1268, 1530, { color: C.teal, marker: 'mTeal', width: 2 });
arrowPath('M 88 1530 H 52 V 425 H 88', { color: C.teal, marker: 'mTeal', width: 1.8, dash: '6 5' });
S.push(`<text x="36" y="1040" transform="rotate(-90 36 1040)" font-family="${FONT}" font-size="11.5" fill="${C.teal}" text-anchor="middle" letter-spacing="0.5">Web 增量刷新 / EventSource</text>`);

// right rail
function railCard(x, y, w, h, title, tag, accent) {
  r(x, y, w, h, { fill: C.card, stroke: C.border, rx: 20, filter: 'url(#cardShadow)' });
  r(x + 20, y + 20, 4, 18, { fill: accent, rx: 2 });
  t(x + 34, y + 36, title, { size: 16.5, fill: C.ink, weight: 700 });
  t(x + w - 20, y + 35, tag, { size: 10.4, fill: C.faint, family: MONO, anchor: 'end', ls: 0.6 });
}
const RX = 1804, RW = 532;

railCard(RX, 196, RW, 150, '这张图怎么读', 'READ ME', C.blue);
t(RX + 22, 260, 'Hearth 把一次输入分成两条路：', { size: 13.6, fill: C.ink2 });
t(RX + 22, 284, '直接回答的 chat，与进入任务账本的 task。', { size: 13.6, fill: C.ink2 });
t(RX + 22, 308, 'task 再由调度器反复尝试，直到完成或停下。', { size: 13.6, fill: C.ink2 });
r(RX + 22, 322, 470, 24, { fill: C.blueSoft, stroke: 'none', rx: 12 });
t(RX + 38, 338, '实线=同步调用　虚线=旁路 / 事件回放 / 失败重试', { size: 11.2, fill: C.blue, weight: 600 });

railCard(RX, 366, RW, 370, '主流程 01–06', 'PRIMARY FLOW', C.teal);
const flow = [
  ['01', '入口接入', 'Web / 飞书 / 定时 / 主动 / 邮件'],
  ['02', '意图分流', 'planExecution + decideRoute → chat / task'],
  ['03', '任务落账', 'createTask → queued → task.created'],
  ['04', '调度尝试', 'lease → workspace → context → executor'],
  ['05', '结果处置', 'completed / input / approval / failure'],
  ['06', '事件反馈', 'SQLite → SSE → TanStack Query 失效']
];
flow.forEach(([n, label, desc], i) => {
  const y = 430 + i * 52;
  S.push(`<circle cx="${RX + 28}" cy="${y - 4}" r="11" fill="${C.tealSoft}" stroke="#BFE3E2" stroke-width="1"/>`);
  t(RX + 28, y, n, { size: 9.6, fill: C.teal, weight: 700, family: MONO, anchor: 'middle' });
  t(RX + 50, y, label, { size: 14.1, fill: C.ink, weight: 700 });
  t(RX + 50, y + 18, desc, { size: 12.2, fill: C.muted });
});

railCard(RX, 756, RW, 378, '任务状态机', 'STATE MACHINE', C.amber);
const stateRows = [
  ['queued', 'running · recoverable · cancelled'],
  ['running', 'waiting_input · waiting_approval · completed'],
  ['', 'failed · recoverable · cancelled'],
  ['waiting_input', 'queued · running · recoverable · cancelled'],
  ['waiting_approval', 'running · recoverable · cancelled'],
  ['recoverable', 'queued · running · cancelled'],
  ['failed', 'queued · cancelled'],
  ['completed / cancelled', '终态，不再迁出']
];
stateRows.forEach(([state, dest], i) => {
  const y = 824 + i * 39;
  if (state) {
    const pw = state === 'completed / cancelled' ? 170 : 150;
    r(RX + 22, y - 18, pw, 25, { fill: i === 1 ? C.amberSoft : C.slateSoft, stroke: i === 1 ? '#E7C99C' : '#E2E9F3', rx: 12.5 });
    t(RX + 22 + pw / 2, y - 1, state, { size: 10.6, fill: i === 1 ? C.amber : C.slate, weight: 700, anchor: 'middle', family: MONO });
    arrowLine(RX + 22 + pw + 6, y - 5, RX + 22 + pw + 23, y - 5, { color: C.slate, marker: 'mSlate', width: 1.4 });
    fitT(RX + 22 + pw + 32, y - 1, dest, RW - (pw + 62), { size: 10.5, fill: C.ink2 });
  } else {
    fitT(RX + 204, y - 1, "\u21b3 " + dest, 300, { size: 10.5, fill: C.ink2 });
  }
});
t(RX + 22, 1111, '状态迁移由 canTransition() 强制校验。', { size: 10.7, fill: C.faint });

railCard(RX, 1154, RW, 220, '必须分清的边界', 'BOUNDARIES', C.red);
const bounds = [
  '旁路≠聊天：定时 / 主动 / 邮件不经过 decideRoute()。',
  '邮件同步只生成来源条目，不会自动派出任务。',
  '审批≠副作用：reject 只落账，approve 才创建 effect。',
  'effect 仅三类；uncertain 必须先对账，避免重复执行。'
];
bounds.forEach((line, i) => {
  const y = 1218 + i * 34;
  S.push(`<circle cx="${RX + 30}" cy="${y - 5}" r="3" fill="${C.red}" opacity="0.8"/>`);
  fitT(RX + 44, y, line, RW - 62, { size: 11.8, fill: C.ink2 });
});
r(RX + 22, 1322, 488, 32, { fill: C.redSoft, stroke: '#F0CFCF', rx: 10 });
t(RX + 38, 1343, 'checkpoint：chat 分支绝不进入任务调度器', { size: 10.7, fill: C.red, weight: 600, family: MONO });

railCard(RX, 1394, RW, 226, '代码锚点', 'SOURCE', C.teal);
const anchors = [
  'chat-routes.ts:306 · POST /api/chat',
  'chat.ts:51 · decideRoute()',
  'service.ts:149 · createTask()',
  'state.ts:3 · 合法状态迁移',
  'scheduler.ts:941 · runTask()',
  'scheduler.ts:1355 · runAttempt()',
  'approvals.ts:115 / :319 · request / decide',
  'effects.ts:38 · EffectExecutor',
  'app.ts:3591 · SSE /api/events',
  'App.tsx:61 · EventBridge'
];
anchors.forEach((line, i) => fitT(RX + 22, 1450 + i * 16.2, line, RW - 44, { size: 10.6, fill: C.ink2, family: MONO }));
t(RX + 22, 1612, '行号用于定位，随代码演进可能偏移。', { size: 9.9, fill: C.faint });

// footer
r(64, 1650, 2272, 52, { fill: 'rgba(255,255,255,0.8)', stroke: C.borderSoft, rx: 16 });
t(86, 1682, '基于源码逆向整理 · 未采用 README / docs 叙述', { size: 12.3, fill: C.muted });
S.push(`<line x1="870" y1="1675" x2="918" y2="1675" stroke="#2563EB" stroke-width="2" stroke-linecap="round"/>`);
t(930, 1679, '同步调用 / 主数据流', { size: 11.8, fill: C.muted });
S.push(`<line x1="1120" y1="1675" x2="1168" y2="1675" stroke="#0E8587" stroke-width="2" stroke-dasharray="6 5" stroke-linecap="round"/>`);
t(1180, 1679, '事件回放 / SSE / 旁路', { size: 11.8, fill: C.muted });
S.push(`<line x1="1402" y1="1675" x2="1450" y2="1675" stroke="#B4680B" stroke-width="2" stroke-dasharray="4 4" stroke-linecap="round"/>`);
t(1462, 1679, '审批后外部副作用', { size: 11.8, fill: C.muted });
S.push(`<line x1="1648" y1="1675" x2="1696" y2="1675" stroke="#B54747" stroke-width="2" stroke-dasharray="5 4" stroke-linecap="round"/>`);
t(1708, 1679, '失败重试 / 交接', { size: 11.8, fill: C.muted });
t(2316, 1679, 'loopback only · 127.0.0.1', { size: 10.6, fill: C.faint, family: MONO, anchor: 'end' });

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">\n${S.join('\n')}\n</svg>`;
fs.mkdirSync('assets', { recursive: true });
fs.writeFileSync('assets/Hearth-Flow-Light.svg', svg, 'utf8');
const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:${W}px;height:${H}px;overflow:hidden;background:#F4F7FB}svg{display:block}</style></head><body>${svg}</body></html>`;
fs.writeFileSync('assets/.hearth-flow-preview.html', html, 'utf8');
console.log('wrote SVG', Buffer.byteLength(svg), 'bytes; nodes', S.length);
