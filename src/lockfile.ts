import type { BoxResult } from "./types.ts";

type Entry = {
  name?: string;
  version?: string;
  resolved?: string;
  integrity?: string;
  link?: boolean;
  os?: string[];
  cpu?: string[];
  libc?: string[];
  [field: string]: unknown;
};
export type Lockfile = { text: string; packages: Record<string, Entry>; overrides?: unknown };
export type LockedPackage = { folder: string; name: string; label: string; entry: Entry };
export type LockChanges = { before: LockedPackage[]; after: LockedPackage[]; altered: string[] };

export const emptyLockfile: Lockfile = { text: "", packages: {} };

export function readLockfile(text: string, manifest?: string): Lockfile {
  const { packages } = JSON.parse(text) as { packages?: Record<string, Entry> };
  if (!packages) throw new Error("This lockfile is too old. Update it with npm 7 or newer.");
  return { text, packages, overrides: manifest === undefined ? undefined : JSON.parse(manifest).overrides };
}

export function listPackages({ packages }: Pick<Lockfile, "packages">): LockedPackage[] {
  return Object.entries(packages).flatMap(([folder, entry]) => {
    if (!folder.includes("node_modules/") || entry.link) return [];
    const name = entry.name ?? folder.slice(folder.lastIndexOf("node_modules/") + "node_modules/".length);
    return [{ folder, name, label: `${name}@${entry.version}`, entry }];
  });
}

const onePerLabel = (packages: LockedPackage[]) => [...new Map(packages.map((item) => [item.label, item])).values()];

function hasOtherContents(first: Entry, second: Entry): boolean {
  if (!first.integrity || !second.integrity) return first.resolved !== second.resolved;
  const hashes = first.integrity.split(" ");
  const sameKind = second.integrity.split(" ").filter((hash) => hashes.some((other) => other.split("-")[0] === hash.split("-")[0]));
  return sameKind.length > 0 && !sameKind.some((hash) => hashes.includes(hash));
}

export function findChanges(older: Lockfile, newer: Lockfile): LockChanges {
  const [before, after] = [listPackages(older), listPackages(newer)];
  const known = new Map(before.map((item) => [item.label, item.entry]));
  const altered = after.filter(({ label, entry }) => known.has(label) && hasOtherContents(known.get(label)!, entry));
  const changed = after.filter((item) => !known.has(item.label) || altered.includes(item));
  const names = new Set(changed.map(({ name }) => name));
  return {
    before: onePerLabel(before.filter(({ name }) => names.has(name))),
    after: onePerLabel(changed),
    altered: [...new Set(altered.map(({ label }) => label))],
  };
}

export function rebuildProject(lockfile: Lockfile): Record<string, string> {
  const files: Record<string, string> = { "package-lock.json": lockfile.text };
  for (const [folder, entry] of Object.entries(lockfile.packages)) {
    if (folder.includes("node_modules/") || folder.split("/").includes("..") || folder.startsWith("/")) continue;
    const manifest = folder === "" && lockfile.overrides ? { ...entry, overrides: lockfile.overrides } : entry;
    files[folder === "" ? "package.json" : `${folder}/package.json`] = JSON.stringify(manifest);
  }
  return files;
}

export const nothingRan = (lockfile: Lockfile): BoxResult => ({
  target: "",
  packages: listPackages(lockfile).map(({ label }) => label),
  missing: [],
  steps: [],
});
