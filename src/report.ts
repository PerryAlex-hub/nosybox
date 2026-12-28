import { home } from "./bait.ts";
import { readTrace } from "./trace.ts";
import type { BoxResult, StepEvent } from "./types.ts";

export type Report = { text: string; verdict: "pass" | "fail" | "unknown" };

// Names and commands come from the package, so they could carry codes that rewrite the terminal.
const clean = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, " ");
const short = (text: string) => {
  const line = clean(text).replace(/\s+/g, " ").trim();
  return line.length > 120 ? line.slice(0, 117) + "..." : line;
};
const tidy = (path: string) => clean(path).replace(home, "~");
const count = (number: number, word: string) => `${number} ${word}${number === 1 ? "" : "s"}`;

function describe(event: StepEvent): string {
  switch (event.kind) {
    case "secret": return `${event.opened ? "opened" : "looked for"} ${tidy(event.path)}${event.byNpm ? " (normal for npm)" : ""}`;
    case "write": return `wrote to ${tidy(event.path)}`;
    case "run": return `started ${short(event.program)}`;
    case "connect": return `tried to contact ${event.address}`;
  }
}

export function makeReport(result: BoxResult): Report {
  const lines = [`${clean(result.target)} (${count(result.packages, "package")} in total)`, ""];
  const problems: string[] = [];
  const unsure: string[] = [];

  for (const step of result.steps) {
    const who = clean(step.package);
    const when = step.action === "install" ? "at install" : "when loaded";
    const events = readTrace(step.trace);
    const details = [...new Set([...events.filter((event) => event.kind !== "run" || event.program !== step.command).map(describe), ...step.lookups.map((name) => `tried to reach ${clean(name)}`)])];
    lines.push(`${who}, ${when}${step.action === "install" ? `: ${short(step.command)}` : ""}`);
    lines.push(...(details.length > 0 ? details.map((detail) => `  - ${detail}`) : ["  nothing unusual"]));

    if (step.incomplete) unsure.push(`${who} could not be fully recorded ${when}.`);
    else if (step.timedOut) lines.push("  (stopped when its time ran out)");
    else if (step.exitCode !== 0) {
      const reason = step.output.split("\n").find((line) => /error/i.test(line)) ?? `exit code ${step.exitCode}`;
      lines.push(`  (failed: ${short(reason)})`);
      if (step.action === "load") unsure.push(`${who} could not be loaded, so its code was only partly tested.`);
    }
    lines.push("");

    const secrets = new Set(events.flatMap((event) => (event.kind === "secret" && !event.byNpm ? [describe(event)] : [])));
    for (const secret of secrets) problems.push(`${who} ${secret} ${when}.`);
  }

  if (problems.length > 0) lines.push("FAIL", ...problems.map((problem) => `  - ${problem}`));
  else if (unsure.length > 0) lines.push("NOT SURE", ...unsure.map((reason) => `  - ${reason}`));
  else lines.push("PASS", "  It didn't touch the fake secrets. That doesn't prove it is safe.");
  return { text: lines.join("\n"), verdict: problems.length > 0 ? "fail" : unsure.length > 0 ? "unknown" : "pass" };
}
