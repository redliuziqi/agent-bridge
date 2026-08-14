import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * `plugins/agentbridge/hooks/hooks.json` is consumed by BOTH hosts, and their
 * parsers do not agree: Claude Code silently ignores unknown top-level keys,
 * while Codex hard-fails the whole file —
 *
 *   ⚠ failed to parse plugin hooks config …/hooks/hooks.json:
 *     unknown field `description`, expected `hooks` at line 2 column 15
 *
 * …which silently disabled the SessionStart health-check hook for Codex users.
 * Codex accepts only `hooks`, so keep the file to that single key and put any
 * explanatory prose in the hook script instead.
 */

const HOOKS_JSON = join(import.meta.dir, "..", "..", "plugins", "agentbridge", "hooks", "hooks.json");

describe("plugin hooks.json stays parseable by both hosts", () => {
  const raw = readFileSync(HOOKS_JSON, "utf-8");
  const parsed = JSON.parse(raw) as Record<string, unknown>;

  test("declares exactly one top-level key: `hooks`", () => {
    // Codex's parser rejects ANY sibling key, not just `description`.
    expect(Object.keys(parsed)).toEqual(["hooks"]);
  });

  test("still registers the SessionStart health check", () => {
    const hooks = parsed.hooks as Record<string, unknown>;
    expect(Object.keys(hooks)).toContain("SessionStart");
    expect(raw).toContain("health-check.sh");
  });

  test("the intent that lived in `description` is preserved in the script", () => {
    const script = readFileSync(
      join(import.meta.dir, "..", "..", "plugins", "agentbridge", "scripts", "health-check.sh"),
      "utf-8",
    );
    expect(script).toContain("Hint-only");
    expect(script).toContain("NEVER orchestrate");
  });
});
