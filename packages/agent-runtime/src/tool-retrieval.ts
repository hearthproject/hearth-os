/**
 * Semantic-ish tool retrieval with a deterministic rerank.
 *
 * A harness with 30+ tools (builtin + MCP) drowns the model in schemas. The
 * retriever scores each tool against the user request with a small BM25-style
 * lexical model, optional embeddings, and an exact-name/verb rerank, then
 * returns the top-k names plus the reason for the metric `tool_selection`.
 */

export interface RetrievableTool {
  name: string;
  description: string;
  tags?: string[];
  /** Pre-computed embedding supplied by the caller; never fetched here. */
  embedding?: number[];
}

export interface ToolRetrievalHit {
  name: string;
  score: number;
  reason: "exact_name" | "verb" | "lexical" | "vector" | "hybrid";
}

export interface ToolRetrievalOptions {
  limit?: number;
  queryEmbedding?: number[];
  /** Minimum score; below this the tool is considered not retrieved. */
  threshold?: number;
}

const STOPWORDS = new Set(["the", "a", "an", "to", "of", "for", "and", "or", "in", "on", "with", "is", "are", "please", "help", "me", "my"]);

export function tokenizeForToolSearch(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/u)
    .map((token) => token.trim())
    .filter((token) => token.length > 0 && !STOPWORDS.has(token));
}

function lexicalScore(query: string[], tool: RetrievableTool): number {
  const haystack = tokenizeForToolSearch(`${tool.name} ${tool.description} ${(tool.tags ?? []).join(" ")}`);
  const counts = new Map<string, number>();
  for (const token of haystack) counts.set(token, (counts.get(token) ?? 0) + 1);
  let score = 0;
  for (const token of query) {
    const count = counts.get(token) ?? 0;
    if (count > 0) score += 1.2 + Math.log(1 + count);
    // Prefix match covers read/reading, write/writing, browser/browsing.
    else if (token.length >= 3 && haystack.some((item) => item.startsWith(token))) score += 0.6;
  }
  return score;
}

export function cosineSimilarity(left: number[], right: number[]): number {
  if (left.length === 0 || left.length !== right.length) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

const VERBS = new Set(["read", "write", "edit", "list", "search", "run", "kill", "capture", "fetch", "render", "patch", "rewind"]);

export function retrieveTools(
  query: string,
  tools: RetrievableTool[],
  options: ToolRetrievalOptions = {}
): ToolRetrievalHit[] {
  const queryTokens = tokenizeForToolSearch(query);
  const limit = Math.max(1, options.limit ?? 8);
  const threshold = options.threshold ?? 0.6;
  const scored = tools.map((tool): ToolRetrievalHit => {
    const name = tool.name.toLowerCase();
    const queryLower = query.toLowerCase();
    let score = lexicalScore(queryTokens, tool);
    let reason: ToolRetrievalHit["reason"] = "lexical";

    if (queryLower.includes(name) || queryLower.includes(name.replaceAll("_", " "))) {
      score += 8;
      reason = "exact_name";
    } else {
      const verb = queryTokens.find((token) => VERBS.has(token));
      if (verb && name.includes(verb)) {
        score += 3;
        reason = "verb";
      }
    }

    let vectorScore = 0;
    if (options.queryEmbedding && tool.embedding && options.queryEmbedding.length === tool.embedding.length) {
      vectorScore = cosineSimilarity(options.queryEmbedding, tool.embedding);
      score += vectorScore * 4;
      if (vectorScore > 0.35) reason = reason === "lexical" ? "vector" : "hybrid";
    }

    return { name: tool.name, score: Number(score.toFixed(3)), reason };
  });

  return scored
    .filter((hit) => hit.score >= threshold)
    .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name))
    .slice(0, limit);
}

/** Deferred catalog: keep the core tools plus the retrieved external tools. */
export function selectToolNames(always: string[], retrieved: ToolRetrievalHit[]): string[] {
  return [...new Set([...always, ...retrieved.map((hit) => hit.name)])];
}
