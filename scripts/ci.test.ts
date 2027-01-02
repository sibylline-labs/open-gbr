import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { remoteDelegation } from "./ci.ts";

const REPO = join(import.meta.dir, "..");

function runCi(argv: readonly string[], extraEnv: Record<string, string | undefined>) {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.ERIS_CI_REMOTE;
  delete env.ERIS_CI_REMOTE_CMD;
  delete env.ERIS_CI_REMOTE_REPO_ARG;
  delete env.ERIS_IN_REMOTE_POD;
  delete env.GITHUB_ACTIONS;
  return spawnSync(process.execPath, [join(REPO, "scripts/ci.ts"), ...argv], {
    cwd: REPO,
    env: { ...env, ...extraEnv },
    encoding: "utf8",
  });
}

describe("CI remote offload hook", () => {
  // admits: algorithmic: remoteDelegation splits ERIS_CI_REMOTE_CMD on whitespace without a shell, prepends --repo only when ERIS_CI_REMOTE_REPO_ARG=1, and returns null when unset, opted out, inside a remote pod, or in GitHub Actions.
  test("builds delegation argv and respects pod, CI, and opt-out guards", () => {
    expect(remoteDelegation({ ERIS_CI_REMOTE_CMD: "runner exec" }, ["--only", "typecheck"], REPO)).toEqual({
      cmd: "runner",
      args: ["exec", "--only", "typecheck"],
      cwd: REPO,
    });
    expect(
      remoteDelegation(
        { ERIS_CI_REMOTE_CMD: "bun /opt/runner.ts", ERIS_CI_REMOTE_REPO_ARG: "1" },
        ["--skip", "live-container"],
        REPO,
      ),
    ).toEqual({
      cmd: "bun",
      args: ["/opt/runner.ts", "--repo", REPO, "--skip", "live-container"],
      cwd: REPO,
    });
    expect(remoteDelegation({}, [], REPO)).toBeNull();
    expect(remoteDelegation({ ERIS_CI_REMOTE_CMD: "   " }, [], REPO)).toBeNull();
    expect(remoteDelegation({ ERIS_CI_REMOTE_CMD: "runner", ERIS_IN_REMOTE_POD: "1" }, [], REPO)).toBeNull();
    expect(remoteDelegation({ ERIS_CI_REMOTE_CMD: "runner", GITHUB_ACTIONS: "true" }, [], REPO)).toBeNull();
    expect(remoteDelegation({ ERIS_CI_REMOTE_CMD: "runner", ERIS_CI_REMOTE: "0" }, [], REPO)).toBeNull();
    expect(remoteDelegation({ ERIS_CI_REMOTE_CMD: "runner", ERIS_CI_REMOTE: "false" }, [], REPO)).toBeNull();
  });

  // admits: boundary-io: main runs ERIS_CI_REMOTE_CMD and forwards its exit code (including infra exit 75) while staying local under ERIS_IN_REMOTE_POD=1 or GITHUB_ACTIONS=true.
  test("delegates execution and forwards exit status, staying local inside pod or CI", () => {
    const delegated = runCi(["--only", "public-scrub"], {
      ERIS_CI_REMOTE_CMD: `${process.execPath} -e process.exit(75)`,
    });
    expect(delegated.status).toBe(75);

    const inPod = runCi(["--only", "public-scrub"], {
      ERIS_CI_REMOTE_CMD: `${process.execPath} -e process.exit(75)`,
      ERIS_IN_REMOTE_POD: "1",
    });
    expect(inPod.status).toBe(0);
    expect(inPod.stdout).toContain("public-scrub (pass");

    const inGha = runCi(["--only", "public-scrub"], {
      ERIS_CI_REMOTE_CMD: `${process.execPath} -e process.exit(75)`,
      GITHUB_ACTIONS: "true",
    });
    expect(inGha.status).toBe(0);
    expect(inGha.stdout).toContain("public-scrub (pass");
  });

  // admits: boundary-io: main keeps --help, --list, and unknown flags local even when ERIS_CI_REMOTE_CMD is set, and exits 1 when ERIS_CI_REMOTE_CMD cannot be spawned.
  test("keeps --help, --list, and bad flags local and fails closed on missing runner binary", () => {
    const list = runCi(["--list"], { ERIS_CI_REMOTE_CMD: `${process.execPath} -e process.exit(75)` });
    expect(list.status).toBe(0);
    expect(list.stdout).toContain("public-scrub");

    const help = runCi(["--help"], { ERIS_CI_REMOTE_CMD: `${process.execPath} -e process.exit(75)` });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("usage: bun scripts/ci.ts");

    const bad = runCi(["--only", "not-a-gate"], { ERIS_CI_REMOTE_CMD: `${process.execPath} -e process.exit(75)` });
    expect(bad.status).toBe(2);

    const missing = runCi(["--only", "public-scrub"], {
      ERIS_CI_REMOTE_CMD: "/nonexistent-ci-remote-runner-binary",
    });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("ci: ERIS_CI_REMOTE_CMD:");
  });
});
