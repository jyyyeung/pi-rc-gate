import assert from "node:assert/strict";
import { test } from "node:test";
import rcGate from "../extensions/rc-gate.ts";

/**
 * ADOPT-2 (weekly review 2026-11-16): the extension layer must HARD BLOCK the
 * shapes where a state-changing git verb's exit code is destroyed — the
 * tool_call handler returns { block: true } so the call fails instead of
 * running. Everything else (read-only pipes, non-git, non-piped) passes
 * through; the `|| true` swallow stays a non-blocking steer.
 *
 * Loads the real extension (its only pi dependency is a type-only import) and
 * drives the registered tool_call handler directly.
 */

interface Harness {
  run: (command: string) => Promise<{ block?: boolean; reason?: string } | undefined> | undefined;
  sent: unknown[];
}

function harness(): Harness {
  const handlers = new Map<string, (event: unknown) => unknown>();
  const sent: unknown[] = [];
  const api = {
    on: (event: string, handler: (event: unknown) => unknown) => handlers.set(event, handler),
    sendMessage: async (message: unknown) => {
      sent.push(message);
    },
  };
  rcGate(api as never);
  return {
    sent,
    run: (command: string) =>
      handlers.get("tool_call")?.({ toolName: "bash", input: { command } }) as
        | Promise<{ block?: boolean; reason?: string } | undefined>
        | undefined,
  };
}

test("extension hard-blocks piped state-changing git verbs", async () => {
  for (const cmd of ["git commit | tail", "git push | head", "git push origin main 2>&1 | tail -5"]) {
    const res = await harness().run(cmd);
    assert.equal(res?.block, true, `${cmd} must be blocked`);
    assert.match(String(res?.reason), /pi-rc-gate BLOCK/, `${cmd} reason must carry the block header`);
    assert.match(String(res?.reason), /pipe-loss/, `${cmd} reason must name the issue`);
  }
});

test("extension hard-blocks `git commit; echo done` (rc clobbered by the echo)", async () => {
  const res = await harness().run("git commit; echo done");
  assert.equal(res?.block, true);
  assert.match(String(res?.reason), /rc-clobber/);
});

test("extension hard-blocks rc-read-after-consumer (late read)", async () => {
  const res = await harness().run('git push -q origin main; echo done; echo "rc=$?"');
  assert.equal(res?.block, true);
  assert.match(String(res?.reason), /late-read/);
});

test("extension passes plain and read-only commands through (no block, no steer)", async () => {
  for (const cmd of ["git commit -m x", "git status | tail", "git log --oneline | head -20", "ls -la | tail -3", "echo hello"]) {
    const h = harness();
    const res = await h.run(cmd);
    assert.notEqual(res?.block, true, `${cmd} must never block`);
    assert.equal(h.sent.length, 0, `${cmd} must not warn either`);
  }
});

test("extension passes a read-only git line with a verb word in a later token through (no block, no swallow steer)", async () => {
  for (const cmd of [
    'git commit -q -m x; rc=$?; echo "commit rc=$rc"; git log -1 --format=%H > commit-info.txt || true',
    "git push -q origin main; rc=$?; git rev-parse origin/team-stream-write 2>/dev/null || true",
  ]) {
    const h = harness();
    const res = await h.run(cmd);
    assert.notEqual(res?.block, true, `${cmd} must never block`);
    assert.equal(h.sent.length, 0, `${cmd} must not warn`);
  }
});

test("swallow warns as a steer but never blocks, and only once per session", async () => {
  const h = harness();
  const res = await h.run("git push -q origin main || true");
  assert.notEqual(res?.block, true, "swallow must stay non-blocking");
  assert.equal(h.sent.length, 1);
  assert.match(String((h.sent[0] as { content: string }).content), /WARN \(not blocked\)/);
  const again = await h.run("git push -q origin main || true");
  assert.notEqual(again?.block, true, "second swallow still must not block");
  assert.equal(h.sent.length, 1, "warn steer dedupes per issue kind per session");
});

test("blocks are not deduped: the same shape blocks every time", async () => {
  const h = harness();
  assert.equal((await h.run("git push | head"))?.block, true);
  assert.equal((await h.run("git push | head"))?.block, true);
  assert.equal(h.sent.length, 0, "blocked calls send no steer — the block reason is the channel");
});

test("escape marker keeps the gate silent (no block, no steer)", async () => {
  const h = harness();
  const res = await h.run("git push origin main 2>&1 | tail -5 # ok-piped-git");
  assert.notEqual(res?.block, true);
  assert.equal(h.sent.length, 0);
});
