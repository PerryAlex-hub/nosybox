#!/usr/bin/env node
import { parseArgs } from "node:util";
import { isPackageName, runInBox } from "./docker.ts";
import { makeReport } from "./report.ts";

const help = `See what an npm package really does before you trust it.

Usage:
  nosybox <package>          such as nosybox left-pad or nosybox left-pad@1.3.0
  nosybox <file.tgz>         a package file made by npm pack

Options:
  --timeout <seconds>  time for each install script and for loading (default 20)
  --memory <size>      memory limit for the box (default 1g)
  --cpus <number>      CPU limit for the box (default 2)
  --registry <url>     download from another npm registry
  --help               show this help

Exit codes: 0 passed, 1 touched or sent a fake secret, 2 could not tell.`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      timeout: { type: "string", default: "20" },
      memory: { type: "string", default: "1g" },
      cpus: { type: "string", default: "2" },
      registry: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(help);
    return 0;
  }
  const spec = positionals[0];
  if (!spec || positionals.length > 1) throw new Error("Give one package to check, such as: nosybox left-pad");
  if (!spec.endsWith(".tgz") && !isPackageName(spec)) throw new Error(`"${spec}" is not a package name or a .tgz file.`);
  const seconds = Number(values.timeout);
  if (!(seconds > 0)) throw new Error("--timeout must be a number of seconds.");

  const { result, secrets } = await runInBox(spec, { seconds, memory: values.memory, cpus: values.cpus, registry: values.registry }, (message) => console.error(message));
  const report = makeReport(result, secrets);
  console.log(`\n${report.text}`);
  return { pass: 0, fail: 1, unknown: 2 }[report.verdict];
}

main().then(
  (code) => { process.exitCode = code; },
  (error: Error) => {
    console.error(`nosybox: ${error.message}`);
    process.exitCode = 2;
  },
);
