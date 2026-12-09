import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyShell } from "../src/patterns.ts";

const kinds = (cmd: string) => classifyShell(cmd).map((i) => i.kind);

test("pipe-loss: state-changing git verb piped into tail/head/grep flagged", () => {
  assert.ok(kinds("git push origin main 2>&1 | tail -5").includes("pipe-loss"));
  assert.ok(kinds("git commit -m x | grep -c insertion").includes("pipe-loss"));
  assert.ok(kinds("git merge feature | head").includes("pipe-loss"));
});

test("pipe-loss: read-only git verbs and non-git pipes pass", () => {
  assert.deepEqual(kinds("git log --oneline | head -20"), []);
  assert.deepEqual(kinds("git diff | grep TODO"), []);
  assert.deepEqual(kinds("ls -la | tail -3"), []);
  assert.deepEqual(kinds("cat build.log | grep -c ERROR"), []);
});

test("pipe-loss: redirect to file is fine", () => {
  assert.deepEqual(kinds("git push origin main >push.log 2>&1"), []);
});

test("swallow: || true after state-changing git verb flagged", () => {
  assert.ok(kinds("git push -q origin main || true").includes("swallow"));
  assert.ok(kinds("git commit -m x || :").includes("swallow"));
  assert.deepEqual(kinds("mkdir -p out || true"), []); // non-git OK to best-effort
});

test("late-read: $? after intervening echo flagged", () => {
  assert.ok(kinds('git push -q origin main; echo done; echo "rc=$?"').includes("late-read"));
});

test("pipe-loss: read-only git tag listing forms are exempt (FR-6)", () => {
  assert.deepEqual(kinds("git tag | head -3"), []);
  assert.deepEqual(kinds('git tag -l "v*" | head'), []);
  assert.deepEqual(kinds("git tag --format='%(refname)' | cat"), []);
  assert.deepEqual(kinds("git tag -n | head"), []);
  assert.deepEqual(kinds("git tag --contains v1.0 | head"), []);
  assert.deepEqual(kinds("git tag --points-at v1.0"), []);
  assert.deepEqual(kinds("git tag --merged main | sort"), []);
  assert.deepEqual(kinds("git tag --no-merged main | wc -l"), []);
  assert.deepEqual(kinds("git tag --sort=-creatordate | head"), []);
  assert.deepEqual(kinds("git tag --column | cat"), []);
  assert.deepEqual(kinds("git tag --color | cat"), []);
});

test("pipe-loss: git tag write forms still flagged", () => {
  assert.ok(kinds("git tag v1.2.3 | head").includes("pipe-loss"));
  assert.ok(kinds("git tag -d v1 | head").includes("pipe-loss"));
  assert.ok(kinds("git tag -a v1 -m msg | head").includes("pipe-loss"));
});

test("swallow: read-only git tag exempt, write forms flagged", () => {
  assert.deepEqual(kinds("git tag || true"), []);
  assert.ok(kinds("git tag v1 || true").includes("swallow"));
  assert.ok(kinds("git tag -d v1 || true").includes("swallow"));
});

test("late-read: git tag write form still flagged", () => {
  assert.ok(kinds("git tag v1.2.3; echo done; echo $?").includes("late-read"));
});

test("canonical immediate capture passes", () => {
  assert.deepEqual(kinds('git push -q origin main; rc=$?; echo "push rc=$rc"; [ "$rc" -eq 0 ] || exit 1'), []);
  assert.deepEqual(kinds('git commit -q -m x && echo committed'), []);
});

// FR-9: P1 pipe-loss must not conflate verbs across segments.
test("pipe-loss: state-changing verb in one segment, read-only pipe in a later segment passes (FR-9)", () => {
  assert.deepEqual(
    kinds("git push origin main; rc=$?; remote=$(git ls-remote origin refs/heads/main | cut -f1)"),
    [],
  );
  assert.deepEqual(kinds("git commit -m x; git log --oneline | head -20"), []);
});

test("pipe-loss: verb and consumer pipe in the SAME segment still flagged (FR-9)", () => {
  assert.ok(kinds("git push origin main | tail -1").includes("pipe-loss"));
  assert.ok(kinds("rc=$?; git push origin main | tail -1").includes("pipe-loss"));
  assert.ok(kinds("git push origin main | tail -1; rc=$?").includes("pipe-loss"));
});

// FR-9 pin: SWALLOW_GIT's char class cannot cross ; && || so `|| true`
// after an unrelated later segment must not fire on an earlier git verb.
test("swallow: || true cannot bind across segment boundaries (FR-9 pin)", () => {
  assert.deepEqual(kinds("git push -q origin main; mkdir -p out || true"), []);
  assert.deepEqual(kinds("git push -q origin main && mkdir -p out || true"), []);
  assert.deepEqual(kinds("git push -q origin main\nmkdir -p out || true"), []);
  // same-segment swallow still flagged
  assert.ok(kinds("git push -q origin main || true").includes("swallow"));
});

test("escape marker suppresses", () => {
  assert.deepEqual(kinds("git push origin main 2>&1 | tail -5 # ok-piped-git"), []);
});

test("quoted strings never match (commit message mentioning pipe verbs)", () => {
  assert.deepEqual(kinds('git commit -m "never pipe git push into tail"'), []);
});

// A quoted separator must not misalign the raw view into a late-read FP:
// the `echo "rc=$?"` here is an immediate capture of the push's rc.
test("quoted separators do not create late-read FPs (segment alignment)", () => {
  assert.deepEqual(kinds('echo "a;b"; git push; echo "rc=$?"'), []);
  assert.deepEqual(kinds('echo "step 1/3; starting"; git push origin main; echo "rc=$?"'), []);
  assert.deepEqual(kinds("echo 'x; y'; git commit -m z; echo \"rc=\$?\""), []);
});

test("no issues on empty/plain commands", () => {
  assert.deepEqual(classifyShell(""), []);
  assert.deepEqual(kinds("echo hello"), []);
  assert.deepEqual(kinds("git status"), []);
});

test("read-only verb forms are exempt: stash list/show, apply --check, --dry-run, clean -n", () => {
  assert.deepEqual(kinds("git stash list | head"), []);
  assert.deepEqual(kinds("git stash show -p | cat"), []);
  assert.deepEqual(kinds("git apply --check patch.diff | cat"), []);
  assert.deepEqual(kinds("git apply -v --check p.diff | cat"), []);
  assert.deepEqual(kinds("git commit --dry-run | cat"), []);
  assert.deepEqual(kinds("git push --dry-run origin main | tail -3"), []);
  assert.deepEqual(kinds("git clean -nd | head"), []);
  assert.deepEqual(kinds("git clean -nfd | cat"), []);
  assert.deepEqual(kinds("git clean --dry-run | cat"), []);
});

test("state-changing forms of the same verbs still fire (no over-exemption)", () => {
  assert.ok(kinds("git stash | cat").includes("pipe-loss")); // bare stash = push
  assert.ok(kinds("git stash pop | cat").includes("pipe-loss"));
  assert.ok(kinds("git apply p.diff | cat").includes("pipe-loss"));
  assert.ok(kinds("git commit -m x | cat").includes("pipe-loss"));
  assert.ok(kinds("git push origin main | tail").includes("pipe-loss"));
  // clean has no --dry-run alias for -f: -f wins, so this destroys work
  assert.ok(kinds("git clean -fd | cat").includes("pipe-loss"));
  // `git checkout --dry-run` does not exist in git: the command fails, and the
  // lost rc is exactly the failure this gate exists to surface.
  assert.ok(kinds("git checkout --dry-run . | cat").includes("pipe-loss"));
});

test("swallow: read-only forms exempt there too", () => {
  assert.deepEqual(kinds("git stash list || true"), []);
  assert.deepEqual(kinds("git commit --dry-run || true"), []);
  assert.ok(kinds("git stash push || true").includes("swallow"));
});

test("powershell pipeline consumers are recognized (Windows)", () => {
  assert.ok(kinds("git push origin main | Select-Object -Last 5").includes("pipe-loss"));
  assert.ok(kinds("git push origin main | select -last 5").includes("pipe-loss"));
  assert.ok(kinds("git commit -m x | Out-String").includes("pipe-loss"));
});

// ADOPT-2 (weekly review 2026-11-16): piped state-changing git verbs are a
// HARD BLOCK, not a warn — the exit code is destroyed outright.
test("block severity: piped state-changing git verbs are severity block", () => {
  for (const cmd of [
    "git commit | tail",
    "git push | head",
    "git commit -m x | grep -c insertion",
    "git push origin main 2>&1 | tail -5",
    "git push origin main | echo pushed", // `| echo` chain
  ]) {
    const issues = classifyShell(cmd);
    const pipe = issues.find((i) => i.kind === "pipe-loss");
    assert.ok(pipe, `${cmd}: pipe-loss issue`);
    assert.equal(pipe!.severity, "block", `${cmd}: must be block`);
  }
});

test("block severity: late-read is a block (rc read after intervening commands)", () => {
  const issues = classifyShell('git push -q origin main; echo done; echo "rc=$?"');
  const late = issues.find((i) => i.kind === "late-read");
  assert.ok(late);
  assert.equal(late!.severity, "block");
});

// `git commit; echo done`: the echo's 0 replaces the verb's rc in the tool result.
test("rc-clobber: `; echo` right after a state-changing git verb blocks", () => {
  const issues = classifyShell("git commit; echo done");
  const clobber = issues.find((i) => i.kind === "rc-clobber");
  assert.ok(clobber, "git commit; echo done must be rc-clobber");
  assert.equal(clobber!.severity, "block");
  assert.ok(classifyShell("git push origin main\necho done").some((i) => i.kind === "rc-clobber" && i.severity === "block"));
});

test("rc-clobber exemptions: && echo, || echo, immediate $?-capturing echo, non-echo next segment", () => {
  assert.deepEqual(kinds("git commit -q -m x && echo committed"), []); // rc reachable on failure
  assert.deepEqual(kinds("git push -q origin main || echo failed"), []); // rc reachable on failure
  assert.deepEqual(kinds('git push -q origin main; echo "rc=$?"'), []); // legitimate immediate capture
  assert.deepEqual(kinds('git push -q origin main; rc=$?; echo "push rc=$rc"; [ "$rc" -eq 0 ] || exit 1'), []);
  assert.deepEqual(kinds("git commit -m x; git log --oneline | head -20"), []); // FR-9 pin
  assert.deepEqual(kinds("git push -q origin main; mkdir -p out || true"), []);
});

// The pass-through set: nothing here may ever block.
test("pass-through: plain invocations, read-only pipes, non-git commands stay clean", () => {
  assert.deepEqual(classifyShell("git commit -m x"), []); // plain, non-piped
  assert.deepEqual(classifyShell("git status | tail"), []); // read-only pipe: never a block
  assert.deepEqual(classifyShell("git log --oneline | head -20"), []);
  assert.deepEqual(classifyShell("git diff | grep TODO"), []);
  assert.deepEqual(classifyShell("ls -la | tail -3"), []);
  assert.deepEqual(classifyShell("git push origin main 2>&1 | tail -5 # ok-piped-git"), []); // reviewed escape
  assert.deepEqual(classifyShell("git commit --dry-run | cat"), []); // read-only form
});

test("swallow stays a warn, never a block", () => {
  const issues = classifyShell("git push -q origin main || true");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].kind, "swallow");
  assert.equal(issues[0].severity, "warn");
  assert.deepEqual(classifyShell("mkdir -p out || true"), []); // non-git best-effort stays quiet
});

// ---------------------------------------------------------------------------
// ADOPT-1 re-tune (weekly review 2026-12-09): the hard-block must fire only
// on unambiguous rc destruction. Each case below is a ledger-verified shape.
// ---------------------------------------------------------------------------

test("heredoc bodies are data: a body that mentions a piped git verb does not fire pipe-loss", () => {
  assert.deepEqual(
    kinds("cat >> notes.md <<'EOF'\nran: git push origin main | tail -5\nEOF\necho appended"),
    [],
  );
});

test("heredoc bodies are data: a body with `git commit; echo done` does not fire rc-clobber", () => {
  assert.deepEqual(
    kinds("cat > brief.md <<'EOF'\nAlways run: git commit -m x; echo done\nEOF"),
    [],
  );
});

test("heredoc bodies are data: unquoted terminator and an indented <<- form are masked too", () => {
  assert.deepEqual(kinds("cat > n.md <<EOF\nran: git push origin x | tail\nEOF"), []);
  assert.deepEqual(kinds("cat > n.md <<-EOF\n\tran: git push origin x | tail\n\tEOF"), []);
});

test("heredoc masking is bounded: a real piped verb AFTER the terminator still fires", () => {
  assert.ok(
    kinds("cat > n.md <<'EOF'\nsample: git push origin x | tail\nEOF\ngit push origin main | tail -5").includes("pipe-loss"),
  );
});

test("late-read: rc captured immediately after a &&-joined verb chain is not a late read", () => {
  assert.deepEqual(
    kinds("git add -A && git commit -F /tmp/m && git push; rc=$?; echo \"rc=$rc\""),
    [],
  );
});

test("late-read: a later $? after an immediate capture stays unflagged (canonical chains depend on it)", () => {
  assert.deepEqual(kinds('git push -q origin main; rc0=$?; echo done; echo "rc=$?"'), []);
});

test("pipe-loss: git merge-tree is read-only and exempt", () => {
  assert.deepEqual(kinds("git merge-tree origin/main HEAD | tail -5"), []);
});

test("pipe-loss: glab state-changing subcommands piped into a consumer are flagged", () => {
  assert.ok(kinds("glab mr create --fill | tail -5").includes("pipe-loss"));
  assert.ok(kinds("glab mr merge 12 | head").includes("pipe-loss"));
  assert.ok(kinds("glab issue close 34 | tail -3").includes("pipe-loss"));
});

test("pipe-loss: glab read-only subcommands and non-glab pipes pass", () => {
  assert.deepEqual(kinds("glab mr view 12 | tail -5"), []);
  assert.deepEqual(kinds("glab mr list | head"), []);
  assert.deepEqual(kinds("glab ci status | tail"), []);
  assert.deepEqual(kinds("glab mr create --help | head"), []);
});

test("pipe-loss: glab pipe followed by a PIPESTATUS[0] read captures the real rc and passes", () => {
  assert.deepEqual(kinds('glab api -X POST projects/1/issues --input /tmp/n.json 2>&1 | head -2; echo "RC=${PIPESTATUS[0]}"'), []);
  assert.deepEqual(kinds('glab api -X POST projects/1/issues 2>&1 | head -2; echo "rc=$?"'), ["pipe-loss"]);
});

// ---------------------------------------------------------------------------
// Hard-block re-tune (two ledger false blocks): the rc-clobber verb head is
// anchored, and a follower that reads `$?` inside quotes is an rc reader.
// ---------------------------------------------------------------------------

test("late-read: a follower whose quoted text reads `$?` consumes the verb's rc in place", () => {
  // `echo "commit rc=$?"` is an immediate capture; `bare` hides the quoted
  // `$?`, so the reader check must also look at the raw segment text.
  assert.deepEqual(
    kinds(
      'git commit -F /tmp/msg.txt > /tmp/commit.log 2>&1; echo "commit rc=$?"; cat /tmp/commit.log | cut -c1-300; git status --short; echo "status rc=$?"',
    ),
    [],
  );
  // Each `$?` follows its own verb: the second read is the pull's rc.
  assert.deepEqual(kinds('git switch main; echo "switch rc=$?"; git pull --ff-only; echo "pull rc=$?"'), []);
});

test("rc-clobber: a verb word inside a later token after a read-only git command is not a clobber", () => {
  // `commit` in `commit-info.txt` after `git log` is not the verb; the real
  // commit captured its rc with `crc=$?` before any echo.
  assert.deepEqual(
    kinds(
      'git add "$D/spec.md"; git commit -F /tmp/d-c4-b/commit-msg.txt > /tmp/d-c4-b/commit-out.txt 2>&1; crc=$?; echo "commit rc=$crc"; git log -1 --format=\'%H%n%s\' > /tmp/d-c4-b/commit-info.txt; echo "--- commit:"; cat /tmp/d-c4-b/commit-info.txt',
    ),
    [],
  );
  // Same path, other verb word: with the commit rc already captured, `am`
  // inside the branch name after a read-only `git rev-parse` is not `git am`.
  assert.deepEqual(
    kinds('git commit -q -F /tmp/msg.txt; crc=$?; echo "commit rc=$crc"; git rev-parse origin/c4-stream-slim-write 2>/dev/null; echo done'),
    [],
  );
});

// Pins for the shapes the re-tune must not change.
test("late-read: R6 known hole stays a pass (stale `$?` after an immediate capture)", () => {
  assert.deepEqual(kinds('git push -q origin main; rc0=$?; echo done; echo "rc=$?"'), []);
});

test("rc-clobber: echo after a heredoc commit still blocks (the echo is the next command)", () => {
  assert.ok(
    kinds('cd x && git add a && git commit -q -F - <<\'EOF\'\nbody\nEOF\necho "=== commits ===" && git log --oneline | cat').includes("rc-clobber"),
  );
});

test("late-read: an intervening command before the `$?` read still blocks", () => {
  assert.ok(kinds('git push origin main; sleep 1; echo "rc=$?"').includes("late-read"));
});

test("rc-clobber: `git commit -m x; echo done` still blocks", () => {
  assert.ok(kinds("git commit -m x; echo done").includes("rc-clobber"));
});

// ---------------------------------------------------------------------------
// Swallow re-tune: the SWALLOW_GIT head is anchored like the hard-block
// heads, so a verb word inside a later token is not a swallow. Each false
// positive carries a real verb in another segment: that verb is what passes
// the STATE_CHANGING_GIT gate in front of the swallow check.
// ---------------------------------------------------------------------------

test("swallow: a verb word inside a later token after a read-only git command is not a swallow", () => {
  for (const cmd of [
    // `commit` inside a file name after `git log`
    'git commit -q -m x; rc=$?; echo "commit rc=$rc"; git log -1 --format=%H > commit-info.txt || true',
    // `pull` inside a path after `git show`
    'git push -q origin main; rc=$?; echo "push rc=$rc"; git show HEAD:docs/pull-request.md || true',
    // `merge` as an option value of `git log`
    "git add -A; git commit -q -m y; rc=$?; git log --grep=merge || true",
    // `am` inside a ref name after `git rev-parse`
    "git commit -q -m z; rc=$?; git rev-parse origin/team-stream-write 2>/dev/null || true",
    // `switch` inside a path after `git log`
    "git commit -q -m z; rc=$?; git log --stat -- switch-notes.md || true",
    // `revert` inside a path after `git show`
    "git stash push -m w; rc=$?; git show HEAD:revert-notes.txt || true",
  ]) {
    assert.deepEqual(kinds(cmd), [], `${cmd}: no issue`);
  }
});

test("swallow: the anchored head still reaches every state-changing verb, global options included", () => {
  for (const cmd of [
    "git pull --rebase origin main || true",
    "git rebase main || true",
    "git reset --hard HEAD~1 || true",
    "git checkout main || true",
    "git switch dev || true",
    "git cherry-pick abc123 || true",
    "git revert abc123 || true",
    "git am p.mbox || true",
    "git worktree add ../wt || true",
    "git branch -D wip || true",
    "git clean -fd || true",
    "git merge feat || true",
    "git apply p.diff || true",
    "git stash || true",
    "git -c core.editor=true commit -m x || true",
    "git -C /repo commit -m x || true",
    "git fetch origin && git push origin main || true",
  ]) {
    const issues = classifyShell(cmd);
    assert.deepEqual(
      issues.map((i) => [i.kind, i.severity]),
      [["swallow", "warn"]],
      `${cmd}: exactly one swallow warn`,
    );
  }
});
