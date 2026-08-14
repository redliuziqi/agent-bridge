import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Guard test: every production spawn that passes an EXPLICIT `env` option must
 * resolve its command through `spawnCommand` (src/win32-spawn.ts).
 *
 * The precise Windows failure condition, established by probing this machine:
 * passing an explicit `env` object is what breaks. Without `env`, libuv consults
 * the real (case-insensitive) process environment and resolves `.cmd` shims
 * fine; with an explicit `env` it reads only the exact `PATH` key — which Bun
 * exposes as `Path` under PowerShell/cmd — and searches an empty path list.
 *
 * So `execFileSync("claude", [...])` with no env is SAFE and deliberately not
 * flagged, while `spawn("codex", …, { env })` is not.
 *
 * Why source-level rather than behavioural: these call sites read `process.env`
 * directly and spawn real binaries, so a unit test cannot observe the fix
 * without heavy DI. This is cheap and catches the regression that actually
 * happened — `spawn("codex", …)` in codex-adapter.ts kept the daemon dying with
 * `uv_spawn 'codex'` ENOENT long after the CLI wrappers were fixed.
 */

const SRC = join(import.meta.dir, "..");

/** Bare command names resolved via PATH that are `.cmd` shims on Windows. */
const EXTERNAL_COMMANDS = ["claude", "codex", "npm", "bun", "node"];

function productionFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      // Tests may spawn freely; only shipped code must be Windows-safe.
      if (entry === "unit-test" || entry === "integration-test") continue;
      productionFiles(full, acc);
      continue;
    }
    if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) acc.push(full);
  }
  return acc;
}

describe("win32 spawn call sites", () => {
  const files = productionFiles(SRC);

  test("finds production sources to scan (guards against a broken glob)", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  test("no production spawn combines a bare external command with explicit env", () => {
    const offenders: string[] = [];

    for (const file of files) {
      if (file.endsWith("win32-spawn.ts")) continue; // its doc comment cites the bad shape
      const src = readFileSync(file, "utf-8");

      for (const cmd of EXTERNAL_COMMANDS) {
        // Match the call plus its options object (spawns are multi-line), then
        // flag only those passing an explicit `env`.
        const call = new RegExp(
          `(spawn|spawnSync|execFile|execFileSync)\\(\\s*["'\`]${cmd}["'\`][\\s\\S]{0,400}?\\n\\s*\\}\\)`,
          "g",
        );
        for (const match of src.matchAll(call)) {
          if (!/\benv\s*:/.test(match[0])) continue; // no explicit env → safe
          const line = src.slice(0, match.index).split("\n").length;
          offenders.push(`${file.slice(SRC.length + 1)}:${line}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  test("the four known spawn sites import the win32 helpers", () => {
    // Each of these spawns an external binary; a missing import means the file
    // was edited back to a bare spawn.
    const required = [
      "cli/claude.ts",
      "cli/codex.ts",
      "codex-adapter.ts",
      "codex-transport.ts",
      "update-notifier.ts",
    ];
    for (const rel of required) {
      const src = readFileSync(join(SRC, rel), "utf-8");
      expect(src).toContain("spawnCommand");
      expect(src).toContain("./win32-spawn");
    }
  });
});
