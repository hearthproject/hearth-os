import { join } from "node:path";

/**
 * Environment inherited by shell children. The command policy no longer confines
 * execution, but this allowlist still decides which host variables may reach a
 * tool process.
 */
const ENV_ALLOWLIST = [
  "PATH",
  "PATHEXT",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "SYSTEMDRIVE",
  "SystemDrive",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "ProgramW6432",
  "CommonProgramFiles",
  "PSModulePath",
  "HOME",
  "HOMEDRIVE",
  "HOMEPATH",
  "USERNAME",
  "USERDOMAIN",
  "LOGONSERVER",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "SHELL",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "PROCESSOR_IDENTIFIER",
  "OS"
];

const SECRET_ENV = /(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|SESSION|COOKIE|BEARER|AUTH)/i;
const UNSAFE_ENV = new Set([
  "NODE_OPTIONS",
  "PYTHONPATH",
  "PYTHONSTARTUP",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "GIT_SSH_COMMAND",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_KEY_0",
  "GIT_CONFIG_VALUE_0",
  "BASH_ENV",
  "ENV",
  "PROMPT_COMMAND",
  "SHELLOPTS",
  "PS4"
]);

function isAllowedEnvKey(key: string): boolean {
  if (key.startsWith("HEARTH_")) return false;
  if (UNSAFE_ENV.has(key.toUpperCase())) return false;
  if (SECRET_ENV.test(key)) return false;
  return true;
}

const EXTRA_ENV_BLOCKED = new Set(ENV_ALLOWLIST.map((key) => key.toLowerCase()));

function isAllowedExtraEnvKey(key: string): boolean {
  if (!isAllowedEnvKey(key)) return false;
  if (EXTRA_ENV_BLOCKED.has(key.toLowerCase())) return false;
  return true;
}

function copyAllowedValue(target: Record<string, string>, key: string, value: string | undefined): void {
  if (value === undefined) return;
  target[key] = value;
}

export function buildChildEnv(input: {
  base?: NodeJS.ProcessEnv;
  extra?: Record<string, string> | undefined;
  tempRoot: string;
  workspaceRoot: string;
}): Record<string, string> {
  const base = input.base ?? process.env;
  const result: Record<string, string> = {};
  const allowedLower = new Set(ENV_ALLOWLIST.map((key) => key.toLowerCase()));

  for (const [key, value] of Object.entries(base)) {
    if (!isAllowedEnvKey(key)) continue;
    if (!allowedLower.has(key.toLowerCase())) continue;
    copyAllowedValue(result, key, value);
  }

  if (!result.PATH && !result.Path) {
    const fallback = process.platform === "win32"
      ? [join(process.env.SystemRoot ?? "C:\\Windows", "System32"), process.env.SystemRoot ?? "C:\\Windows"]
      : ["/usr/local/bin", "/usr/bin", "/bin"];
    result.PATH = fallback.join(process.platform === "win32" ? ";" : ":");
  }

  if (process.platform === "win32") {
    const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
    const required = [
      join(systemRoot, "System32"),
      join(systemRoot, "System32", "WindowsPowerShell", "v1.0"),
      systemRoot
    ];
    const segments = (result.PATH ?? result.Path ?? "").split(";").filter(Boolean);
    for (const entry of required) {
      if (!segments.some((segment) => segment.toLowerCase() === entry.toLowerCase())) segments.push(entry);
    }
    result.PATH = segments.join(";");
    delete result.Path;
  }

  for (const [key, value] of Object.entries(input.extra ?? {})) {
    if (!isAllowedExtraEnvKey(key)) continue;
    copyAllowedValue(result, key, value);
  }

  result.TMP = input.tempRoot;
  result.TEMP = input.tempRoot;
  const cacheRoot = join(input.workspaceRoot, ".hearth", "cache");
  result.npm_config_cache = join(cacheRoot, "npm");
  result.YARN_CACHE_FOLDER = join(cacheRoot, "yarn");
  result.PIP_CACHE_DIR = join(cacheRoot, "pip");
  result.CARGO_HOME = join(cacheRoot, "cargo");
  result.GOMODCACHE = join(cacheRoot, "go-mod");
  return result;
}
