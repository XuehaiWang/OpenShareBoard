// @ts-check
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../bin/osb.js", import.meta.url));
const root = fileURLToPath(new URL("..", import.meta.url));
/** @type {string} */
let cwd;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "osb test "));
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

/** @param {{ input?: string, complete?: boolean, dir?: string, env?: NodeJS.ProcessEnv }} [options] */
function run(command, { input = "", complete = true, dir = cwd, env = process.env } = {}) {
  const result = spawnSync(process.execPath, [script, ...command.split(" ")], {
    cwd: dir,
    env,
    input: complete && command.startsWith("post ") ? `${input}\nEND_POST\n` : input,
    encoding: "utf8",
    timeout: 5000,
  });
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  return result;
}

function ok(command, input = "", options = {}) {
  const result = run(command, { input, ...options });
  assert.equal(result.status, 0, `${command}: ${result.stderr}`);
  return result.stdout;
}

function reject(command, input = "invalid post", options = {}) {
  assert.notEqual(run(command, { input, ...options }).status, 0, command);
}

function proposal(text, evidence = "bin/osb.js", unchecked = "none") {
  return `${text}\n\nDecision: ${text}\nAssumption: inputs are honest\nEvidence: ${evidence}\nUnchecked: ${unchecked}`;
}

function gitInit(dir) {
  execFileSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(join(dir, "tracked.txt"), "x\n");
  commit(dir, "-a");
}

function commit(dir, mode = "--allow-empty") {
  if (mode === "-a") execFileSync("git", ["add", "."], { cwd: dir });
  const args = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgSign=false"];
  execFileSync("git", [...args, "commit", "--allow-empty", "-qm", "commit"], { cwd: dir });
}

test("reveals each pair together and preserves a dissenting final check", () => {
  ok("init pilot claude codex", "How to bound startup latency?");
  assert.match(ok("next pilot codex"), /startup latency/);
  const drafts = {
    propose: ["codex-private-propose", "claude-private-propose"].map((text) => proposal(text)),
    review: ["DIFF\ncodex-private-review", "SAME NONE\nclaude-private-review"],
  };
  for (const [stage, [first, second]] of Object.entries(drafts)) {
    assert.match(ok("next pilot codex"), new RegExp(`NEXT ${stage}`));
    ok(`post pilot codex ${stage}`, first);
    const waiting = ok("next pilot codex");
    assert.match(waiting, /WAIT/);
    assert.ok(!waiting.includes(first));
    assert.ok(!ok("next pilot claude").includes(first));
    assert.ok(!ok("show pilot").includes(first));
    ok(`post pilot claude ${stage}`, second);
    const visible = ok("show pilot");
    assert.ok(visible.includes(first) && visible.includes(second));
    const next = ok("next pilot claude");
    assert.ok(next.includes(first));
    assert.ok(!next.includes(second));
    assert.ok(!next.includes("startup latency"));
  }
  reject("post pilot codex synthesize");
  assert.match(ok("next pilot claude"), /NEXT synthesize/);
  ok("post pilot claude synthesize", "Measure tail latency first");
  const check = ok("next pilot codex");
  assert.match(check, /Measure tail latency first/);
  assert.ok(!check.includes("codex-private-propose"));
  reject("post pilot claude check", "SUPPORT\nLooks good");
  reject("post pilot codex check", "SUPPORT maybe\nUnclear");
  reject("post pilot codex check", "SUPPORT\n  ");
  ok("post pilot codex check", "OBJECT\nMissing cold starts");
  assert.match(ok("next pilot claude"), /DONE · OBJECT/);
  assert.match(ok("show pilot"), /Missing cold starts/);
  reject("post pilot codex check", "SUPPORT\nReplacement");
});

test("stops after four posts only when both agree and cite evidence", () => {
  ok("init agreed codex claude", "Retry on timeout?");
  ok("post agreed codex propose", proposal("retry", "src/retry.ts:12", "ordering; metrics"));
  ok("post agreed claude propose", proposal("retry", "test retry.test.ts", "cleanup；metrics"));
  assert.match(ok("next agreed codex"), /Your angle if SAME: cleanup/);
  assert.match(ok("next agreed claude"), /Your angle if SAME: ordering/);
  reject("post agreed codex review", "SAME\nNo label");
  reject("post agreed codex review", "SAME NONE");
  ok("post agreed codex review", "SAME NONE\nCleanup already covered");
  ok("post agreed claude review", "SAME NONE\nOrdering already covered");
  assert.match(ok("next agreed claude"), /DONE · CONVERGED/);
  assert.match(ok("next agreed codex"), /Report the decision/);
  reject("post agreed codex synthesize", "Too late");

  ok("init gap codex claude", "Retry on timeout?");
  ok("post gap codex propose", proposal("retry"));
  ok("post gap claude propose", proposal("retry", "none"));
  assert.match(ok("next gap claude"), /Your angle if SAME: distorted metrics/);
  ok("post gap codex review", "SAME NONE\nNothing to add");
  ok("post gap claude review", "SAME NONE\nNothing to add");
  assert.match(ok("next gap codex"), /NEXT synthesize/);
});

test("rejects invalid input, skipped stages and overwrites", () => {
  reject("init ../escape codex claude");
  reject("init pilot Codex claude");
  reject("init pilot codex codex", "Same names");
  reject("init pilot codex claude", "  \n");
  ok("init pilot codex claude", "Original brief");
  reject("init pilot claude codex", "Replacement");
  reject("next pilot guest");
  reject("next pilot codex --wait extra");
  reject("post pilot guest propose");
  reject("post pilot codex propose", "\n ");
  reject("post pilot codex propose", "Design without labelled lines");
  reject("post pilot codex review");
  ok("post pilot claude propose", proposal("Original proposal"));
  reject("post pilot claude propose", proposal("Replacement"));
  reject("post pilot claude review");
  assert.match(ok("post pilot codex propose", proposal("x".repeat(900))), /exceeds budget 800/);
  reject("post pilot codex synthesize");
  const visible = ok("show pilot");
  assert.match(visible, /Original brief/);
  assert.match(visible, /Original proposal/);
  assert.ok(!visible.includes("Replacement"));
});

test("publishes exactly one complete post when two processes claim the same slot", async () => {
  ok("init pilot codex claude", "Can we reproduce a race?");
  const drafts = ["red-draft", "blue-draft"];
  const codes = await Promise.all(
    drafts.map(async (draft) => {
      const child = spawn(process.execPath, [script, "post", "pilot", "codex", "propose"], {
        cwd,
        stdio: ["pipe", "ignore", "ignore"],
        timeout: 5000,
      });
      child.stdin.end(`${proposal(draft)}\nEND_POST\n`);
      const [code, signal] = await once(child, "close");
      assert.equal(signal, null);
      return code;
    }),
  );
  assert.equal(codes.filter((code) => code === 0).length, 1);
  ok("post pilot claude propose", proposal("Peer proposal"));
  const visible = ok("show pilot");
  assert.deepEqual(
    drafts.filter((draft) => visible.includes(draft)),
    [drafts[codes.indexOf(0)]],
  );
});

test("resumes after a lost acknowledgement and wakes on the peer's submission", async () => {
  ok("init pilot codex claude", "Test recovery");
  assert.notEqual(run("post pilot codex propose", { input: proposal("Truncated"), complete: false }).status, 0);
  ok("post pilot codex propose", proposal("Local"));
  assert.match(ok("next pilot codex"), /missing claude/);
  const child = spawn(process.execPath, [script, "next", "pilot", "codex", "--wait"], { cwd, timeout: 8000 });
  const closed = once(child, "close");
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  ok("post pilot claude propose", proposal("Remote"));
  assert.equal((await closed)[0], 0);
  assert.match(output, /NEXT review/);
  assert.match(output, /Remote/);
  assert.ok(!output.includes("Truncated"));
});

test("printed commands pin the board and run without PATH, cwd or OSB_DIR", () => {
  const other = join(cwd, "other project");
  mkdirSync(other);
  const invite = ok("init pilot codex claude", "Which board?");
  ok("init pilot codex claude", "Decoy board", { dir: other });
  const command = invite.split("\n").find((line) => line.startsWith("  "))?.trim();
  assert.ok(command?.includes(`--dir '${join(cwd, "openshareboard")}'`));
  const env = { PATH: "/usr/bin:/bin", OSB_DIR: join(other, "openshareboard") };
  const next = execFileSync("sh", ["-c", command], { cwd: other, env, encoding: "utf8" });
  assert.match(next, /Which board\?/);
  const submit = next.slice(next.indexOf("Submit:\n") + 8, next.indexOf("\n\n## Brief"));
  const filled = submit.replace(stages(), proposal("Pinned"));
  execFileSync("sh", ["-c", filled], { cwd: other, env, encoding: "utf8" });
  ok("post pilot codex propose", proposal("Host draft"));
  assert.match(ok("show pilot", "", {}), /Pinned/);
  assert.ok(!ok("show pilot", "", { dir: other }).includes("Pinned"));
  assert.match(ok("show pilot", "", { dir: join(cwd, "openshareboard", "pilot") }), /Pinned/);
});

function stages() {
  return /<design, main cost, refuting test>[\s\S]*separated by ;>/;
}

test("works without Git and leaves a host repository untouched", () => {
  ok("init plain codex claude", "No Git here");
  assert.match(ok("next plain codex"), /base none/);

  const repo = join(cwd, "repo");
  mkdirSync(repo);
  gitInit(repo);
  const before = execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" });
  ok("init pilot codex claude", "Repo topic", { dir: repo });
  ok("post pilot codex propose", proposal("Local"), { dir: repo });
  const after = execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" });
  assert.equal(after, before);
  commit(repo);
  assert.match(ok("next pilot codex", "", { dir: repo }), /HEAD moved/);
  ok("post pilot claude propose", proposal("Still allowed"), { dir: repo });

  execFileSync("git", ["add", "-f", "openshareboard/pilot/brief.json"], { cwd: repo });
  reject("next pilot codex", "", { dir: repo });
});

test("refuses unsafe board directories and warns about Docker contexts", () => {
  writeFileSync(join(cwd, ".dockerignore"), "node_modules\n");
  assert.match(ok("init pilot codex claude", "Docker?"), /does not exclude openshareboard/);
  const fixed = join(cwd, "fixed");
  mkdirSync(join(fixed, "openshareboard"), { recursive: true });
  writeFileSync(join(fixed, ".dockerignore"), "/openshareboard/\n");
  assert.ok(!ok("init pilot codex claude", "Docker?", { dir: fixed }).includes("Warning"));
  assert.deepEqual(readdirSync(join(fixed, "openshareboard")).sort(), [".gitignore", ".openshareboard", "pilot"]);

  const busy = join(cwd, "busy");
  mkdirSync(join(busy, "openshareboard"), { recursive: true });
  writeFileSync(join(busy, "openshareboard", "notes.md"), "mine\n");
  reject("init pilot codex claude", "Busy", { dir: busy });

  const linked = join(cwd, "linked");
  mkdirSync(linked);
  symlinkSync(join(cwd, "openshareboard"), join(linked, "openshareboard"));
  reject("init other codex claude", "Linked", { dir: linked });
  reject("list", "", { dir: linked });
});

test("lists open topics and points a host to them before opening another", () => {
  ok("init first codex claude", "First");
  ok("post first codex propose", proposal("Draft"));
  assert.match(ok("list"), /first · codex hosts claude · propose · missing claude/);
  assert.match(ok("init second claude codex", "Second"), /Open topics for claude and codex[\s\S]*first/);
  assert.ok(!ok("init third codex gemini", "Third").includes("Open topics"));
});

test("installs from a packed tarball and runs as osb", () => {
  const pack = join(cwd, "pack");
  const prefix = join(cwd, "prefix");
  mkdirSync(pack);
  const tarball = execFileSync("npm", ["pack", "--silent", "--pack-destination", pack], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  execFileSync("npm", ["install", "-g", "--silent", "--offline", "--no-audit", "--no-fund", "--prefix", prefix, join(pack, tarball)], { encoding: "utf8" });
  const version = execFileSync(join(prefix, "bin", "osb"), ["--version"], { encoding: "utf8" }).trim();
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const invite = execFileSync(join(prefix, "bin", "osb"), ["init", "pilot", "codex", "claude"], {
    cwd,
    input: "Installed?",
    encoding: "utf8",
  });
  assert.ok(invite.includes(join(prefix, "lib", "node_modules", "openshareboard", "bin", "osb.js")));
});
