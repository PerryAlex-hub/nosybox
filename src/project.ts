import type { createBait } from "./bait.ts";
import { compareVersions } from "./compare.ts";
import { prepareBox, runInBox, type Options } from "./docker.ts";
import { findChanges, listPackages, nothingRan, type LockedPackage, type Lockfile } from "./lockfile.ts";
import type { Report } from "./report.ts";

export async function compareLockfiles(older: Lockfile, newer: Lockfile, options: Options, bait: ReturnType<typeof createBait>, say: (message: string) => void): Promise<Report | undefined> {
  const { before, after, altered } = findChanges(older, newer);
  if (after.length === 0) return undefined;
  const box = await prepareBox(options, say);
  const run = async (lockfile: Lockfile, packages: LockedPackage[]) => ({
    ...(packages.length > 0 ? await runInBox(box, { lockfile, only: packages.map(({ folder }) => folder) }, bait) : nothingRan(lockfile)),
    target: "",
    packages: listPackages(lockfile).map(({ label }) => label),
  });
  const [first, second] = await Promise.all([run(older, before), run(newer, after)]);
  const missing = after.filter(({ folder }) => second.missing.includes(folder));
  const forOthers = ({ entry }: LockedPackage) => Boolean(entry.os ?? entry.cpu ?? entry.libc);
  return compareVersions(first, second, bait.secrets, {
    altered,
    otherSystems: missing.filter(forOthers).map(({ label }) => label),
    notInstalled: missing.filter((item) => !forOthers(item)).map(({ label }) => label),
  });
}
