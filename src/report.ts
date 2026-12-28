import { home } from "./bait.ts";
import { findLeaks } from "./leaks.ts";
import { readTrace } from "./trace.ts";
import type { BoxResult, Message, Secrets, Step, StepEvent } from "./types.ts";

export type Report = { text: string; verdict: "pass" | "fail" | "unknown" };

// Names and commands come from the package, so they could carry codes that rewrite the terminal.
const clean = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, " ");
const short = (text: string) => {
  const line = clean(text).replace(/\s+/g, " ").trim();
  return line.length > 120 ? line.slice(0, 117) + "..." : line;
};
const tidy = (path: string) => clean(path).replace(home, "~");
const count = (number: number, word: string) => `${number} ${word}${number === 1 ? "" : "s"}`;

const size = (bytes: number) => (bytes < 1000 ? count(bytes, "byte") : `${(bytes / 1000).toFixed(1)} kB`);

function describeMessage({ host, port, encrypted, requests, size: bytes }: Message): string {
  const web = port === (encrypted ? 443 : 80) ? "" : `:${port}`;
  const place = clean(host) + web;
  if (requests.length === 0) return `sent ${size(bytes)} to ${place}`;
  const list = [...new Set(requests)].slice(0, 3).map((request) => {
    const [method, path = ""] = request.split(" ");
    return short(`${method} ${path.startsWith("/") ? `${encrypted ? "https" : "http"}://${place}${path}` : path}`);
  });
  return `sent ${size(bytes)}: ${list.join(", ")}${requests.length > 3 ? ", and more" : ""}`;
}

function describeNetwork(step: Step, events: StepEvent[]): string[] {
  const sentTo = new Set(step.messages.map(({ host, port }) => `${host}:${port}`));
  const contacts = events.flatMap((event) => (event.kind === "connect" ? [event.address.replace(/^[\d.]+(?=:)/, (ip) => step.names[ip] ?? ip)] : []));
  const contacted = new Set(contacts.map((address) => address.replace(/:\d+$/, "")));
  return [
    ...step.messages.map(describeMessage),
    ...contacts.filter((address) => !sentTo.has(address)).map((address) => `tried to contact ${clean(address)}`),
    ...step.lookups.filter((name) => !contacted.has(name.toLowerCase())).map((name) => `looked up ${short(name)}`),
  ];
}

function describe(event: StepEvent): string {
  switch (event.kind) {
    case "secret": return `${event.opened ? "opened" : "looked for"} ${tidy(event.path)}${event.byNpm ? " (normal for npm)" : ""}`;
    case "write": return `wrote to ${tidy(event.path)}`;
    case "run": return `started ${short(event.program)}`;
    case "connect": return `tried to contact ${event.address}`;
  }
}

export function makeReport(result: BoxResult, secrets: Secrets): Report {
  const lines = [`${clean(result.target)} (${count(result.packages, "package")} in total)`, ""];
  const problems: string[] = [];
  const unsure: string[] = [];

  for (const step of result.steps) {
    const who = clean(step.package);
    const when = step.action === "install" ? "at install" : "when loaded";
    const events = readTrace(step.trace);
    const details = [...new Set([...events.filter((event) => event.kind !== "connect" && (event.kind !== "run" || event.program !== step.command)).map(describe), ...describeNetwork(step, events)])];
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

    const touched = new Set(events.flatMap((event) => (event.kind === "secret" && !event.byNpm ? [describe(event)] : [])));
    for (const secret of touched) problems.push(`${who} ${secret} ${when}.`);
    const { leaks, complete } = findLeaks(step, secrets);
    if (!complete) unsure.push(`${who} sent too much data to search ${when}.`);
    for (const { secret, to } of leaks) problems.push(`${who} sent the fake ${secret} to ${clean(to)} ${when}.`);
  }

  if (problems.length > 0) lines.push("FAIL", ...problems.map((problem) => `  - ${problem}`));
  else if (unsure.length > 0) lines.push("NOT SURE", ...unsure.map((reason) => `  - ${reason}`));
  else lines.push("PASS", "  It didn't touch or send the fake secrets. That doesn't prove it is safe.");
  return { text: lines.join("\n"), verdict: problems.length > 0 ? "fail" : unsure.length > 0 ? "unknown" : "pass" };
}
