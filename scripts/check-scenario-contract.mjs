#!/usr/bin/env node
// Verifies that the scenario report schema vendored in hearth-os matches the
// canonical copy in @hearth/eval-contract. Set HEARTH_EVAL_REPO to check a
// sibling checkout; without it the local schema is only parsed as JSON.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const local = join(root, "scenarios", "schema", "scenario-report.v1.json");
const localText = readFileSync(local, "utf8");
JSON.parse(localText);

const evalRoot = process.env.HEARTH_EVAL_REPO;
if (!evalRoot) {
  console.log("scenario-report.v1.json parsed; set HEARTH_EVAL_REPO to compare with @hearth/eval-contract");
  process.exit(0);
}
const canonical = readFileSync(join(evalRoot, "packages", "eval-contract", "schema", "scenario-report.v1.json"), "utf8");
if (canonical.replace(/\r\n/g, "\n") !== localText.replace(/\r\n/g, "\n")) {
  console.error("scenario-report schema drift: hearth-os copy does not match @hearth/eval-contract");
  process.exit(1);
}
console.log("scenario-report schema matches @hearth/eval-contract");
