import { describe, expect, test } from "bun:test";
import {
  getEnvVar,
  normalizeSpawnEnv,
  resolveWindowsCommand,
  spawnCommand,
} from "../win32-spawn";

describe("getEnvVar", () => {
  test("prefers an exact-case match", () => {
    expect(getEnvVar({ PATH: "a", Path: "b" }, "PATH")).toBe("a");
  });

  test("falls back to a differently-cased key", () => {
    expect(getEnvVar({ Path: "b" }, "PATH")).toBe("b");
    expect(getEnvVar({ path: "c" }, "PATH")).toBe("c");
  });

  test("returns undefined when absent", () => {
    expect(getEnvVar({ HOME: "/x" }, "PATH")).toBeUndefined();
  });

  test("preserves an empty-string value instead of skipping it", () => {
    expect(getEnvVar({ Path: "" }, "PATH")).toBe("");
  });
});

describe("normalizeSpawnEnv", () => {
  test("win32: copies `Path` into `PATH` so libuv exe lookup works", () => {
    // The real-world bug: Bun on Windows exposes the OS casing (`Path`), and
    // libuv reads only the exact `PATH` key from an explicit env object.
    const env = { Path: "C:\\Users\\me\\AppData\\Roaming\\npm" };
    const out = normalizeSpawnEnv(env, "win32");
    expect(out.PATH).toBe("C:\\Users\\me\\AppData\\Roaming\\npm");
    expect(out.Path).toBe("C:\\Users\\me\\AppData\\Roaming\\npm");
  });

  test("win32: does not mutate the input env", () => {
    const env: NodeJS.ProcessEnv = { Path: "C:\\npm" };
    normalizeSpawnEnv(env, "win32");
    expect(env.PATH).toBeUndefined();
  });

  test("win32: leaves an already-correct PATH untouched (same object)", () => {
    const env = { PATH: "C:\\npm" };
    expect(normalizeSpawnEnv(env, "win32")).toBe(env);
  });

  test("win32: no PATH at all is passed through for the caller to report", () => {
    const env = { HOME: "C:\\Users\\me" };
    expect(normalizeSpawnEnv(env, "win32")).toBe(env);
  });

  test("posix: returns the env unchanged (case-sensitive by design)", () => {
    const env = { Path: "/weird" };
    expect(normalizeSpawnEnv(env, "linux")).toBe(env);
    expect(normalizeSpawnEnv(env, "darwin").PATH).toBeUndefined();
  });
});

describe("resolveWindowsCommand", () => {
  // Lowercase PATHEXT keeps the expected paths readable; a dedicated test below
  // covers the real-world uppercase PATHEXT against a case-insensitive NTFS.
  const env = {
    PATH: "C:\\Windows\\system32;C:\\Users\\me\\AppData\\Roaming\\npm",
    PATHEXT: ".com;.exe;.bat;.cmd",
  };

  /** Models NTFS: filename lookups ignore case. */
  const ntfs = (paths: string[]) => {
    const lower = new Set(paths.map((p) => p.toLowerCase()));
    return (p: string) => lower.has(p.toLowerCase());
  };

  test("resolves an npm .cmd shim that libuv would miss", () => {
    const has = ntfs(["C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd"]);
    expect(resolveWindowsCommand("claude", env, "win32", has)).toBe(
      "C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd",
    );
  });

  test("honours PATHEXT order (.EXE beats .CMD in the same dir)", () => {
    const dir = "C:\\Users\\me\\AppData\\Roaming\\npm\\";
    const has = ntfs([`${dir}claude.cmd`, `${dir}claude.exe`]);
    expect(resolveWindowsCommand("claude", env, "win32", has)).toBe(
      `${dir}claude.exe`,
    );
  });

  test("honours PATH order (earlier dir wins)", () => {
    const has = ntfs([
      "C:\\Windows\\system32\\claude.cmd",
      "C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd",
    ]);
    expect(resolveWindowsCommand("claude", env, "win32", has)).toBe(
      "C:\\Windows\\system32\\claude.cmd",
    );
  });

  test("ignores the extension-less sh shim npm installs next to the .cmd", () => {
    // npm writes BOTH `claude` (POSIX sh, for Git Bash) and `claude.cmd` into
    // the same dir. Windows can only exec the latter, so the bare file must
    // never win — this is the exact pair that exists in a real npm prefix.
    const dir = "C:\\Users\\me\\AppData\\Roaming\\npm\\";
    const has = ntfs([`${dir}claude`, `${dir}claude.cmd`]);
    expect(resolveWindowsCommand("claude", env, "win32", has)).toBe(
      `${dir}claude.cmd`,
    );
  });

  test("returns null when only the non-executable sh shim exists", () => {
    const has = ntfs(["C:\\Users\\me\\AppData\\Roaming\\npm\\claude"]);
    expect(resolveWindowsCommand("claude", env, "win32", has)).toBeNull();
  });

  test("reads a lowercase `Path` / `Pathext` too", () => {
    const has = ntfs(["C:\\npm\\codex.cmd"]);
    const odd = { Path: "C:\\npm", Pathext: ".EXE;.CMD" };
    // Casing of the returned path follows PATHEXT, matching cmd.exe; NTFS opens
    // it regardless, so `.CMD` here is correct rather than a normalization bug.
    expect(resolveWindowsCommand("codex", odd, "win32", has)).toBe(
      "C:\\npm\\codex.CMD",
    );
  });

  test("falls back to a default PATHEXT when the var is missing", () => {
    const has = ntfs(["C:\\npm\\claude.cmd"]);
    expect(
      resolveWindowsCommand("claude", { PATH: "C:\\npm" }, "win32", has),
    ).toBe("C:\\npm\\claude.CMD");
  });

  test("strips quotes and skips empty PATH entries (no cwd hijack)", () => {
    const has = ntfs(["C:\\npm\\claude.cmd", "claude.cmd"]);
    const quoted = { PATH: ';"C:\\npm";', PATHEXT: ".CMD" };
    expect(resolveWindowsCommand("claude", quoted, "win32", has)).toBe(
      "C:\\npm\\claude.CMD",
    );
  });

  test("probes PATHEXT for an explicit path without an extension", () => {
    const has = ntfs(["C:\\tools\\claude.cmd"]);
    expect(
      resolveWindowsCommand("C:\\tools\\claude", env, "win32", has),
    ).toBe("C:\\tools\\claude.cmd");
  });

  test("returns an explicit path that already exists as-is", () => {
    const has = ntfs(["C:\\tools\\claude.exe"]);
    expect(
      resolveWindowsCommand("C:\\tools\\claude.exe", env, "win32", has),
    ).toBe("C:\\tools\\claude.exe");
  });

  test("returns null when nothing matches", () => {
    expect(resolveWindowsCommand("claude", env, "win32", () => false)).toBeNull();
  });

  test("returns null on posix so libuv does its own lookup", () => {
    expect(resolveWindowsCommand("claude", env, "linux", () => true)).toBeNull();
  });
});

describe("spawnCommand", () => {
  test("falls back to the bare name so the caller's ENOENT hint still fires", () => {
    expect(spawnCommand("claude", { PATH: "C:\\nope" }, "win32")).toBe("claude");
  });

  test("passes the name through unchanged on posix", () => {
    expect(spawnCommand("codex", { PATH: "/usr/bin" }, "darwin")).toBe("codex");
  });
});
