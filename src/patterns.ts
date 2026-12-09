/**
 * pi-rc-gate — exit-code honesty for agent-driven shells.
 *
 * The failure class: an agent runs a state-changing command, the shell
 * reports failure, but the command's exit code never reaches the agent —
 * piped into tail/head (pipe returns the LAST command's status), swallowed
 * by `|| true`, or read too late after `$?` was clobbered. The agent then
 * reports "done, green" from prose instead of evidence. Every incident in
 * this family produces a false-green claim.
 */

/** Read-only `git tag` listing forms (FR-6): bare tag, -l/--list, -n[n],
 *  --contains/--points-at/--merged/--no-merged (value follows the flag),
 *  --format=/--sort= (value in the flag), --column, --color — these only
 *  list refs, so a lost exit code cannot fake a green write. A refname or
 *  a write flag (-a -s -u -m -F -f -d -D) after `tag` still matches.
 *  Interpolated as a negative lookahead after the `tag` verb in both
 *  STATE_CHANGING_GIT and SWALLOW_GIT. */
const READONLY_TAG_TAIL = String.raw`tag\b(?!\s*(?:$|[|;&])|\s+(?:-l\b|-n\d*\b|--list\b|--contains\b|--points-at\b|--merged\b|--no-merged\b|--column\b|--color\b|--(?:format|sort)=))`;

/** Read-only `git stash` forms (list/show): they only read, so a lost exit
 *  code cannot fake a green write. Bare `git stash` is the push shorthand and
 *  still counts as state-changing, so unlike the tag tail this lookahead does
 *  not exempt an empty tail. */
const READONLY_STASH_TAIL = String.raw`stash\b(?!\s+(?:list|show)\b)`;

/** Read-only `git merge-tree` (write-tree mode merge simulation): it prints
 *  the merge result, so a lost exit code cannot fake a green write. */
const READONLY_MERGE_TAIL = String.raw`merge(?!-(?:base|tree|ours|theirs|file))\b`;

/** Read-only `git apply` forms: --check/--stat/--numstat/--summary inspect a
 *  patch without touching the worktree. */
const READONLY_APPLY_TAIL = String.raw`apply\b(?!\s+(?:-\w+\s+)*--(?:check|stat|numstat|summary)\b)`;

/** Read-only `git commit`/`git push` dry runs: they report, they do not write.
 *  Only flags git actually supports are exempted — `git checkout --dry-run`
 *  does not exist, so it stays flagged: the command genuinely fails, which is
 *  exactly when its rc must not be lost. */
const READONLY_COMMIT_TAIL = String.raw`commit\b(?!\s+(?:-\w+\s+)*--dry-run\b)`;
const READONLY_PUSH_TAIL = String.raw`push\b(?!\s+(?:-\w+\s+)*--dry-run\b)`;

/** Read-only `git clean` forms (-n/--dry-run, in any short-flag cluster such as
 *  -nd). `git clean -fd | cat` destroying untracked work is a false-green
 *  classic, so the verb is in scope; the dry run is not. */
const READONLY_CLEAN_TAIL = String.raw`clean\b(?!\s+(?:-\w+\s+)*--dry-run\b)(?!\s+(?:-\w+\s+)*-\w*n\w*\b)`;

/** The verb alternation shared by every pattern below, so a read-only
 *  exemption can never drift between the pipe and the swallow check. */
const VERBS = [
  READONLY_PUSH_TAIL,
  READONLY_COMMIT_TAIL,
  READONLY_MERGE_TAIL,
  String.raw`rebase\b`,
  String.raw`reset\b`,
  String.raw`checkout\b`,
  String.raw`switch\b`,
  READONLY_STASH_TAIL,
  String.raw`pull\b`,
  READONLY_TAG_TAIL,
  String.raw`cherry-pick\b`,
  String.raw`revert\b`,
  READONLY_APPLY_TAIL,
  String.raw`am\b`,
  String.raw`worktree\s+(?:add|remove)\b`,
  String.raw`branch\s+-\w*[Dd]\b`,
  READONLY_CLEAN_TAIL,
].join("|");

/** State-changing git verbs whose failure MUST reach the caller. */
export const STATE_CHANGING_GIT = new RegExp(
  String.raw`\bgit\s+(?:-{1,2}[\w-]+(?:\s+"[^"]*"|\s+'[^']*'|\s+\S+)?\s+)*(?:${VERBS})`,
);

/** State-changing glab subcommands: `glab mr create --fill | tail` reads
 *  rc=0 on a FAILED merge request (ledger 2026-11-28). Only write verbs —
 *  view/list/diff/status are reads and stay exempt. */
const GLAB_WRITE = new RegExp(
  String.raw`\bglab\s+(?:(?:mr|issue|api|release|label|variable|pipeline|repo|schema)\s+)?(?:create|merge|update|close|reopen|delete|note|push|approve|unapprove|revoke|run|play|retry|cancel|publish|upload)\b`,
);

/** `glab api -X POST …` mutates through the raw REST passthrough. */
const GLAB_API_WRITE = new RegExp(
  String.raw`\bglab\s+api\b(?:[^|;&\n]|&(?!&))*-(?:X|--method)\s+(?:POST|PUT|PATCH|DELETE)`,
);

/** `|| true`/`|| :` swallowing one of the state-changing verbs (P2). The
 *  head is STATE_CHANGING_GIT, so the verb has to follow `git` and its global
 *  options: a verb word inside a later token (a path or ref name after a
 *  read-only subcommand) is not the verb. */
const SWALLOW_GIT = new RegExp(
  String.raw`(?:${STATE_CHANGING_GIT.source})(?:[^|;&\n]|&(?!&))*\|\|\s*(?:true\b|:)`,
);

/** Pipeline consumers that turn the pipeline's rc into their own 0. The
 *  powershell aliases are included so the same gate works on Windows, where
 *  `git push | Select-Object -Last 5` hides the push's status just as
 *  `| tail -5` does. */
const CONSUMERS = String.raw`tail|head|grep|egrep|fgrep|sed|awk|cat|less|more|jq|cut|sort|uniq|wc|tee|echo|select-object|select-string|select|sls|findstr|select-object|out-string|out-file|measure-object|measure`;

/** Suppression marker: deliberate pipe, reviewed. */
export const ESCAPE_MARKER = "ok-piped-git";

export type IssueKind = "pipe-loss" | "swallow" | "late-read" | "rc-clobber";

/** Consequence of an issue. "block" fails the tool call before it runs
 *  (weekly review 2026-11-16 ADOPT-2): the shapes where a state-changing
 *  verb's exit code is destroyed outright — piped into a consumer, followed
 *  by a `; echo`, or its rc read too late — are false greens by construction,
 *  so the agent must not run them. "warn" is a steer only (the `|| true`
 *  swallow can be a legitimate best-effort retry, so it stays advisory). */
export type Severity = "warn" | "block";

export interface ShellIssue {
  kind: IssueKind;
  severity: Severity;
  detail: string;
}

/** Split a command list into segments on ; && || boundaries (top level,
 *  naive w.r.t. nesting — warn-level accuracy, not a parser). */
function stripQuoted(command: string): string {
  return command.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, ' "" ');
}

/** One command of a command list: `raw` keeps its original text, `bare` is
 *  the same span with quoted strings blanked, and `joiner` is the operator
 *  that precedes it — `&&`, `||`, or `seq` for `;` and a newline. */
interface Segment {
  raw: string;
  bare: string;
  joiner: "&&" | "||" | "seq";
}

/** Split on separators outside quoted spans. Quote detection runs on a
 *  same-length blanked copy so each segment slices the original and keeps
 *  its `$?` reads visible; a quoted `"a;b"` never splits. */
function splitSegments(text: string): Segment[] {
  const blanked = text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, (m) => " ".repeat(m.length));
  const segs: Segment[] = [];
  let last = 0;
  let joiner: Segment["joiner"] = "seq";
  for (const m of blanked.matchAll(/\n*(?:&&|\|\||;|\n)\s*/g)) {
    const raw = text.slice(last, m.index);
    if (raw.length > 0) segs.push({ raw, bare: stripQuoted(raw), joiner });
    joiner = m[0].includes("&&") ? "&&" : m[0].includes("||") ? "||" : "seq";
    last = m.index + m[0].length;
  }
  const tail = text.slice(last);
  if (tail.length > 0) segs.push({ raw: tail, bare: stripQuoted(tail), joiner });
  return segs;
}
/** True when `text` ends inside an open single- or double-quoted span. */
function insideQuote(text: string): boolean {
  let quote = "";
  for (let k = 0; k < text.length; k++) {
    const c = text[k];
    if (c === "\\") {
      k++;
    } else if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") {
      quote = c;
    }
  }
  return quote !== "";
}

/** Replace heredoc BODIES with spaces, keeping length so offsets into the
 *  result still index the original. A heredoc body is data the shell never
 *  runs: a notes file quoting `git push | tail` or a brief quoting
 *  `git commit; echo done` is not a command. Covers `<<[-]['"]TAG['"]`
 *  (a `<<-` body may indent with tabs) up to the line that is exactly TAG;
 *  an unterminated heredoc masks to the end, where the shell stops too. An
 *  opener quoted on its own line, or lying inside a body already masked, is
 *  not an opener. */
export function maskHeredocBodies(command: string): string {
  const out = command.split("");
  const opener = /<<(-?)[ \t]*(['"]?)([A-Za-z_][\w.-]*)\2[^\n]*/g;
  let cursor = 0;
  for (let m = opener.exec(command); m !== null; m = opener.exec(command)) {
    if (m.index < cursor) continue;
    const lineStart = command.lastIndexOf("\n", m.index) + 1;
    if (insideQuote(command.slice(lineStart, m.index))) continue;
    const dash = m[1] === "-";
    const tag = m[3];
    let i = m.index + m[0].length;
    if (command[i] === "\n") i++;
    const bodyStart = i;
    for (;;) {
      const nl = command.indexOf("\n", i);
      const last = nl === -1;
      const lineEnd = last ? command.length : nl;
      const line = command.slice(i, lineEnd).replace(/\r$/, "");
      const terminated = (dash ? line.replace(/^\t/, "") : line) === tag;
      i = last ? command.length : lineEnd + 1;
      if (terminated || last) break;
    }
    out.fill(" ", bodyStart, i);
    cursor = i;
  }
  return out.join("");
}

/** A bare `rc=$?` assignment: it copies `$?` without running a command, so
 *  `$?` keeps holding the previous command's status. */
const PURE_RC_ASSIGNMENT = /^\s*[A-Za-z_]\w*\s*=\s*\$\?\s*$/;

/** Follower segments that consume the verb's rc in place: a `[`/`[[` test on
 *  it, an `if`/`while` built on it, or a bare `$?` expansion. */
const READS_RC = /^\s*(?:\[\s*"?\$|\[\[\s*"?\$|if\b|while\b|\$\?)/;
export function classifyShell(command: string): ShellIssue[] {
  if (!command || command.includes(ESCAPE_MARKER)) return [];
  const issues: ShellIssue[] = [];
  const masked = maskHeredocBodies(command);
  const bare = stripQuoted(masked);

  // One segment list, two views per segment (FR-9): verb matching runs on
  // the bare text, the $? scan on the raw text (a quoted `"rc=$?"` is still
  // a late read).
  const segs = splitSegments(masked);

  /** Pipe-loss for a class of write verbs: the verb and the consumer pipe
   *  in the SAME segment (a read-only pipe in a later segment must not
   *  resurrect an earlier verb). */
  const pipedToConsumer = (
    head: RegExp,
    isWrite: (bare: string) => boolean,
    excused: (next?: Segment) => boolean = () => false,
  ): boolean => {
    const piped = new RegExp(
      String.raw`(?:${head.source})(?:[^|;&\n]|&(?!&))*\|\s*(?:2>&1\s*)?(?:${CONSUMERS})\b`,
      "i",
    );
    return segs.some((s, idx) => isWrite(s.bare) && piped.test(s.bare) && !excused(segs[idx + 1]));
  };

  // P0 pipe-loss (glab): `glab mr create --fill | tail` reads rc=0 on a
  // FAILED merge request. `--help` pages are reads; a `${PIPESTATUS[0]}`
  // read in the next segment captures the piped verb's own rc.
  if (GLAB_WRITE.test(bare) || GLAB_API_WRITE.test(bare)) {
    const head = new RegExp(String.raw`(?:${GLAB_WRITE.source}|${GLAB_API_WRITE.source})`);
    if (
      pipedToConsumer(
        head,
        (b) => !/--help\b/.test(b) && head.test(b),
        (next) => /\$\{PIPESTATUS\[/i.test(next?.raw ?? ""),
      )
    ) {
      issues.push({
        kind: "pipe-loss",
        severity: "block",
        detail:
          "state-changing glab verb piped into a consumer (tail/head/grep/…): the pipeline exit code is the CONSUMER's, so a failed mr create/merge/issue close reads as success. Capture rc first (`glab mr create …; rc=$?`) or drop the pipe.",
      });
    }
  }

  if (STATE_CHANGING_GIT.test(bare)) {
    // P1 pipe-loss: state-changing git verb piped into a consumer — the
    // pipeline's exit code is the consumer's (0), the verb's failure vanishes.
    if (pipedToConsumer(/\bgit\s/, (b) => STATE_CHANGING_GIT.test(b))) {
      issues.push({
        kind: "pipe-loss",
        severity: "block",
        detail:
          "state-changing git verb piped into a consumer (tail/head/grep/…): the pipeline exit code is the CONSUMER's, so a failed push/commit/merge reads as success. Capture rc first (`git push …; rc=$?`) or drop the pipe.",
      });
    }

    // P2 swallow: failure replaced by true (same read-only tag exemption).
    // Segment-safe by construction: the verb→`|| true` stretch excludes
    // ; & | so the pattern cannot bind across segment boundaries.
    if (SWALLOW_GIT.test(bare)) {
      issues.push({
        kind: "swallow",
        severity: "warn",
        detail: "`|| true` after a state-changing git verb discards its failure — the loop/classifier above will report green regardless. Handle the failure or let it propagate.",
      });
    }

    // P4 rc-clobber (BLOCK): `git commit; echo done` — the echo's 0 replaces
    // the verb's rc in the tool result, so the report is green even if the
    // commit failed. Shape is matched on the stripped text (a quoted
    // `"…; echo…"` commit message is not a clobber); the exemption — an echo
    // that reads `$?` itself, i.e. a legitimate immediate capture — is
    // matched on the raw text, because stripping hides a quoted `"rc=$?"`.
    // Only `;`/newline joints count: `&& echo` / `|| echo` run the echo
    // conditionally, so the verb's rc still reaches the caller.
    // Both heads are STATE_CHANGING_GIT, so the verb must follow `git` and its
    // global options: a head that skipped ahead to any verb word matched
    // `commit` inside `commit-info.txt` after a read-only `git log`.
    const echoAfterGit = new RegExp(
      String.raw`(?:${STATE_CHANGING_GIT.source})(?:[^|;&\n]|&(?!&))*(?:;|\n)\s*echo\b`,
    );
    const echoCapturesRc = new RegExp(
      String.raw`(?:${STATE_CHANGING_GIT.source})(?:[^|;&\n]|&(?!&))*(?:;|\n)\s*echo\b[^;&\n]*\$\?`,
    );
    if (echoAfterGit.test(bare) && !echoCapturesRc.test(masked)) {
      issues.push({
        kind: "rc-clobber",
        severity: "block",
        detail:
          "`echo` right after a state-changing git verb overwrites its exit code with 0 — the tool result reports green even if the verb failed. Capture rc first (`git push …; rc=$?; echo \"rc=$rc\"`); `&& echo` is safe.",
      });
    }

    // P3 late-read: `$?` read only after an intervening command ran — it then
    // holds that command's status, not the verb's. A segment joined by `&&`
    // cannot hide a failure: the chain stops at the first non-zero rc, which
    // is what `$?` then holds. A follower that captures or tests the rc ends
    // the scan: going past a capture flags every canonical
    // `verb; rc=$?; …; other; echo "rc=$?"` chain. The follower is also a
    // reader when its raw text holds `$?` (the same quoted-intact view the
    // rc-clobber exemption uses): `echo "rc=$?"` reads the rc in place, but
    // `bare` blanks the quoted text and hides the read.
    for (let i = 0; i < segs.length; i++) {
      if (!STATE_CHANGING_GIT.test(segs[i].bare)) continue;
      const next = segs[i + 1];
      if (!next || PURE_RC_ASSIGNMENT.test(next.bare) || READS_RC.test(next.bare) || next.raw.includes("$?")) continue;
      let clobbered = false;
      let j = i + 1;
      for (; j < segs.length; j++) {
        if (clobbered && segs[j].raw.includes("$?")) {
          issues.push({
            kind: "late-read",
            severity: "block",
            detail:
              "`$?` is read only after intervening commands — by then it holds the LAST command's status, not the git verb's. Capture immediately: `git push …; rc=$?; echo \"push rc=$rc\"`.",
          });
          break;
        }
        if (segs[j].joiner !== "&&" && !PURE_RC_ASSIGNMENT.test(segs[j].bare)) clobbered = true;
      }
    }
  }
  return issues;
}

export function formatIssues(issues: ShellIssue[]): string {
  return issues.map((i) => `rc-gate [${i.kind}]: ${i.detail}`).join("\n");
}
