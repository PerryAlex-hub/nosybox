import { analyse, clean, count, short, type StepFacts } from "./analyse.ts";
import type { BoxResult, Secrets } from "./types.ts";

export type Report = {
  title: string;
  verdict: "pass" | "fail" | "unknown" | "changed";
  steps: StepFacts[];
  problems: string[];
  unsure: string[];
  text: string;
};

export const plainReport = (text: string, verdict: Report["verdict"]): Report => ({ title: text, verdict, steps: [], problems: [], unsure: [], text });

export const headings: Record<Report["verdict"], string> = {
  pass: "✅ Nosybox saw nothing worrying",
  changed: "👀 Nosybox saw something new",
  unknown: "⚠️ Nosybox could not test everything",
  fail: "❌ Nosybox caught a package going after secrets",
};

export function toMarkdown({ text, verdict }: Pick<Report, "text" | "verdict">): string {
  const limit = 60_000;
  const body = text.length > limit ? `${text.slice(0, limit)}\n(cut short, because it is too long)` : text;
  return `### ${headings[verdict]}\n\n~~~text\n${body.replaceAll("~~~", "~ ~ ~")}\n~~~\n`;
}

export function makeReport(result: BoxResult, secrets: Secrets): Report {
  const steps = analyse(result, secrets);
  const lines = [`${clean(result.target)} (${count(result.packages.length, "package")} in total)`, ""];
  for (const step of steps) {
    lines.push(`${clean(step.package)}, ${step.when}${step.action === "install" ? `: ${short(step.command)}` : ""}`);
    lines.push(...(step.facts.length > 0 ? step.facts.map(({ text }) => `  - ${text}`) : step.note && step.command === "" ? [] : ["  nothing unusual"]));
    if (step.note) lines.push(`  (${step.note})`);
    lines.push("");
  }

  const problems = steps.flatMap((step) => step.problems.map(({ text }) => `${clean(step.package)} ${text} ${step.when}.`));
  const unsure = steps.flatMap((step) => step.unsure);
  if (problems.length > 0) lines.push("FAIL", ...problems.map((problem) => `  - ${problem}`));
  else if (unsure.length > 0) lines.push("NOT SURE", ...unsure.map((reason) => `  - ${reason}`));
  else lines.push("PASS", "  It didn't touch or send the fake secrets. That doesn't prove it is safe.");
  return { title: clean(result.target), steps, problems, unsure, text: lines.join("\n"), verdict: problems.length > 0 ? "fail" : unsure.length > 0 ? "unknown" : "pass" };
}
