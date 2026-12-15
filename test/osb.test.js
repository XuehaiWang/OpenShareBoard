// @ts-check
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
  ok("post pilot codex propose", proposal("Other proposal"));
  reject("post pilot codex synthesize");
  const visible = ok("show pilot");
  assert.match(visible, /Original brief/);
  assert.match(visible, /Original proposal/);
  assert.ok(!visible.includes("Replacement"));
});

test("allows 1500 characters for proposals and synthesis and warns without blocking longer posts", () => {
  ok("init pilot codex claude", "Design review");
  assert.match(ok("next pilot codex"), /NEXT propose as codex · budget 1500 chars/);
  const draft = proposal("Draft").padStart(1500, "文");
  assert.doesNotMatch(ok("post pilot codex propose", draft), /exceeds budget/);
  assert.match(ok("post pilot claude propose", draft + "字"), /1501 chars exceeds budget 1500/);
  assert.match(ok("next pilot codex"), /NEXT review as codex · budget 400 chars/);
  ok("post pilot codex review", "DIFF\nCheck the assumptions");
  ok("post pilot claude review", "SAME NONE\nNo further findings");
  assert.match(ok("next pilot codex"), /NEXT synthesize as codex · budget 1500 chars/);
  assert.doesNotMatch(ok("post pilot codex synthesize", "案".repeat(1500)), /exceeds budget/);
  assert.match(ok("next pilot claude"), /NEXT check as claude · budget 400 chars/);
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

  execFileSync("git", ["add", "-f", "openshareboard/pilot/brief.v2.json"], { cwd: repo });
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
  assert.match(ok("list"), /first · codex hosts claude · rounds 1 · 0 posts · 0 chars · propose · missing claude/);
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

/** Opens a topic and publishes both proposals and the given reviews. */
function reviewed(id, codexReview, claudeReview, rounds = 1) {
  ok(`init ${id} codex claude --rounds ${rounds}`, "Lease release?");
  ok(`post ${id} codex propose`, proposal("hold until cleanup"));
  ok(`post ${id} claude propose`, proposal("hold until cleanup"));
  ok(`post ${id} codex review`, codexReview);
  ok(`post ${id} claude review`, claudeReview);
}

function finish(id) {
  ok(`post ${id} codex synthesize`, "Decision with open items");
  ok(`post ${id} claude check`, "NEEDS_TEST\nRun the lease experiment");
  return ok("list");
}

test("ends after six posts when only experiments are missing", () => {
  reviewed("lab", "SAME NONE\nAgree\nTest: measure release delay", "SAME NONE\nAgree");
  const next = ok("next lab codex");
  assert.match(next, /NEXT synthesize/);
  assert.match(next, /Open items:\n- Test \(codex\): measure release delay/);
  assert.match(finish("lab"), /lab · .* 6 posts · .*DONE · NEEDS_TEST/);
});

test("asks one question, answers it once and returns to the synthesis", () => {
  reviewed("single", "DIFF\nRetry may duplicate\nAsk: idem where is the idempotency key created?", "SAME NONE\nAgree");
  assert.match(ok("next single codex"), /WAIT respond-1 · missing claude/);
  const turn = ok("next single claude");
  assert.match(turn, /NEXT respond-1 as claude · budget 300/);
  assert.match(turn, /Question codex\/idem: where is the idempotency key created\?/);
  assert.match(turn, /Last follow-up round: no new Ask/);
  assert.match(turn, /ANSWER idem <CHANGED \| UNCHANGED>/);
  reject("post single claude respond-1", "ANSWER other UNCHANGED\nWrong key");
  reject("post single claude respond-1", "ANSWER idem MAYBE\nNo verdict");
  reject("post single claude respond-1", "ANSWER idem CHANGED\nFound it\nAsk: more one more question");
  ok("post single claude respond-1", "ANSWER idem UNCHANGED\nThe client creates it");
  const synthesis = ok("next single codex");
  assert.match(synthesis, /NEXT synthesize/);
  assert.match(synthesis, /Unchanged codex\/idem: where is the idempotency key created\?/);
  assert.match(synthesis, /The client creates it/);
  assert.match(finish("single"), /single · .* 7 posts · /);
});

test("stops a two-way stalemate after one paired answer round", () => {
  const ask = "DIFF\nRelease timing\nAsk: lease when may the lease be released?";
  reviewed("stall", ask, ask, 3);
  ok("post stall codex respond-1", "ANSWER lease UNCHANGED\nAfter cleanup");
  assert.ok(!ok("next stall claude").includes("After cleanup"));
  ok("post stall claude respond-1", "ANSWER lease UNCHANGED\nAfter cleanup too");
  assert.match(ok("next stall codex"), /NEXT synthesize/);
  assert.match(finish("stall"), /stall · .* 8 posts · /);
});

test("lets a changed answer ask back until the round limit", () => {
  reviewed("chain", "DIFF\nIds\nAsk: ids who creates request ids?", "SAME RISK\nClock skew\nTest: skew drill", 3);
  reject("post chain claude respond-1", "ANSWER ids UNCHANGED\nServer\nAsk: back why?");
  reject("post chain claude respond-1", "ANSWER ids CHANGED\nServer\nAsk: a first?\nAsk: b second?");
  reject("post chain claude respond-1", "ANSWER ids CHANGED\nServer\nAsk: Bad_Key why?");
  ok("post chain claude respond-1", "ANSWER ids CHANGED\nThe server assigns them\nAsk: ids does the client retry with the same id?");
  reject("post chain claude respond-1", "ANSWER ids CHANGED\nReplacement");
  assert.match(ok("next chain codex"), /Question claude\/ids: does the client retry/);
  reject("post chain codex respond-1", "ANSWER ids CHANGED\nStale stage");
  reject("post chain codex respond-2", "ANSWER ids CHANGED\nYes\nAsk: ids repeated key?");
  ok("post chain codex respond-2", "ANSWER ids CHANGED\nYes, it reuses it\nAsk: ttl how long are ids kept?");
  const last = ok("next chain claude");
  assert.match(last, /NEXT respond-3/);
  assert.match(last, /Last follow-up round/);
  reject("post chain claude respond-3", "ANSWER ttl CHANGED\nA day\nAsk: more anything else?");
  ok("post chain claude respond-3", "ANSWER ttl CHANGED\nOne day");
  const synthesis = ok("next chain codex");
  assert.match(synthesis, /NEXT synthesize/);
  assert.match(synthesis, /Test \(claude\): skew drill/);
});

test("rejects questions when a topic has no follow-up rounds", () => {
  reject("init zero codex claude --rounds 4", "Too many");
  ok("init zero codex claude --rounds 0", "No follow-ups");
  ok("post zero codex propose", proposal("a"));
  ok("post zero claude propose", proposal("b"));
  assert.match(ok("next zero codex"), /No follow-up rounds in this topic/);
  reject("post zero codex review", "DIFF\nQuestion\nAsk: why why not?");
  ok("post zero codex review", "DIFF\nQuestion\nTest: run it");
  ok("post zero claude review", "SAME NONE\nAgree");
  assert.match(ok("next zero codex"), /NEXT synthesize/);
});

test("keeps legacy topics readable and isolates new ones from older clients", () => {
  ok("init fresh codex claude", "New topic");
  const fresh = join(cwd, "openshareboard", "fresh");
  assert.ok(existsSync(join(fresh, "brief.v2.json")));
  assert.ok(!existsSync(join(fresh, "brief.json")));

  const legacy = join(cwd, "openshareboard", "legacy");
  mkdirSync(legacy);
  const brief = { version: 1, host: "codex", peer: "claude", base: null, question: "Old topic" };
  writeFileSync(join(legacy, "brief.json"), JSON.stringify(brief));
  writeFileSync(join(legacy, "propose.codex.md"), proposal("old a"));
  writeFileSync(join(legacy, "propose.claude.md"), proposal("old b"));
  assert.match(ok("next legacy codex"), /rounds 0[\s\S]*NEXT review/);
  reject("post legacy codex review", "DIFF\nOld\nAsk: q why?");
  ok("post legacy codex review", "DIFF\nOld");
  ok("post legacy claude review", "DIFF\nOld too");
  assert.match(ok("next legacy codex"), /NEXT synthesize/);
  assert.match(ok("list"), /legacy · codex hosts claude · rounds 0 · 4 posts/);

  const future = join(cwd, "openshareboard", "future");
  mkdirSync(future);
  writeFileSync(join(future, "brief.v3.json"), "{}");
  const result = run("next future codex");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /needs a newer osb/);
});
