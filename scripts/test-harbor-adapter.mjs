import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const siblingEval = resolve(dirname(root), "hearth-eval");
const candidates = [
  process.env.HARBOR_PYTHON,
  join(siblingEval, ".hearth", "harbor-venv", "Scripts", "python.exe"),
  join(siblingEval, ".hearth", "harbor-venv", "bin", "python")
].filter(Boolean);
const python = candidates.find((candidate) => existsSync(candidate));
if (!python) {
  console.error("Harbor Python was not found. Set HARBOR_PYTHON or install Harbor in ../hearth-eval/.hearth/harbor-venv.");
  process.exit(1);
}

const result = spawnSync(
  python,
  ["-m", "unittest", "integrations.harbor.test_hearth_agent", "-v"],
  {
    cwd: root,
    env: {
      ...process.env,
      PYTHONPATH: [join(root, "integrations", "harbor"), process.env.PYTHONPATH]
        .filter(Boolean)
        .join(process.platform === "win32" ? ";" : ":")
    },
    stdio: "inherit"
  }
);
if (result.error) throw result.error;
process.exit(result.status ?? 1);
