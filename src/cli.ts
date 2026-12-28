#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { createBait } from "./bait.ts";
import { compareVersions } from "./compare.ts";
import { findVersions, isPackageName, prepareBox, runInBox } from "./docker.ts";
import { readLockfile, type Lockfile } from "./lockfile.ts";
import { compareLockfiles } from "./project.ts";
import { renderPage } from "./page.ts";
import { makeReport, plainReport, toMarkdown, type Report } from "./report.ts";

const help = `See what an npm package really does before you trust it.

Usage:
  nosybox <package>          such as nosybox left-pad or nosybox left-pad@1.3.0
  nosybox <file.tgz>         a package file made by npm pack
  nosybox compare <package>  compare the newest version with the one before it
  nosybox compare <old> <new>
                             two versions, two .tgz files, or two package-lock.json files

Options:
  --timeout <seconds>  time for each install script and for loading (default 20)
  --memory <size>      memory limit for the box (default 1g)
  --cpus <number>      CPU limit for the box (default 2)
  --registry <url>     download from another npm registry
  --report <file>      also save a page that plays the test back
  --summary <file>     also write the report to this file as Markdown
  --help               show this help

Exit codes: 0 passed, 1 touched or sent a fake secret, 2 could not tell,
            3 the new version does something the old one didn't.`;

const isLockfile = (path: string) => basename(path).endsWith(".json");

function openLockfile(path: string): Lockfile {
  const manifest = join(dirname(path), "package.json");
  return readLockfile(readFileSync(path, "utf8"), existsSync(manifest) ? readFileSync(manifest, "utf8") : undefined);
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      timeout: { type: "string", default: "20" },
      memory: { type: "string", default: "1g" },
      cpus: { type: "string", default: "2" },
      registry: { type: "string" },
      report: { type: "string" },
      summary: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(help);
    return 0;
  }
  const comparing = positionals[0] === "compare" && positionals.length > 1;
  const specs = comparing ? positionals.slice(1) : positionals;
  if (specs.length === 0 || specs.length > (comparing ? 2 : 1)) throw new Error("Give one package to check, such as: nosybox left-pad");
  const lockfiles = comparing && specs.length === 2 && specs.every(isLockfile);
  const wrong = lockfiles ? undefined : specs.find((spec) => !spec.endsWith(".tgz") && !isPackageName(spec));
  if (wrong !== undefined) throw new Error(`"${wrong}" is not a package name or a .tgz file.`);
  if (comparing && specs.length === 1 && specs[0]!.endsWith(".tgz")) throw new Error("Give the old version too: nosybox compare <old> <new>");
  const seconds = Number(values.timeout);
  if (!(seconds > 0)) throw new Error("--timeout must be a number of seconds.");

  const options = { seconds, memory: values.memory, cpus: values.cpus, registry: values.registry };
  const say = (message: string) => console.error(message);
  const bait = createBait();
  let report: Report;
  if (lockfiles) {
    const [older, newer] = specs.map(openLockfile) as [Lockfile, Lockfile];
    report = await compareLockfiles(older, newer, options, bait, say) ?? plainReport("No packages were added or updated.", "pass");
  } else if (comparing) {
    const box = await prepareBox(options, say);
    const [older, newer] = specs.length === 2 ? specs as [string, string] : Object.values(await findVersions(box, specs[0]!)) as [string, string];
    const [before, after] = await Promise.all([runInBox(box, older, bait), runInBox(box, newer, bait)]);
    report = compareVersions(before, after, bait.secrets);
  } else {
    const box = await prepareBox(options, say);
    report = makeReport(await runInBox(box, specs[0]!, bait), bait.secrets);
  }
  console.log(`\n${report.text}`);
  if (values.report) writeFileSync(values.report, renderPage(report));
  if (values.summary) writeFileSync(values.summary, toMarkdown(report));
  return { pass: 0, fail: 1, unknown: 2, changed: 3 }[report.verdict];
}

main().then(
  (code) => { process.exitCode = code; },
  (error: Error) => {
    console.error(`nosybox: ${error.message}`);
    process.exitCode = 2;
  },
);
