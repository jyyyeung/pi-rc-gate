/**
 * pi-rc-gate extension for the pi coding agent.
 *
 * Stops the shapes where a state-changing git verb's exit code is destroyed
 * outright — piped into a consumer (tail/head/grep/…, `| echo`), followed by
 * a `; echo`, or its rc read too late. Those return { block: true } so the
 * tool call FAILS and the agent cannot proceed on a false green (weekly
 * review 2026-11-16 ADOPT-2). Everything else — `|| true` swallows, after a
 * warn-class steer — stays a non-blocking steer, one per issue kind per
 * session.
 *
 * Disable with RC_GATE_DISABLE=1. Mark a deliberate pipe with a trailing
 * `# ok-piped-git` comment on the command.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { classifyShell, formatIssues } from "../src/patterns.ts";

export default function rcGateExtension(pi: ExtensionAPI): void {
  if (process.env.RC_GATE_DISABLE === "1") return;

  const warned = new Set<string>(); // one steer per distinct issue kind per session

  pi.on("tool_call", async (event) => {
    const toolName: string = (event as { toolName?: string }).toolName ?? "";
    // `powershell` is a separate tool with the same {command} input shape on
    // Windows; the classifier's consumer list carries the PS aliases, so the
    // same gate applies.
    if (toolName !== "bash" && toolName !== "bash-in" && toolName !== "powershell") return;
    const input = ((event as { input?: unknown }).input ?? {}) as Record<string, unknown>;
    const command = typeof input.command === "string" ? input.command : "";
    const issues = classifyShell(command);

    // Hard block (ADOPT-2): rc destroyed outright — refuse the call. Not
    // deduped: a gate that blocks a shape once and lets it through the second
    // time is not a gate.
    const blocking = issues.filter((i) => i.severity === "block");
    if (blocking.length > 0) {
      return {
        block: true,
        reason:
          `pi-rc-gate BLOCK: this command destroys a state-changing git verb's exit code — a failed push/commit would still be reported green. The call did not run.\n` +
          formatIssues(blocking) +
          `\nRewrite: capture rc BEFORE any other statement — ` +
          `\`git push -q origin main; rc=$?; echo "push rc=$rc"; [ "$rc" -eq 0 ] || { echo FAILED; return 1; }\`` +
          `\n(escape a reviewed case with a trailing \`# ok-piped-git\` comment)`,
      };
    }

    // Warn class (swallow): steer only, once per issue kind per session.
    const fresh = issues.filter((i) => !warned.has(i.kind));
    if (fresh.length === 0) return;
    for (const i of fresh) warned.add(i.kind);
    await pi.sendMessage(
      {
        customType: "pi-rc-gate-warn",
        content:
          `pi-rc-gate WARN (not blocked): this command can produce a false green.\n` +
          formatIssues(fresh) +
          `\nCanonical shape: capture rc BEFORE any other statement — ` +
          `\`git push -q origin main; rc=$?; echo "push rc=$rc"; [ "$rc" -eq 0 ] || { echo FAILED; return 1; }\`` +
          `\n(escape a deliberate pipe with a trailing \`# ok-piped-git\` comment)`,
        display: true,
      },
      { deliverAs: "steer" },
    );
  });
}
