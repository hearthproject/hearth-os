#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "scenarios", "manifest.json"), "utf8"));
const scenarios = Array.isArray(manifest.scenarios) ? manifest.scenarios : [];
const p0 = scenarios.filter((scenario) => scenario.priority === "P0").length;
const p1 = scenarios.filter((scenario) => scenario.priority === "P1").length;
const totalRuns = scenarios.reduce((sum, scenario) => sum + Number(scenario.repeat ?? 0), 0);
const fact = `${scenarios.length} 个白盒场景（P0 ${p0}、P1 ${p1}，默认 ${totalRuns} 次运行）`;

const targets = [
  "README.md",
  "scenarios/README.md",
  "docs/development/index.md",
  "docs/development/scenarios.md",
  "docs/evidence/technical-report.md",
  "docs/evidence/capability-matrix.md",
  "docs/index.md",
  "docs/architecture/product/evaluation.md"
];

const failures = [];
for (const relativePath of targets) {
  const text = readFileSync(join(root, relativePath), "utf8").replace(/\r\n/g, "\n");
  if (!text.includes(fact)) failures.push(`${relativePath}: missing "${fact}"`);

  for (const match of text.matchAll(/(\d+)\s*个白盒场景/g)) {
    if (Number(match[1]) !== scenarios.length) failures.push(`${relativePath}: scenario count ${match[1]} != ${scenarios.length}`);
  }
  for (const match of text.matchAll(/\bP0\s*[:：]?\s*(\d+)/g)) {
    if (Number(match[1]) !== p0) failures.push(`${relativePath}: P0 count ${match[1]} != ${p0}`);
  }
  for (const match of text.matchAll(/\bP1\s*[:：]?\s*(\d+)/g)) {
    if (Number(match[1]) !== p1) failures.push(`${relativePath}: P1 count ${match[1]} != ${p1}`);
  }
  for (const match of text.matchAll(/(\d+)\s*(?:runs|次运行)(?![A-Za-z0-9_])/g)) {
    if (Number(match[1]) !== totalRuns) failures.push(`${relativePath}: total runs ${match[1]} != ${totalRuns}`);
  }
}

if (failures.length > 0) {
  console.error("Scenario documentation facts are stale:");
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`Scenario documentation facts match manifest: ${fact}.`);
