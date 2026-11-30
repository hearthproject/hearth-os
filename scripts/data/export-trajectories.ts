/**
 * CLI: export Hearth run events to SFT / DPO JSONL.
 *
 *   npm run data:export -- --format sft --db .hearth/hearth.db --out data/trajectories
 *
 * Pure shaping/redaction lives in `packages/agent-runtime/src/trajectory-export.ts`.
 * The script never calls a model and never fabricates preference pairs.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { HearthStore } from "../../packages/eventlog/src/index.ts";
import {
  buildEpisodes,
  serializeJsonl,
  toDpo,
  toSft,
  validateDpo,
  validateSft
} from "../../packages/agent-runtime/src/trajectory-export.ts";

function parseArgs(argv: string[]): { db: string; out: string; format: "sft" | "dpo"; limit: number } {
  const args = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key?.startsWith("--")) continue;
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) continue;
    args.set(key.slice(2), value);
  }
  const repoRoot = resolve(import.meta.dirname, "../..");
  return {
    db: resolve(args.get("db") ?? resolve(repoRoot, ".hearth/hearth.db")),
    out: resolve(args.get("out") ?? resolve(repoRoot, "data/trajectories")),
    format: args.get("format") === "dpo" ? "dpo" : "sft",
    limit: Math.max(1, Number(args.get("limit") ?? 500) || 500)
  };
}

const options = parseArgs(process.argv.slice(2));
const store = new HearthStore(options.db);
const events = store.listEvents(0).slice(0, options.limit);
const episodes = buildEpisodes(events);
const sft = toSft(episodes);
const dpo = toDpo(events);
const rows = options.format === "dpo" ? dpo : sft;
const issues = options.format === "dpo" ? validateDpo(rows) : validateSft(rows);
mkdirSync(dirname(options.out), { recursive: true });
const file = resolve(options.out, `trajectories.${options.format}.jsonl`);
writeFileSync(file, serializeJsonl(rows), "utf8");
process.stdout.write(JSON.stringify({
  ok: issues.length === 0,
  db: options.db,
  file,
  format: options.format,
  episodes: episodes.length,
  rows: rows.length,
  issues
}, null, 2) + "\n");
if (issues.length > 0) process.exitCode = 1;
