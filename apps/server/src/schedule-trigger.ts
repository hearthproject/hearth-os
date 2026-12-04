/**
 * Parses a human task description into a cron trigger.
 *
 * The schedules form only asks for "what to do and when". This module turns
 * the common Chinese/English time phrases into one or more cron expressions.
 * Several expressions are joined with `;` when a task fires at different
 * minutes of the day, because a single five-field cron cannot express exact
 * (hour, minute) pairs.
 */

const DEFAULT_TIMEZONE = "Asia/Shanghai";
const NUMBER_PATTERN = String.raw`(?:\d{1,2}|[零一二两三四五六七八九十]{1,3})`;

export class ScheduleTriggerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleTriggerError";
  }
}

export interface ParsedScheduleTrigger {
  /** One or more cron expressions joined with `;`. */
  cron: string;
  timezone: string;
  /** Normalised trigger times such as 09:00, sorted by clock time. */
  times: string[];
}

type Recurrence =
  | { kind: "minutes"; every: number }
  | { kind: "hours"; every: number; minute: number }
  | { kind: "daily" }
  | { kind: "weekly"; days: number[] }
  | { kind: "monthly"; day: number };

interface TimePoint {
  hour: number;
  minute: number;
}

type Period = "凌晨" | "早上" | "上午" | "中午" | "下午" | "傍晚" | "晚上" | "深夜";

const PERIODS: ReadonlyArray<readonly [string, Period]> = [
  ["凌晨", "凌晨"],
  ["午夜", "凌晨"],
  ["早上", "早上"],
  ["早晨", "早上"],
  ["上午", "上午"],
  ["中午", "中午"],
  ["下午", "下午"],
  ["傍晚", "傍晚"],
  ["晚上", "晚上"],
  ["每晚", "晚上"],
  ["夜里", "晚上"],
  ["夜间", "晚上"],
  ["深夜", "深夜"],
  ["每早", "早上"]
];

const CN_DIGITS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
};

const WEEKDAY_DIGITS: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 0,
  天: 0
};

export function parseScheduleTrigger(text: string, timezone = DEFAULT_TIMEZONE): ParsedScheduleTrigger {
  const normalized = normalize(text);
  const recurrence = detectRecurrence(normalized);
  if (!recurrence) {
    throw new ScheduleTriggerError(
      "没有识别到触发频率。请把内容和时间写在一起，例如“每天 09:00、18:30 汇总行业动态”或“每周一 10:00 生成本周周报”。"
    );
  }

  if (recurrence.kind === "minutes") {
    return { cron: `*/${recurrence.every} * * * *`, timezone, times: [] };
  }
  if (recurrence.kind === "hours") {
    const cron = recurrence.every === 1
      ? `${recurrence.minute} * * * *`
      : `${recurrence.minute} */${recurrence.every} * * *`;
    return { cron, timezone, times: [] };
  }

  const extracted = extractTimes(normalized);
  const fallback = extracted.length === 0 ? defaultPeriodTime(normalized) : null;
  const points = extracted.length > 0 ? extracted : fallback ? [fallback] : [];
  if (points.length === 0) {
    throw new ScheduleTriggerError(
      "没有识别到具体触发时间。请写明时刻，例如“每天 09:00 和 18:30”，或“每个工作日 09:30”。"
    );
  }

  return {
    cron: buildRecurringCron(recurrence, points),
    timezone,
    times: points.map(formatTimePoint)
  };
}

function normalize(value: string): string {
  return value
    .replace(/[０-９]/g, (character) => String.fromCharCode(character.charCodeAt(0) - 0xfee0))
    .replace(/：/g, ":")
    .replace(/[，、]/g, ",")
    .replace(/；/g, ";")
    .replace(/　/g, " ");
}

function detectRecurrence(text: string): Recurrence | null {
  if (/每(?:隔)?\s*半\s*个?\s*小时/.test(text)) return { kind: "minutes", every: 30 };

  const everyMinutes = new RegExp(`每(?:隔)?\\s*(${NUMBER_PATTERN})\\s*分钟`).exec(text);
  if (everyMinutes) {
    const every = readNumber(everyMinutes[1] ?? "");
    if (every !== null && every >= 1 && every <= 59) return { kind: "minutes", every };
    if (every !== null && every % 60 === 0 && every / 60 >= 1 && every / 60 <= 23) {
      return { kind: "hours", every: every / 60, minute: 0 };
    }
  }

  const everyHours = new RegExp(`每(?:隔)?\\s*(${NUMBER_PATTERN})\\s*个?\\s*小时`).exec(text);
  if (everyHours) {
    const every = readNumber(everyHours[1] ?? "");
    if (every !== null && every >= 1 && every <= 23) return { kind: "hours", every, minute: readHourlyMinute(text) };
  }

  if (/每小时|每个小时/.test(text)) {
    return { kind: "hours", every: 1, minute: readHourlyMinute(text) };
  }

  if (
    /(?:每个?)?工作日|周[一1]\s*(?:至|到|~|-)\s*周?[五5]|星期[一1]\s*(?:至|到|~|-)\s*(?:星期)?[五5]|礼拜[一1]\s*(?:至|到|~|-)\s*(?:礼拜)?[五5]|weekdays?/i.test(
      text
    )
  ) {
    return { kind: "weekly", days: [1, 2, 3, 4, 5] };
  }

  if (/每(?:个)?\s*周末/.test(text)) return { kind: "weekly", days: [0, 6] };

  const weeklyStart = /每(?:个)?\s*(?:周|星期|礼拜)/.exec(text);
  if (weeklyStart) {
    const days = extractWeekdays(text.slice(weeklyStart.index + weeklyStart[0].length));
    return { kind: "weekly", days: days.length > 0 ? days.sort((left, right) => left - right) : [1] };
  }

  const monthly = new RegExp(`每(?:个)?\\s*月(?:的)?\\s*(${NUMBER_PATTERN})\\s*[号日]`).exec(text);
  if (monthly) {
    const day = readNumber(monthly[1] ?? "");
    if (day !== null && day >= 1 && day <= 31) return { kind: "monthly", day };
  }
  if (/每(?:个)?\s*月/.test(text)) return { kind: "monthly", day: 1 };

  const englishWeekday = /\bevery\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.exec(text);
  if (englishWeekday) {
    return { kind: "weekly", days: [englishWeekdayNumber(englishWeekday[1] ?? "")] };
  }

  if (/每天|每日|天天|每晚|每早|every\s+day|daily/i.test(text)) return { kind: "daily" };

  return null;
}

function readHourlyMinute(text: string): number {
  const minute = new RegExp(`每小时(?:的)?\\s*第?\\s*(${NUMBER_PATTERN})\\s*分`).exec(text);
  if (!minute) return 0;
  const value = readNumber(minute[1] ?? "");
  return value !== null && value >= 0 && value <= 59 ? value : 0;
}

function readNumber(raw: string): number | null {
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const value = Number(raw);
    return Number.isInteger(value) ? value : null;
  }
  if (raw === "十") return 10;
  if (raw.includes("十")) {
    const [tensRaw = "", onesRaw = ""] = raw.split("十");
    const tens = tensRaw ? CN_DIGITS[tensRaw] : 1;
    const ones = onesRaw ? CN_DIGITS[onesRaw] : 0;
    if (tens === undefined || ones === undefined) return null;
    return tens * 10 + ones;
  }
  let value = 0;
  for (const character of raw) {
    const digit = CN_DIGITS[character];
    if (digit === undefined) return null;
    value = value * 10 + digit;
  }
  return value;
}

/**
 * Reads the weekday list immediately after “每周/每星期/每礼拜”.
 * It stops at the first character that cannot belong to a day list so text
 * such as “每周一整理上周五的数据” does not pick up “周五”.
 */
function extractWeekdays(tail: string): number[] {
  const days: number[] = [];
  for (let index = 0; index < tail.length && index < 20; index += 1) {
    const character = tail[index] ?? "";
    if (character === "周" || character === "星" || character === "期" || character === "礼" || character === "拜") continue;
    const day = WEEKDAY_DIGITS[character];
    if (day !== undefined) {
      if (!days.includes(day)) days.push(day);
      continue;
    }
    if (character === "末") {
      for (const weekendDay of [6, 0]) if (!days.includes(weekendDay)) days.push(weekendDay);
      continue;
    }
    if (/^[1-7]$/.test(character)) {
      const next = tail[index + 1];
      if (next === undefined || next === " " || next === "," || next === "和" || next === "与" || next === "及") {
        const day = character === "7" ? 0 : Number(character);
        if (!days.includes(day)) days.push(day);
        continue;
      }
      break;
    }
    if (character === " " || character === "," || character === "和" || character === "与" || character === "及") continue;
    break;
  }
  return days;
}

function englishWeekdayNumber(value: string): number {
  const days: Record<string, number> = {
    sunday: 0,
    monday: 1,
    tuesday: 2,
    wednesday: 3,
    thursday: 4,
    friday: 5,
    saturday: 6
  };
  return days[value.toLowerCase()] ?? 1;
}

function extractTimes(text: string): TimePoint[] {
  const pattern = new RegExp(
    String.raw`(\d{1,2})\s*:\s*(\d{1,2})`
      + String.raw`|(${NUMBER_PATTERN})\s*(?:点|时)\s*(?:(半|整)|(${NUMBER_PATTERN})\s*分?)?`
      + String.raw`|(\d{1,2})\s*(am|pm)`,
    "gi"
  );
  const points: TimePoint[] = [];
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    const after = text.slice(index + match[0].length, index + match[0].length + 3);
    if (/^(?:前|之前)/.test(after.trimStart())) continue;

    let hour: number | null = null;
    let minute = 0;
    let period = findPeriod(text.slice(Math.max(0, index - 6), index));

    if (match[1] !== undefined) {
      hour = readNumber(match[1]);
      minute = readNumber(match[2] ?? "") ?? -1;
      const trailing = /^\s*(am|pm)/i.exec(after);
      if (trailing) period = trailing[1]?.toLowerCase() === "pm" ? "下午" : "早上";
    } else if (match[3] !== undefined) {
      hour = readNumber(match[3]);
      if (match[4] === "半") minute = 30;
      else if (match[4] === "整") minute = 0;
      else if (match[5] !== undefined) minute = readNumber(match[5]) ?? -1;
    } else if (match[6] !== undefined) {
      hour = readNumber(match[6]);
      period = match[7]?.toLowerCase() === "pm" ? "下午" : "早上";
    }

    if (hour === null || hour < 0 || hour > 23 || minute < 0 || minute > 59) continue;
    const adjusted = adjustHour(hour, period);
    if (adjusted < 0 || adjusted > 23) continue;
    if (!points.some((point) => point.hour === adjusted && point.minute === minute)) {
      points.push({ hour: adjusted, minute });
    }
  }
  return points.sort((left, right) => left.hour - right.hour || left.minute - right.minute);
}

function findPeriod(before: string): Period | null {
  let best: { index: number; period: Period } | null = null;
  for (const [word, period] of PERIODS) {
    const index = before.lastIndexOf(word);
    if (index < 0) continue;
    if (!best || index > best.index) best = { index, period };
  }
  return best?.period ?? null;
}

function adjustHour(hour: number, period: Period | null): number {
  if (!period) return hour;
  switch (period) {
    case "凌晨":
      return hour === 12 ? 0 : hour;
    case "早上":
    case "上午":
      return hour;
    case "中午":
      return hour < 6 ? hour + 12 : hour;
    case "下午":
    case "傍晚":
      return hour < 12 ? hour + 12 : hour;
    case "晚上":
    case "深夜":
      return hour === 12 ? 0 : hour < 6 ? hour : hour + 12;
    default:
      return hour;
  }
}

function defaultPeriodTime(text: string): TimePoint | null {
  if (/每早|早上|早晨|上午/.test(text)) return { hour: 8, minute: 0 };
  if (/中午/.test(text)) return { hour: 12, minute: 0 };
  if (/下午/.test(text)) return { hour: 14, minute: 0 };
  if (/傍晚/.test(text)) return { hour: 18, minute: 0 };
  if (/每晚|晚上|夜里|夜间|深夜/.test(text)) return { hour: 20, minute: 0 };
  if (/凌晨|午夜/.test(text)) return { hour: 5, minute: 0 };
  return null;
}

function buildRecurringCron(recurrence: Extract<Recurrence, { kind: "daily" | "weekly" | "monthly" }>, points: TimePoint[]): string {
  const hoursByMinute = new Map<number, number[]>();
  for (const point of points) {
    const hours = hoursByMinute.get(point.minute) ?? [];
    if (!hours.includes(point.hour)) hours.push(point.hour);
    hoursByMinute.set(point.minute, hours);
  }
  const expressions: string[] = [];
  for (const [minute, hours] of [...hoursByMinute.entries()].sort((left, right) => left[0] - right[0])) {
    const hourField = hours.sort((left, right) => left - right).join(",");
    if (recurrence.kind === "daily") {
      expressions.push(`${minute} ${hourField} * * *`);
    } else if (recurrence.kind === "weekly") {
      expressions.push(`${minute} ${hourField} * * ${formatDayField(recurrence.days)}`);
    } else {
      expressions.push(`${minute} ${hourField} ${recurrence.day} * *`);
    }
  }
  return expressions.join(";");
}

function formatDayField(days: number[]): string {
  const sorted = [...new Set(days)].sort((left, right) => left - right);
  const parts: string[] = [];
  let index = 0;
  while (index < sorted.length) {
    const start = sorted[index]!;
    if (start === 0) {
      parts.push("0");
      index += 1;
      continue;
    }
    let end = start;
    while (index + 1 < sorted.length && sorted[index + 1] === end + 1 && end + 1 <= 6) {
      index += 1;
      end = sorted[index]!;
    }
    if (end - start >= 2) parts.push(`${start}-${end}`);
    else if (end > start) parts.push(`${start},${end}`);
    else parts.push(String(start));
    index += 1;
  }
  return parts.join(",");
}

function formatTimePoint(point: TimePoint): string {
  return `${String(point.hour).padStart(2, "0")}:${String(point.minute).padStart(2, "0")}`;
}
