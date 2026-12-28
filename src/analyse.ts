import { home } from "./bait.ts";
import { findLeaks } from "./leaks.ts";
import { readTrace } from "./trace.ts";
import type { BoxResult, Message, Secrets, Step, StepEvent } from "./types.ts";

export type Fact = { text: string; full: string };
export type StepFacts = {
  package: string;
  action: Step["action"];
  when: string;
  command: string;
  facts: Fact[];
  problems: Fact[];
  unsure: string[];
  note?: string;
};

// Names and commands come from the package, so they could carry codes that rewrite the terminal.
export const clean = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, " ");
export const short = (text: string) => {
  const line = clean(text).replace(/\s+/g, " ").trim();
  return line.length > 120 ? line.slice(0, 117) + "..." : line;
};
const tidy = (path: string) => clean(path).replace(home, "~");
export const count = (number: number, word: string) => `${number} ${word}${number === 1 ? "" : "s"}`;

const size = (bytes: number) => (bytes < 1000 ? count(bytes, "byte") : `${(bytes / 1000).toFixed(1)} kB`);

function placeOf({ host, port, encrypted }: Message): string {
  return host + (port === (encrypted ? 443 : 80) ? "" : `:${port}`);
}

function requestText(message: Message, request: string): string {
  const [method, path = ""] = request.split(" ");
  return `${method} ${path.startsWith("/") ? `${message.encrypted ? "https" : "http"}://${placeOf(message)}${path}` : path}`;
}

function messageFacts(message: Message): Fact[] {
  if (message.requests.length === 0) return [{ text: `sent ${size(message.size)} to ${clean(placeOf(message))}`, full: `sent data to ${placeOf(message)}` }];
  return [...new Set(message.requests)].map((request) => {
    const full = requestText(message, request);
    return { text: `sent ${size(message.size)}: ${short(full)}`, full: full.replace(/[?#].*$/s, "") };
  });
}

const plain = (text: string, full: string): Fact => ({ text, full });

function networkFacts(step: Step, events: StepEvent[]): Fact[] {
  const sentTo = new Set(step.messages.map(({ host, port }) => `${host}:${port}`));
  const contacts = events.flatMap((event) => (event.kind === "connect" ? [event.address.replace(/^[\d.]+(?=:)/, (ip) => step.names[ip] ?? ip)] : []));
  const contacted = new Set(contacts.map((address) => address.replace(/:\d+$/, "")));
  return [
    ...step.messages.flatMap(messageFacts),
    ...contacts.filter((address) => !sentTo.has(address)).map((address) => plain(`tried to contact ${clean(address)}`, `contact ${address}`)),
    ...step.lookups.filter((name) => !contacted.has(name.toLowerCase())).map((name) => plain(`looked up ${short(name)}`, `look up ${name.toLowerCase()}`)),
  ];
}

function secretFact(event: StepEvent & { kind: "secret" }): Fact {
  const action = event.opened ? "opened" : "looked for";
  return plain(`${action} ${tidy(event.path)}${event.byNpm ? " (normal for npm)" : ""}`, `${action} ${event.path} ${event.byNpm}`);
}

function eventFacts(event: StepEvent, command: string): Fact[] {
  switch (event.kind) {
    case "secret": return [secretFact(event)];
    case "write": return [plain(`wrote to ${tidy(event.path)}`, `write ${event.path}`)];
    case "run": return event.program === command ? [] : [plain(`started ${short(event.program)}`, `start ${event.program}`)];
    case "connect": return [];
  }
}

const unique = (facts: Fact[]) => [...new Map(facts.map((fact) => [fact.text + "\0" + fact.full, fact])).values()];

function analyseStep(step: Step, secrets: Secrets): StepFacts {
  const who = clean(step.package);
  const when = step.action === "install" ? "at install" : "when loaded";
  const events = readTrace(step.trace);
  const { leaks, complete } = findLeaks(step, secrets);
  const unsure: string[] = [];
  let note: string | undefined;

  if (step.loads === "nothing") note = "has no code to load";
  else if (step.loads === "parts") {
    note = "has code, but no main file to load";
    unsure.push(`${who} has code, but no main file to load, so that code was not run.`);
  } else if (step.incomplete) unsure.push(`${who} could not be fully recorded ${when}.`);
  else if (step.timedOut) note = "stopped when its time ran out";
  else if (step.exitCode !== 0) {
    note = `failed: ${short(step.output.split("\n").find((line) => /error/i.test(line)) ?? `exit code ${step.exitCode}`)}`;
    if (step.action === "load") unsure.push(`${who} could not be loaded, so its code was only partly tested.`);
  }
  if (!complete) unsure.push(`${who} sent too much data to search ${when}.`);

  return {
    package: step.package,
    action: step.action,
    when,
    command: step.command,
    facts: unique([...events.flatMap((event) => eventFacts(event, step.command)), ...networkFacts(step, events)]),
    problems: unique([
      ...events.flatMap((event) => (event.kind === "secret" && !event.byNpm ? [secretFact(event)] : [])),
      ...leaks.map(({ secret, to }) => plain(`sent the fake ${secret} to ${clean(to)}`, `sent ${secret} to ${to}`)),
    ]),
    unsure,
    note,
  };
}

export function analyse(result: BoxResult, secrets: Secrets): StepFacts[] {
  return result.steps.map((step) => analyseStep(step, secrets));
}
