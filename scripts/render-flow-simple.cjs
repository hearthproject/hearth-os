const fs = require('fs');

const W = 2200, H = 1480;
const C = {
  bg: '#F4F7FB', panel: '#FBFCFE', card: '#FFFFFF',
  border: '#E4EAF2', borderSoft: '#EBF0F7', ink: '#172033', ink2: '#42506A',
  muted: '#74829A', faint: '#9AA8BD',
  blue: '#2563EB', blueSoft: '#EAF1FE', blueLine: '#C6D7F8',
  teal: '#0E8587', tealSoft: '#E4F5F4', tealLine: '#BFE3E2',
  violet: '#6C5BD4', violetSoft: '#F0EDFC', violetLine: '#D7D0F5',
  amber: '#B4680B', amberSoft: '#FCF0DF', amberLine: '#E7C99C',
  red: '#B54747', redSoft: '#FBEAEA', redLine: '#EFCFCF',
  slate: '#5B6B84', slateSoft: '#EEF2F7', slateLine: '#DCE4EF'
};
const FONT = "'Microsoft YaHei UI','Microsoft YaHei','PingFang SC','Noto Sans SC','Segoe UI',sans-serif";
const MONO = "'Cascadia Mono','Consolas','SFMono-Regular',monospace";
const S = [];
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function t(x, y, s, o = {}) {
  const { size = 14, fill = C.ink2, weight = 400, anchor = 'start', family = FONT, opacity = 1, ls = 0 } = o;
  S.push(`<text x="${x}" y="${y}" font-family="${family}" font-size="${size}" fill="${fill}" font-weight="${weight}" text-anchor="${anchor}" opacity="${opacity}"${ls ? ` letter-spacing="${ls}"` : ''}>${esc(s)}</text>`);
}
function txtW(s, size) {
  let w = 0;
  for (const ch of s) w += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? size : size * 0.56;
  return w;
}
function fitT(x, y, s, maxW, o = {}) {
  let size = o.size || 13;
  while (size > 9 && txtW(s, size) > maxW) size -= 0.15;
  t(x, y, s, { ...o, size });
}
function r(x, y, w, h, o = {}) {
  const { fill = '#fff', stroke = 'none', sw = 1, rx = 16, opacity = 1, filter = '', dash = '' } = o;
  S.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" opacity="${opacity}"${filter ? ` filter="${filter}"` : ''}${dash ? ` stroke-dasharray="${dash}"` : ''}/>`);
}
const ICONS = {
  web: '<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M3 9h18M8 4v5"/>',
  chat: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4H6.5A2.5 2.5 0 0 1 4 12.5z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  schedule: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  spark: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 17v3M17.5 18.5h3"/>',
  route: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8.5 6h7M7.2 8.2l3.6 7.6M16.8 8.2l-3.6 7.6"/>',
  tasks: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="m8 8 1.5 1.5L12 7M8 14l1.5 1.5L12 13"/>',
  pulse: '<path d="M3 12h4l2-6 4 12 2-6h6"/>',
  shield: '<path d="M12 3 4.5 6v6c0 4.5 3 7.6 7.5 9 4.5-1.4 7.5-4.5 7.5-9V6z"/><path d="m9 12 2 2 4-4"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>',
  db: '<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11M15 9v11"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16 9"/>',
  pause: '<circle cx="12" cy="12" r="9"/><path d="M9 8v8M15 8v8"/>',
  retry: '<path d="M20 7h-7a6 6 0 0 0-6 6v1"/><path d="m17 4 3 3-3 3"/><path d="M4 17h7a6 6 0 0 0 6-6v-1"/><path d="m7 20-3-3 3-3"/>',
  home: '<path d="m3 11 9-8 9 8"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>',
  folder: '<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 9h18"/>'
};
function icon(name, x, y, size, color, sw = 1.7) {
  S.push(`<g transform="translate(${x} ${y})" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"><g transform="scale(${size / 24})">${ICONS[name] || ICONS.route}</g></g>`);
}
function arrowLine(x1, y1, x2, y2, o = {}) {
  const { color = C.blue, width = 2.2, dash = '', marker = 'mBlue', opacity = 1 } = o;
  S.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${width}" opacity="${opacity}"${dash ? ` stroke-dasharray="${dash}"` : ''}${marker ? ` marker-end="url(#${marker})"` : ''} stroke-linecap="round"/>`);
}
function arrowPath(d, o = {}) {
  const { color = C.blue, width = 2.2, dash = '', marker = 'mBlue', opacity = 1 } = o;
  S.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" opacity="${opacity}"${dash ? ` stroke-dasharray="${dash}"` : ''}${marker ? ` marker-end="url(#${marker})"` : ''} stroke-linecap="round" stroke-linejoin="round"/>`);
}
function panelHeader(x, y, w, n, title, en, note, accent, soft) {
  r(x + 22, y + 17, 36, 36, { fill: soft, stroke: 'none', rx: 11 });
  t(x + 40, y + 40, n, { size: 12, fill: accent, weight: 700, anchor: 'middle', family: MONO });
  t(x + 72, y + 40, title, { size: 23, fill: C.ink, weight: 700 });
  t(x + 72 + txtW(title, 23) + 14, y + 39, en, { size: 10.4, fill: C.faint, weight: 600, ls: 1.25 });
  t(x + w - 26, y + 39, note, { size: 12.4, fill: C.muted, anchor: 'end' });
}
function sectionLabel(x, y, label, color) {
  t(x, y, label, { size: 10.7, fill: color, weight: 700, ls: 1.2 });
  S.push(`<line x1="${x + txtW(label, 10.7) + 10}" y1="${y - 4}" x2="${x + txtW(label, 10.7) + 38}" y2="${y - 4}" stroke="${color}" stroke-width="1.2" stroke-linecap="round" opacity="0.45"/>`);
}
function entryCard(o) {
  const { x, y, w, h, title, tag, lines, accent, soft, iconName } = o;
  r(x, y, w, h, { fill: C.card, stroke: C.border, rx: 16, filter: 'url(#cardShadow)' });
  r(x + 16, y + 14, 32, 32, { fill: soft, stroke: 'none', rx: 10 });
  icon(iconName, x + 22, y + 20, 20, accent, 1.75);
  fitT(x + 58, y + 34, title, w - 150, { size: 16.4, fill: C.ink, weight: 700 });
  const bw = txtW(tag, 9.6) + 18;
  r(x + w - 16 - bw, y + 13, bw, 21, { fill: soft, stroke: 'none', rx: 10.5 });
  t(x + w - 16 - bw / 2, y + 27, tag, { size: 9.6, fill: accent, weight: 700, anchor: 'middle', family: MONO });
  lines.forEach((line, i) => fitT(x + 18, y + 73 + i * 17.5, line, w - 36, { size: 12.5, fill: C.ink2 }));
}
function stageBase(o) {
  const { x, y, w, h, n, title, tag, accent, soft } = o;
  r(x, y, w, h, { fill: C.card, stroke: C.border, sw: 1.1, rx: 19, filter: 'url(#cardShadow)' });
  S.push(`<circle cx="${x + 42}" cy="${y + 42}" r="22" fill="${soft}" stroke="none"/>`);
  t(x + 42, y + 48, n, { size: 18, fill: accent, weight: 700, anchor: 'middle', family: MONO });
  t(x + 78, y + 43, title, { size: 21, fill: C.ink, weight: 700 });
  t(x + 79, y + 63, tag, { size: 10.7, fill: C.muted, family: MONO });
}
function statusPill(x, y, w, h, title, sub, accent, soft, line, iconName) {
  r(x, y, w, h, { fill: soft, stroke: line, rx: 13 });
  icon(iconName, x + 14, y + 17, 19, accent, 1.7);
  t(x + 42, y + 23, title, { size: 14, fill: C.ink, weight: 700 });
  t(x + 42, y + 41, sub, { size: 9.8, fill: accent, family: MONO });
}
function branchBase(o) {
  const { x, y, w, h, title, tag, accent, soft, iconName } = o;
  r(x, y, w, h, { fill: C.card, stroke: C.border, rx: 17, filter: 'url(#cardShadow)' });
  r(x + 16, y + 14, 32, 32, { fill: soft, stroke: 'none', rx: 10 });
  icon(iconName, x + 22, y + 20, 20, accent, 1.75);
  t(x + 58, y + 34, title, { size: 15.5, fill: C.ink, weight: 700 });
  t(x + 58, y + 52, tag, { size: 10.2, fill: C.muted, family: MONO });
}
function dotLine(x, y, text, color) {
  S.push(`<circle cx="${x + 3}" cy="${y - 4}" r="2.8" fill="${color}" opacity="0.85"/>`);
  t(x + 14, y, text, { size: 12.2, fill: C.ink2 });
}
function eventCard(o) {
  const { x, y, w, h, title, tag, lines, accent, soft, iconName } = o;
  r(x, y, w, h, { fill: C.card, stroke: C.border, rx: 17, filter: 'url(#cardShadow)' });
  r(x + 16, y + 14, 34, 34, { fill: soft, stroke: 'none', rx: 10 });
  icon(iconName, x + 22, y + 20, 22, accent, 1.75);
  t(x + 62, y + 35, title, { size: 15.8, fill: C.ink, weight: 700 });
  t(x + 62, y + 53, tag, { size: 10.2, fill: C.muted, family: MONO });
  lines.forEach((line, i) => fitT(x + 18, y + 82 + i * 21, line, w - 36, { size: 12.2, fill: C.ink2 }));
}

S.push(`<defs>
  <linearGradient id="logo" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#12A3A4"/><stop offset="1" stop-color="#2563EB"/></linearGradient>
  <linearGradient id="topline" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0E8587"/><stop offset="0.42" stop-color="#2563EB"/><stop offset="0.72" stop-color="#6C5BD4"/><stop offset="1" stop-color="#B4680B"/></linearGradient>
  <radialGradient id="glowTeal"><stop offset="0" stop-color="#8FDFDC" stop-opacity="0.52"/><stop offset="1" stop-color="#8FDFDC" stop-opacity="0"/></radialGradient>
  <radialGradient id="glowViolet"><stop offset="0" stop-color="#C9C2F4" stop-opacity="0.46"/><stop offset="1" stop-color="#C9C2F4" stop-opacity="0"/></radialGradient>
  <pattern id="dots" width="40" height="40" patternUnits="userSpaceOnUse"><circle cx="1.4" cy="1.4" r="1.4" fill="#C6D2E3"/></pattern>
  <filter id="cardShadow" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#20365F" flood-opacity="0.075"/></filter>
  <filter id="panelShadow" x="-8%" y="-8%" width="116%" height="122%"><feDropShadow dx="0" dy="6" stdDeviation="13" flood-color="#20365F" flood-opacity="0.05"/></filter>
  <marker id="mBlue" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="#2563EB"/></marker>
  <marker id="mTeal" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="#0E8587"/></marker>
  <marker id="mAmber" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="#B4680B"/></marker>
  <marker id="mRed" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="#B54747"/></marker>
  <marker id="mSlate" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="#8493A8"/></marker>
</defs>`);

r(0, 0, W, H, { fill: C.bg, rx: 0 });
S.push(`<circle cx="130" cy="20" r="390" fill="url(#glowTeal)"/>`);
S.push(`<circle cx="2100" cy="70" r="390" fill="url(#glowViolet)"/>`);
S.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="url(#dots)" opacity="0.4"/>`);
S.push(`<rect x="0" y="0" width="${W}" height="7" fill="url(#topline)"/>`);

// header
r(64, 74, 46, 46, { fill: 'url(#logo)', rx: 14 });
icon('home', 75, 85, 24, '#FFFFFF', 2.1);
t(124, 61, 'SOURCE-DERIVED WORKFLOW · SIMPLIFIED · 2026-11-10', { size: 11.3, fill: C.muted, weight: 600, family: MONO, ls: 0.7 });
t(124, 112, 'Hearth 任务流程图 · 简化版', { size: 38, fill: C.ink, weight: 700 });
t(124, 149, '从输入到结果：4 步主链、4 类去向、3 类外部副作用', { size: 16.2, fill: C.ink2 });
function statTile(x, value, label, color) {
  r(x, 76, 190, 64, { fill: 'rgba(255,255,255,0.84)', stroke: C.borderSoft, rx: 15 });
  t(x + 18, 117, value, { size: 24, fill: color, weight: 700 });
  t(x + 62, 115, label, { size: 11.6, fill: C.muted });
}
statTile(1512, '4', '主链步骤', C.blue);
statTile(1716, '4', '结果去向', C.teal);
statTile(1920, '3', '副作用类别', C.amber);

// panel A
r(64, 196, 2072, 760, { fill: C.panel, stroke: '#E5EBF4', rx: 28, filter: 'url(#panelShadow)' });
panelHeader(64, 196, 2072, '01', '从输入到结果', 'MAIN FLOW', '先判断，再落账，再执行，再决定下一步', C.blue, C.blueSoft);

// entry row
entryCard({ x: 88, y: 252, w: 470, h: 96, title: 'Web / 飞书', tag: '交互入口', iconName: 'chat', accent: C.blue, soft: C.blueSoft, lines: ['用户发消息、附件或网址', '进入 /api/chat'] });
entryCard({ x: 576, y: 252, w: 430, h: 96, title: '定时任务', tag: '自动触发', iconName: 'schedule', accent: C.teal, soft: C.tealSoft, lines: ['到点自动创建任务', '直接进入任务主链'] });
entryCard({ x: 1024, y: 252, w: 430, h: 96, title: '主动建议', tag: '人工确认', iconName: 'spark', accent: C.violet, soft: C.violetSoft, lines: ['系统提出建议', '用户确认后转为任务'] });
entryCard({ x: 1472, y: 252, w: 640, h: 96, title: '邮件 / 来源', tag: '内容输入', iconName: 'mail', accent: C.amber, soft: C.amberSoft, lines: ['IMAP 同步到来源库', '用户选中来源后再建任务'] });

// entry arrows
arrowPath('M 323 348 V 370 H 435 V 456', { color: C.blue, marker: 'mBlue', width: 2.2 });
[791, 1239, 1792].forEach((x) => S.push(`<line x1="${x}" y1="348" x2="${x}" y2="370" stroke="${C.teal}" stroke-width="1.8" stroke-dasharray="5 4" stroke-linecap="round"/>`));
S.push(`<line x1="791" y1="370" x2="1792" y2="370" stroke="${C.teal}" stroke-width="1.8" stroke-dasharray="5 4" stroke-linecap="round"/>`);
arrowLine(791, 370, 791, 456, { color: C.teal, marker: 'mTeal', width: 2.1, dash: '5 4' });
t(349, 366, '交互输入', { size: 10.2, fill: C.blue, family: MONO });
t(1005, 364, '自动 / 来源旁路', { size: 10.2, fill: C.teal, family: MONO });

sectionLabel(88, 432, '核心主链', C.slate);
sectionLabel(88, 722, '出口与分支', C.slate);

// main row
stageBase({ x: 88, y: 456, w: 420, h: 230, n: '1', title: '分流', tag: '/api/chat · decideRoute()', accent: C.blue, soft: C.blueSoft });
t(110, 552, '先判断：只是回答，还是要产出？', { size: 13.8, fill: C.ink2 });
r(110, 572, 180, 44, { fill: C.tealSoft, stroke: C.tealLine, rx: 13 });
t(200, 589, 'chat', { size: 13.7, fill: C.teal, weight: 700, anchor: 'middle', family: MONO });
t(200, 606, '直接回答', { size: 10.2, fill: C.muted, anchor: 'middle' });
r(302, 572, 184, 44, { fill: C.blueSoft, stroke: C.blueLine, rx: 13 });
t(394, 589, 'task', { size: 13.7, fill: C.blue, weight: 700, anchor: 'middle', family: MONO });
t(394, 606, '派出任务', { size: 10.2, fill: C.muted, anchor: 'middle' });
t(110, 650, '模型不可用时，按关键词规则回退', { size: 10.6, fill: C.faint });

stageBase({ x: 528, y: 456, w: 360, h: 230, n: '2', title: '任务落账', tag: 'createTask()', accent: C.blue, soft: C.blueSoft });
r(552, 552, 312, 50, { fill: C.blueSoft, stroke: C.blueLine, rx: 15 });
t(708, 584, 'queued', { size: 21, fill: C.blue, weight: 700, anchor: 'middle', family: MONO });
t(552, 632, '写入 SQLite，并广播 task.created', { size: 12.4, fill: C.ink2 });
t(552, 655, '从这一刻开始，任务可追踪', { size: 11.2, fill: C.muted });

stageBase({ x: 908, y: 456, w: 500, h: 230, n: '3', title: '调度执行', tag: 'runTask() / runAttempt()', accent: C.teal, soft: C.tealSoft });
const stepLabels = ['取租约', '备上下文', '跑执行器', '校验产物'];
stepLabels.forEach((label, i) => {
  const x = 930 + i * 116;
  r(x, 548, 108, 38, { fill: i === 2 ? C.tealSoft : C.slateSoft, stroke: i === 2 ? C.tealLine : C.slateLine, rx: 12 });
  t(x + 54, 572, label, { size: 11.5, fill: i === 2 ? C.teal : C.slate, weight: 600, anchor: 'middle' });
});
r(930, 604, 456, 42, { fill: '#F7FAFE', stroke: '#DCE6F3', rx: 13 });
icon('retry', 946, 617, 16, C.teal, 1.7);
t(972, 630, '失败可重试或交接；一次任务允许多次尝试', { size: 11.6, fill: C.ink2 });
t(930, 670, '执行器负责产出，宿主负责校验与发布', { size: 10.7, fill: C.faint });

stageBase({ x: 1428, y: 456, w: 684, h: 230, n: '4', title: '结果判定', tag: 'state.ts', accent: C.amber, soft: C.amberSoft });
statusPill(1450, 534, 310, 54, '完成', 'completed', C.teal, C.tealSoft, C.tealLine, 'check');
statusPill(1780, 534, 310, 54, '等审批', 'waiting_approval', C.amber, C.amberSoft, C.amberLine, 'shield');
statusPill(1450, 598, 310, 54, '等补充', 'waiting_input', C.amber, C.amberSoft, C.amberLine, 'pause');
statusPill(1780, 598, 310, 54, '失败 / 可恢复', 'failed · recoverable', C.red, C.redSoft, C.redLine, 'retry');
t(1450, 674, '状态不能随意跳转；失败也未必是终点', { size: 10.8, fill: C.faint });

// main arrows
arrowLine(508, 570, 528, 570, { color: C.blue, marker: 'mBlue', width: 2.4 });
arrowLine(888, 570, 908, 570, { color: C.teal, marker: 'mTeal', width: 2.4 });
arrowLine(1408, 570, 1428, 570, { color: C.amber, marker: 'mAmber', width: 2.4 });
t(512, 560, 'task', { size: 9.6, fill: C.blue, family: MONO });

// branch row
branchBase({ x: 88, y: 748, w: 420, h: 160, title: 'chat · 直接回答', tag: '不进入任务系统', iconName: 'chat', accent: C.teal, soft: C.tealSoft });
dotLine(112, 832, '不创建任务', C.teal);
dotLine(112, 858, '不写任务状态', C.teal);
dotLine(112, 884, '不产生外部副作用', C.teal);

branchBase({ x: 528, y: 748, w: 360, h: 160, title: '等补充', tag: 'waiting_input', iconName: 'pause', accent: C.amber, soft: C.amberSoft });
r(552, 824, 312, 42, { fill: C.amberSoft, stroke: C.amberLine, rx: 12 });
t(708, 850, '补充后继续同一任务', { size: 13.1, fill: C.amber, weight: 600, anchor: 'middle' });
t(552, 890, '不新建任务，沿用原运行记录', { size: 10.7, fill: C.muted });

branchBase({ x: 908, y: 748, w: 500, h: 160, title: '失败处理', tag: 'failed / recoverable', iconName: 'retry', accent: C.red, soft: C.redSoft });
['重试', '交接', '询问', '对账'].forEach((label, i) => {
  const x = 930 + i * 116;
  r(x, 824, 108, 36, { fill: C.redSoft, stroke: C.redLine, rx: 11 });
  t(x + 54, 847, label, { size: 11.6, fill: C.red, weight: 600, anchor: 'middle' });
});
t(930, 890, '最终仍无法继续 → failed', { size: 10.8, fill: C.muted });

branchBase({ x: 1428, y: 748, w: 684, h: 160, title: '等审批', tag: 'waiting_approval', iconName: 'shield', accent: C.amber, soft: C.amberSoft });
[['GitHub 操作', 1450], ['本地发件箱', 1670], ['SMTP 邮件', 1890]].forEach(([label, x]) => {
  r(x, 824, 200, 36, { fill: C.amberSoft, stroke: C.amberLine, rx: 11 });
  t(x + 100, 847, label, { size: 11.7, fill: C.amber, weight: 600, anchor: 'middle' });
});
t(1450, 890, '通过才执行；拒绝 → 可恢复，无副作用', { size: 10.8, fill: C.muted });

// branch connectors
arrowLine(195, 686, 195, 748, { color: C.teal, marker: 'mTeal', width: 2.3 });
arrowPath('M 1605 686 V 728 H 708 V 748', { color: C.amber, marker: 'mAmber', width: 1.9, dash: '5 4' });
arrowLine(620, 748, 620, 686, { color: C.amber, marker: 'mAmber', width: 1.9, dash: '5 4' });
arrowLine(1929, 686, 1929, 748, { color: C.amber, marker: 'mAmber', width: 2.2 });
arrowPath('M 2112 620 H 2124 V 936 H 1158 V 908', { color: C.red, marker: 'mRed', width: 1.9, dash: '5 4' });
arrowLine(1000, 748, 1000, 686, { color: C.red, marker: 'mRed', width: 1.9, dash: '5 4' });

t(88, 936, 'chat 与 task 在分流处彻底分开；后续所有任务状态都统一进入事件账本。', { size: 11.4, fill: C.muted });

// panel B
r(64, 976, 2072, 394, { fill: C.panel, stroke: '#E5EBF4', rx: 28, filter: 'url(#panelShadow)' });
panelHeader(64, 976, 2072, '02', '事实与反馈', 'EVENTS & FEEDBACK', '状态先落账，界面再刷新', C.violet, C.violetSoft);

eventCard({ x: 88, y: 1058, w: 380, h: 150, title: '每一步状态变化', tag: 'task / run / approval / effect', iconName: 'pulse', accent: C.violet, soft: C.violetSoft, lines: ['任务创建、执行、审批、副作用', '都会追加一条事件'] });
eventCard({ x: 488, y: 1058, w: 480, h: 150, title: 'SQLite 事件账本', tag: '唯一事实源', iconName: 'db', accent: C.violet, soft: C.violetSoft, lines: ['只追加；事务写；顺序单调', '事件与业务投影一起更新'] });
eventCard({ x: 988, y: 1058, w: 480, h: 150, title: 'SSE 推送', tag: '/api/events', iconName: 'pulse', accent: C.teal, soft: C.tealSoft, lines: ['先回放历史，再订阅实时事件', '断线后从最后游标继续'] });
eventCard({ x: 1488, y: 1058, w: 624, h: 150, title: '界面自动刷新', tag: 'TanStack Query', iconName: 'web', accent: C.blue, soft: C.blueSoft, lines: ['收到事件后使相关缓存失效', '任务与审批状态立即更新'] });

arrowLine(468, 1133, 488, 1133, { color: C.violet, marker: 'mSlate', width: 2.2 });
arrowLine(968, 1133, 988, 1133, { color: C.violet, marker: 'mSlate', width: 2.2 });
arrowLine(1468, 1133, 1488, 1133, { color: C.teal, marker: 'mTeal', width: 2.2 });

// source-of-truth bar
r(88, 1240, 2024, 80, { fill: C.card, stroke: C.border, rx: 18, filter: 'url(#cardShadow)' });
r(110, 1258, 44, 44, { fill: C.violetSoft, stroke: 'none', rx: 13 });
icon('db', 120, 1268, 24, C.violet, 1.75);
t(172, 1280, '事件账本 = 唯一事实源', { size: 16.2, fill: C.ink, weight: 700 });
t(172, 1302, '界面只读取投影；历史不可改写，投影可以重建。', { size: 11.8, fill: C.muted });
['可回放', '可重建', '可审计'].forEach((label, i) => {
  const x = 1768 + i * 108;
  r(x, 1261, 98, 36, { fill: C.violetSoft, stroke: C.violetLine, rx: 11 });
  t(x + 49, 1285, label, { size: 11.5, fill: C.violet, weight: 600, anchor: 'middle' });
});
t(1100, 1350, '反馈闭合：状态变化 → 事件 → 界面刷新', { size: 11.4, fill: C.faint, anchor: 'middle' });

// footer
r(64, 1408, 2072, 52, { fill: 'rgba(255,255,255,0.82)', stroke: C.borderSoft, rx: 16 });
t(86, 1440, '基于源码整理 · 简化版只保留主链和关键分支', { size: 12.1, fill: C.muted });
S.push(`<line x1="700" y1="1433" x2="748" y2="1433" stroke="#2563EB" stroke-width="2.3" stroke-linecap="round"/>`);
t(760, 1437, '主数据流', { size: 11.5, fill: C.muted });
S.push(`<line x1="900" y1="1433" x2="948" y2="1433" stroke="#0E8587" stroke-width="2.3" stroke-dasharray="6 5" stroke-linecap="round"/>`);
t(960, 1437, '自动 / 来源旁路', { size: 11.5, fill: C.muted });
S.push(`<line x1="1160" y1="1433" x2="1208" y2="1433" stroke="#B4680B" stroke-width="2.3" stroke-dasharray="4 4" stroke-linecap="round"/>`);
t(1220, 1437, '审批 / 继续任务', { size: 11.5, fill: C.muted });
S.push(`<line x1="1438" y1="1433" x2="1486" y2="1433" stroke="#B54747" stroke-width="2.3" stroke-dasharray="5 4" stroke-linecap="round"/>`);
t(1498, 1437, '失败重试 / 对账', { size: 11.5, fill: C.muted });
t(2116, 1437, 'loopback only · 127.0.0.1', { size: 10.5, fill: C.faint, family: MONO, anchor: 'end' });

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">\n${S.join('\n')}\n</svg>`;
fs.mkdirSync('assets', { recursive: true });
fs.writeFileSync('assets/Hearth-Flow-Simple-Light.svg', svg, 'utf8');
const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:${W}px;height:${H}px;overflow:hidden;background:#F4F7FB}svg{display:block}</style></head><body>${svg}</body></html>`;
fs.writeFileSync('assets/.hearth-flow-simple-preview.html', html, 'utf8');
console.log('wrote SVG', Buffer.byteLength(svg), 'bytes; nodes', S.length);
