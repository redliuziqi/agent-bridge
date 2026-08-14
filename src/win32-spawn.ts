import { existsSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

/**
 * Windows spawn compatibility helpers.
 *
 * Two independent Windows-only failure modes make a bare
 * `spawn("claude", args, { env: process.env })` fail with ENOENT even when the
 * command IS on PATH:
 *
 * 1. **PATH key casing.** Windows env vars are case-insensitive, but a JS object
 *    is not. Bun preserves the OS casing in `process.env`, which under
 *    PowerShell/cmd is `Path` — NOT `PATH`. libuv's exe lookup reads the
 *    exact `PATH` key from the explicit `env` object, finds nothing, and
 *    searches an empty path list. (Under Git Bash the var arrives as `PATH`,
 *    which is why the same binary works there — the bug looks non-deterministic
 *    but is purely shell-dependent.)
 *
 * 2. **Missing extension.** `claude` / `codex` on Windows are npm `.cmd` shims.
 *    libuv does not apply PATHEXT to a bare name, so even a correct PATH does
 *    not resolve `claude` → `claude.cmd`.
 *
 * Both are fixed WITHOUT `shell: true`, which would require quoting argv values
 * like `plugin:agentbridge@agentbridge-local` and is a command-injection risk.
 */

/** Default PATHEXT used when the variable is absent from the environment. */
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

/**
 * Case-insensitively read an environment variable, preferring an exact match.
 *
 * Exported for tests; also used to find `Path` when `PATH` is absent.
 */
export function getEnvVar(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const exact = env[name];
  if (exact !== undefined) return exact;
  const lower = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower) return env[key];
  }
  return undefined;
}

/**
 * Return an env object safe to hand to `spawn` on the current platform.
 *
 * On win32, guarantees an uppercase `PATH` key (copied from whatever casing the
 * shell used) so libuv's exe lookup sees the real search path. Non-win32
 * platforms are returned unchanged — POSIX env vars are case-sensitive and
 * `PATH` is already canonical there.
 *
 * Pure: never mutates the input.
 */
export function normalizeSpawnEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  if (platform !== "win32") return env;

  const pathValue = getEnvVar(env, "PATH");
  if (pathValue === undefined || env.PATH === pathValue) {
    // Nothing to fix: either there is no PATH at all (leave the failure to the
    // caller, whose error message is more actionable), or `PATH` already holds
    // the right value.
    return env;
  }

  return { ...env, PATH: pathValue };
}

/**
 * Resolve `command` to a concrete file on win32 by walking PATH × PATHEXT.
 *
 * Returns the absolute path of the first hit, or `null` when nothing matches
 * (callers then spawn the bare name and surface their own not-found message).
 * A command that already has a path separator or an extension we can stat is
 * returned as-is. Non-win32 platforms always return `null` — libuv's own lookup
 * is correct there.
 *
 * `exists` is injectable so tests avoid touching the filesystem.
 */
export function resolveWindowsCommand(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = existsSync,
): string | null {
  if (platform !== "win32") return null;

  const extensions = (getEnvVar(env, "PATHEXT") ?? DEFAULT_PATHEXT)
    .split(";")
    .map((ext) => ext.trim())
    .filter((ext) => ext.length > 0);

  // An explicit path (absolute or containing a separator) bypasses PATH search
  // but still needs PATHEXT probing for the extension-less case.
  if (isAbsolute(command) || command.includes("/") || command.includes("\\")) {
    if (exists(command)) return command;
    for (const ext of extensions) {
      const candidate = command + ext;
      if (exists(candidate)) return candidate;
    }
    return null;
  }

  const searchDirs = (getEnvVar(env, "PATH") ?? "")
    .split(delimiter)
    // Strip the quotes Windows tolerates in PATH entries; an empty entry means
    // "current directory" on Windows, which we deliberately skip (exe-in-cwd
    // hijacking is exactly the behaviour we do not want to inherit).
    .map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"))
    .filter((dir) => dir.length > 0);

  for (const dir of searchDirs) {
    // PATHEXT candidates ONLY — deliberately never the bare name. npm installs
    // BOTH `claude` (a POSIX sh shim for Git Bash, not executable by Windows)
    // and `claude.cmd` into the same directory; probing the bare name first
    // would resolve to the sh script and fail at exec time. Windows itself only
    // considers PATHEXT extensions executable, so this matches cmd.exe.
    const bare = join(dir, command);
    for (const ext of extensions) {
      const candidate = bare + ext;
      if (exists(candidate)) return candidate;
    }
  }

  return null;
}

/**
 * Convenience wrapper: the command to actually spawn.
 *
 * Falls back to the original name when resolution fails so the caller's own
 * ENOENT handler (with its install hint) still runs.
 */
export function spawnCommand(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  return resolveWindowsCommand(command, env, platform) ?? command;
}
