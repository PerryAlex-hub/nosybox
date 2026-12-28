import { analyse, clean, short, type Fact, type StepFacts } from "./analyse.ts";
import type { Report } from "./report.ts";
import type { BoxResult, Secrets } from "./types.ts";

const nameOf = (label: string) => label.slice(0, label.lastIndexOf("@"));
const versionOf = (label: string) => label.slice(label.lastIndexOf("@") + 1);

// Random names and version numbers differ on every run or release, so they must not count as new behaviour.
export function steady(text: string, versions: string[]): string {
  let result = text;
  for (const version of versions) result = result.replaceAll(version, "<version>");
  return result
    .replace(/(\/tmp\/)[^/\s"']+/g, "$1*")
    .replace(/\b(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{20,}\b/g, "*")
    .replace(/\b\d{10,}\b/g, "*");
}

function versionsByName(result: BoxResult): Map<string, string[]> {
  const versions = new Map<string, string[]>();
  for (const label of result.packages) versions.set(nameOf(label), [...(versions.get(nameOf(label)) ?? []), versionOf(label)].sort());
  return versions;
}

function listChanges(older: BoxResult, newer: BoxResult): Record<"added" | "updated" | "removed", string[]> {
  const [before, after] = [versionsByName(older), versionsByName(newer)];
  const names = [...new Set([...before.keys(), ...after.keys()])].filter((name) => name !== nameOf(newer.target)).sort();
  const changes = { added: [] as string[], updated: [] as string[], removed: [] as string[] };
  for (const name of names) {
    const [from, to] = [before.get(name)?.join(", "), after.get(name)?.join(", ")];
    if (!from) changes.added.push(clean(`${name}@${to}`));
    else if (!to) changes.removed.push(clean(name));
    else if (from !== to) changes.updated.push(clean(`${name} ${from} -> ${to}`));
  }
  return changes;
}

export function compareVersions(older: BoxResult, newer: BoxResult, secrets: Secrets): Report {
  const [before, after] = [analyse(older, secrets), analyse(newer, secrets)];
  const keyFor = (result: BoxResult) => {
    const versions = result.packages.map(versionOf);
    return (step: StepFacts, fact: Fact) => `${nameOf(step.package)} ${step.action} ${steady(fact.full, versions)}`;
  };
  const [oldKey, newKey] = [keyFor(older), keyFor(newer)];
  const scriptFacts = (step: StepFacts): Fact[] =>
    step.action === "install" ? [{ text: `runs an install script: ${short(step.command)}`, full: `script ${step.command}` }] : [];

  const allKeys = (steps: StepFacts[], key: typeof oldKey) =>
    new Set(steps.flatMap((step) => [...scriptFacts(step), ...step.facts, ...step.problems].map((fact) => key(step, fact))));
  const [known, current] = [allKeys(before, oldKey), allKeys(after, newKey)];
  const isNew = (step: StepFacts, fact: Fact) => !known.has(newKey(step, fact));
  const sentence = (step: StepFacts, { text }: Fact) => `${clean(step.package)} ${text}${text.startsWith("runs an") ? "" : ` ${step.when}`}`;

  const packages = listChanges(older, newer);
  const fresh = [...new Set(after.flatMap((step) => [...scriptFacts(step), ...step.facts].filter((fact) => isNew(step, fact)).map((fact) => sentence(step, fact))))];
  const gone = [...known].filter((key) => !current.has(key)).length;
  const problems = after.flatMap((step) => step.problems.map((fact) => `${sentence(step, fact)}. ${isNew(step, fact) ? "The old version didn't." : "The old version did too."}`));
  const unsure = [...before, ...after].flatMap((step) => step.unsure);

  const lines = [`${clean(older.target)} -> ${clean(newer.target)}`, ""];
  if (packages.added.length > 0) lines.push(`Added packages: ${packages.added.join(", ")}`, "");
  for (const [title, items] of [["Updated", packages.updated], ["Removed", packages.removed]] as const) {
    if (items.length > 0) lines.push(`${title} packages: ${items.slice(0, 10).join(", ")}${items.length > 10 ? `, and ${items.length - 10} more` : ""}`, "");
  }
  lines.push("New behaviour", ...(fresh.length > 0 ? fresh.map((item) => `  - ${item}`) : ["  none"]), "");
  if (gone > 0) lines.push(`${gone} old ${gone === 1 ? "behaviour is" : "behaviours are"} gone.`, "");

  if (problems.length > 0) lines.push("FAIL", ...problems.map((problem) => `  - ${problem}`));
  else if (unsure.length > 0) lines.push("NOT SURE", ...unsure.map((reason) => `  - ${reason}`));
  else if (fresh.length > 0) lines.push("CHANGED", "  The new version does things the old one didn't. Check that they make sense.");
  else lines.push("SAME", "  Nothing new was seen. That doesn't prove it is safe.");
  return { text: lines.join("\n"), verdict: problems.length > 0 ? "fail" : unsure.length > 0 ? "unknown" : fresh.length > 0 ? "changed" : "pass" };
}
