/**
 * Turn task events into SFT / DPO JSONL rows.
 *
 * Pure functions only: the CLI in `scripts/data/export-trajectories.ts` owns
 * file and database I/O. Secrets are redacted before a row leaves the process;
 * DPO rows require an explicit `task.preference` event and are never invented.
 */

export interface EventEnvelopeLike {
  seq: number;
  type: string;
  taskId: string | null;
  payload: unknown;
  createdAt: string;
}

type Json = Record<string, unknown>;

export interface TrajectoryStep {
  state: string;
  action: { tool: string | null; arguments: unknown };
  observation: string;
  reward: number;
  done: boolean;
}

export interface Episode {
  taskId: string;
  goal: string;
  status: string;
  createdAt: string;
  messages: Array<{ role: "assistant" | "user" | "tool"; content: string; name?: string }>;
  steps: TrajectoryStep[];
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(sk|pk|ghp|gho|ghs|xox[baprs])[-_][A-Za-z0-9_-]{12,}\b/g, "[REDACTED_TOKEN]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [REDACTED]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]"],
  [/(?:api[_-]?key|token|password|secret)\s*[:=]\s*["']?[^\s"',]{8,}/gi, "[REDACTED_SECRET]"]
];

export function redactTrajectorySecrets(text: string): string {
  let output = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) output = output.replace(pattern, replacement);
  return output;
}

function asRecord(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Json : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : "";
}

function clip(value: string, limit = 2000): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}…[${value.length - limit} chars]`;
}

/** Build one episode per task from raw events, in seq order. */
export function buildEpisodes(events: EventEnvelopeLike[]): Episode[] {
  const byTask = new Map<string, Episode>();
  for (const event of events) {
    if (!event.taskId) continue;
    const payload = asRecord(event.payload);
    let episode = byTask.get(event.taskId);
    if (!episode) {
      episode = {
        taskId: event.taskId,
        goal: text(payload.goal),
        status: "unknown",
        createdAt: event.createdAt,
        messages: [],
        steps: []
      };
      byTask.set(event.taskId, episode);
    }
    if (!episode.goal && typeof payload.goal === "string") episode.goal = payload.goal;
    if (event.type === "assistant.message" && typeof payload.text === "string" && payload.text.trim()) {
      episode.messages.push({ role: "assistant", content: redactTrajectorySecrets(payload.text) });
    } else if (event.type === "tool.finished") {
      const call = asRecord(payload.call ?? payload.tool);
      const result = asRecord(payload.result);
      const name = text(call.name) || text(payload.name) || "tool";
      const output = clip(redactTrajectorySecrets(text(result.content) || text(payload.output)));
      episode.messages.push({ role: "tool", name, content: output });
      episode.steps.push({
        state: episode.messages.filter((message) => message.role !== "tool").slice(-1)[0]?.content.slice(0, 400) ?? "",
        action: { tool: name, arguments: call.arguments ?? payload.arguments ?? null },
        observation: output,
        reward: 0,
        done: false
      });
    } else if (event.type === "run.finished" || event.type === "task.finished" || event.type === "task.completed") {
      episode.status = text(payload.status) || "completed";
    } else if (event.type === "task.failed" || event.type === "run.failed") {
      episode.status = "failed";
    }
  }
  const episodes = [...byTask.values()];
  for (const episode of episodes) {
    const reward = episode.status === "failed" ? -1 : episode.status === "completed" || episode.status === "succeeded" ? 1 : 0;
    for (const [index, step] of episode.steps.entries()) {
      step.reward = reward;
      step.done = index === episode.steps.length - 1;
    }
  }
  return episodes;
}

export function toSft(episodes: Episode[]): Json[] {
  return episodes
    .filter((episode) => episode.goal.trim() && episode.messages.length > 0)
    .map((episode) => ({
      messages: [
        { role: "user", content: redactTrajectorySecrets(episode.goal) },
        ...episode.messages.map((message) => message.role === "tool"
          ? { role: "tool", name: message.name, content: message.content }
          : { role: message.role, content: message.content })
      ],
      meta: {
        taskId: episode.taskId,
        status: episode.status,
        steps: episode.steps.length,
        createdAt: episode.createdAt,
        redacted: true
      }
    }));
}

/** DPO rows require an explicit `task.preference` event with chosen/rejected. */
export function toDpo(events: EventEnvelopeLike[]): Json[] {
  const rows: Json[] = [];
  for (const event of events) {
    if (event.type !== "task.preference") continue;
    const payload = asRecord(event.payload);
    const prompt = text(payload.prompt) || text(payload.goal);
    const chosen = text(payload.chosen);
    const rejected = text(payload.rejected);
    if (!prompt || !chosen || !rejected) continue;
    rows.push({
      prompt: redactTrajectorySecrets(prompt),
      chosen: redactTrajectorySecrets(chosen),
      rejected: redactTrajectorySecrets(rejected),
      meta: { taskId: event.taskId, source: "task.preference", createdAt: event.createdAt }
    });
  }
  return rows;
}

export function serializeJsonl(rows: Json[]): string {
  return rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : "");
}

export function validateSft(rows: Json[]): string[] {
  const issues: string[] = [];
  for (const [index, row] of rows.entries()) {
    const messages = row.messages;
    if (!Array.isArray(messages) || messages.length === 0) issues.push(`row ${index}: messages missing`);
    else if (!messages.some((message) => asRecord(message).role === "user")) issues.push(`row ${index}: no user message`);
    if (!asRecord(row.meta).taskId) issues.push(`row ${index}: meta.taskId missing`);
  }
  return issues;
}

export function validateDpo(rows: Json[]): string[] {
  const issues: string[] = [];
  for (const [index, row] of rows.entries()) {
    for (const key of ["prompt", "chosen", "rejected"]) {
      if (typeof row[key] !== "string" || (row[key] as string).length === 0) issues.push(`row ${index}: ${key} missing`);
    }
  }
  return issues;
}
