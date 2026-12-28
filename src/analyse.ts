import { home } from "./bait.ts";
import { findLeaks } from "./leaks.ts";
import { readTrace } from "./trace.ts";
import type { BoxResult, Message, Secrets, Step, StepEvent } from "./types.ts";

export type Fact = {
  text: string;
  full: string;
  at: number;
  kind: "secret" | "write" | "run" | "send" | "contact" | "lookup" | "leak" | "script";
  target?: string;
  detail?: string;
  bad?: boolean;
  fresh?: boolean;
};
export type StepFacts = {
  package: string;
  action: Step["action"];
  when: string;
  command: string;
  facts: Fact[];
  problems: Fact[];
  unsure: string[];
  note?: string;
  startedAt: number;
  endedAt: number;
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

function previewOf(message: Message): string {
  const text = Buffer.from(message.data.slice(0, 8000), "base64").toString();
  return text.replace(/[^\P{C}\n]/gu, (character) => (character === "\r" ? "" : "·")).slice(0, 4000);
}

function messageFacts(message: Message, leakingHosts: Set<string>): Fact[] {
  const shared = { at: message.at, kind: "send", target: clean(message.host), detail: previewOf(message), bad: leakingHosts.has(message.host) } as const;
  if (message.requests.length === 0) return [{ ...shared, text: `sent ${size(message.size)} to ${clean(placeOf(message))}`, full: `sent data to ${placeOf(message)}` }];
  return [...new Set(message.requests)].map((request) => {
    const full = requestText(message, request);
    return { ...shared, text: `sent ${size(message.size)}: ${short(full)}`, full: full.replace(/[?#].*$/s, "") };
  });
}

function networkFacts(step: Step, events: StepEvent[], leakingHosts: Set<string>): Fact[] {
  const sentTo = new Set(step.messages.map(({ host, port }) => `${host}:${port}`));
  const contacts = events.flatMap((event) => (event.kind === "connect" ? [{ at: event.at, address: event.address.replace(/^[\d.]+(?=:)/, (ip) => step.names[ip] ?? ip) }] : []));
  const contacted = new Set(contacts.map(({ address }) => address.replace(/:\d+$/, "")));
  return [
    ...step.messages.flatMap((message) => messageFacts(message, leakingHosts)),
    ...contacts.filter(({ address }) => !sentTo.has(address)).map(({ at, address }): Fact =>
      ({ at, kind: "contact", target: clean(address.replace(/:\d+$/, "")), text: `tried to contact ${clean(address)}`, full: `contact ${address}` })),
    ...step.lookups.filter(({ name }) => !contacted.has(name.toLowerCase())).map(({ name, at }): Fact => {
      const parent = name.toLowerCase().split(".").slice(-2).join(".");
      return { at, kind: "lookup", target: clean(parent), text: `looked up ${short(name)}`, full: `look up ${name.toLowerCase()}`, bad: leakingHosts.has(parent) };
    }),
  ];
}

function secretFact(event: StepEvent & { kind: "secret" }): Fact {
  const action = event.opened ? "opened" : "looked for";
  return {
    at: event.at, kind: "secret", target: tidy(event.path), bad: !event.byNpm, detail: `Opened by: ${clean(event.program)}`,
    text: `${action} ${tidy(event.path)}${event.byNpm ? " (normal for npm)" : ""}`, full: `${action} ${event.path} ${event.byNpm}`,
  };
}

function eventFacts(event: StepEvent, command: string): Fact[] {
  switch (event.kind) {
    case "secret": return [secretFact(event)];
    case "write": return [{ at: event.at, kind: "write", target: tidy(event.path), text: `wrote to ${tidy(event.path)}`, full: `write ${event.path}` }];
    case "run": return event.program === command ? [] : [{ at: event.at, kind: "run", detail: short(event.program) === event.program ? undefined : clean(event.program), text: `started ${short(event.program)}`, full: `start ${event.program}` }];
    case "connect": return [];
  }
}

function unique(facts: Fact[]): Fact[] {
  const seen = new Map<string, Fact>();
  for (const fact of facts) {
    const key = fact.text + "\0" + fact.full;
    if (!seen.has(key)) seen.set(key, fact);
  }
  return [...seen.values()];
}

function analyseStep(step: Step, secrets: Secrets): StepFacts {
  const who = clean(step.package);
  const when = step.action === "install" ? "at install" : "when loaded";
  const events = readTrace(step.trace);
  const { leaks, complete } = findLeaks(step, secrets);
  const leakingHosts = new Set(leaks.map(({ host }) => host));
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
    facts: unique([...events.flatMap((event) => eventFacts(event, step.command)), ...networkFacts(step, events, leakingHosts)]).sort((first, second) => first.at - second.at),
    problems: unique([
      ...events.flatMap((event) => (event.kind === "secret" && !event.byNpm ? [secretFact(event)] : [])),
      ...leaks.map(({ secret, to }) => ({ at: step.endedAt, kind: "leak" as const, text: `sent the fake ${secret} to ${clean(to)}`, full: `sent ${secret} to ${to}` })),
    ]),
    unsure,
    note,
    startedAt: step.startedAt,
    endedAt: step.endedAt,
  };
}

export function analyse(result: BoxResult, secrets: Secrets): StepFacts[] {
  return result.steps.map((step) => analyseStep(step, secrets));
}
