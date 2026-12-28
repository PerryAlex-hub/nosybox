import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import type { createBait } from "./bait.ts";
import { rebuildProject, type Lockfile } from "./lockfile.ts";
import type { BoxResult, Job } from "./types.ts";

export type Options = { seconds: number; memory: string; cpus: string; registry?: string };

const maxOutput = 400 * 1024 * 1024;
const unpack = `
let text = "";
for await (const part of process.stdin) text += part;
const { mkdirSync, writeFileSync } = await import("node:fs");
const { dirname } = await import("node:path");
const folder = process.argv[1];
mkdirSync(folder, { mode: 0o700, recursive: true });
for (const [name, content] of Object.entries(JSON.parse(text))) {
  mkdirSync(dirname(folder + "/" + name), { recursive: true });
  writeFileSync(folder + "/" + name, content);
}
`;

function docker(args: string[], input?: { file: string } | { text: string }): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { stdio: [input ? "pipe" : "ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let size = 0;
    let errors = "";
    child.stdout!.on("data", (data: Buffer) => {
      size += data.length;
      if (size > maxOutput) child.kill();
      else chunks.push(data);
    });
    child.stderr!.on("data", (data: Buffer) => { errors = (errors + data).slice(-4000); });
    child.on("error", (error: NodeJS.ErrnoException) =>
      reject(error.code === "ENOENT" ? new Error("Docker is not installed. Get it from https://docs.docker.com/get-started/get-docker/") : error));
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(chunks).toString());
      else reject(new Error(errors.trim() || `docker ${args[0]} stopped with code ${code}`));
    });
    if (child.stdin) {
      child.stdin.on("error", () => {});
      if (input && "file" in input) createReadStream(input.file).on("error", reject).pipe(child.stdin);
      else if (input) child.stdin.end(input.text);
    }
  });
}

async function getImage(say: (message: string) => void): Promise<string> {
  if (process.env.NOSYBOX_IMAGE) return process.env.NOSYBOX_IMAGE;
  const dockerfile = readFileSync(new URL("../box/Dockerfile", import.meta.url), "utf8");
  const image = `nosybox:${createHash("sha256").update(dockerfile).digest("hex").slice(0, 12)}`;
  try {
    await docker(["image", "inspect", "--format", "ok", image]);
  } catch {
    say("Building the box. This happens once.");
    await docker(["build", "-q", "-t", image, "-"], { text: dockerfile });
  }
  return image;
}

export function isPackageName(text: string): boolean {
  return /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*(@[a-z0-9.^~<>=*+-]+)?$/i.test(text);
}

export type Box = { image: string; options: Options; say: (message: string) => void };

const running = new Set<string>();

async function remove(id: string) {
  await docker(["rm", "-f", id]).catch(() => {});
  await docker(["volume", "rm", "-f", id]).catch(() => {});
  running.delete(id);
}

export async function prepareBox(options: Options, say: (message: string) => void): Promise<Box> {
  await docker(["version", "--format", "{{.Server.Version}}"]);
  const stop = () => void Promise.all([...running].map(remove)).finally(() => process.exit(2));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return { image: await getImage(say), options, say };
}

function limitsFor(id: string, { memory, cpus }: Options): string[] {
  return ["--rm", "--init", "--name", id, "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "512",
    "--memory", memory, "--memory-swap", memory, "--cpus", cpus, "--log-driver", "none"];
}

export function pickPrevious(versions: string[], newest: string): string | undefined {
  const parts = (version: string) => /^(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);
  const order = (first: number[], second: number[]) => first[0]! - second[0]! || first[1]! - second[1]! || first[2]! - second[2]!;
  const limit = parts(newest.replace(/[-+].*$/, ""));
  if (!limit) return undefined;
  return versions
    .flatMap((version) => { const numbers = parts(version); return numbers && order(numbers, limit) < 0 ? [{ version, numbers }] : []; })
    .sort((first, second) => order(second.numbers, first.numbers))[0]?.version;
}

export async function findVersions({ image, options }: Box, spec: string): Promise<{ older: string; newer: string }> {
  const at = spec.indexOf("@", 1);
  const name = at < 0 ? spec : spec.slice(0, at);
  const wanted = at < 0 ? "latest" : spec.slice(at + 1);
  const id = `nosybox-${randomBytes(6).toString("hex")}`;
  running.add(id);
  try {
    const registry = options.registry ? ["--registry", options.registry] : [];
    const output = await docker(["run", ...limitsFor(id, options), "--user", "node", image, "npm", "view", name, "versions", "dist-tags", "--json", "--no-update-notifier", ...registry]);
    const found: { versions: string | string[]; "dist-tags": Record<string, string> } = JSON.parse(output);
    const versions = [found.versions].flat();
    const newer = found["dist-tags"][wanted] ?? wanted;
    if (!versions.includes(newer)) throw new Error(`${name} has no version "${wanted}".`);
    const older = pickPrevious(versions, newer);
    if (!older) throw new Error(`${name}@${newer} has no earlier version. Give two versions to compare.`);
    return { older: `${name}@${older}`, newer: `${name}@${newer}` };
  } finally {
    await remove(id);
  }
}

export async function runInBox({ image, options, say }: Box, what: string | { lockfile: Lockfile; only: string[] }, bait: ReturnType<typeof createBait>): Promise<BoxResult> {
  const title = typeof what === "string" ? what : `${what.only.length} package${what.only.length === 1 ? "" : "s"} from the lockfile`;
  const id = `nosybox-${randomBytes(6).toString("hex")}`;
  const limits = [...limitsFor(id, options), "-v", `${id}:/work`];
  running.add(id);
  try {
    const locked = typeof what !== "string";
    const isFile = !locked && what.endsWith(".tgz");
    const prepare = [...limits, "-i", "--network", "none", "--user", "node", image];
    if (isFile) await docker(["run", ...prepare, "sh", "-c", "cat > /work/package.tgz"], { file: what });
    if (locked) await docker(["run", ...prepare, "node", "--input-type=module", "-e", unpack, "/work/app"], { text: JSON.stringify(rebuildProject(what.lockfile)) });

    say(`Downloading ${title} without running anything.`);
    const flags = ["--prefix", "/work/app", "--ignore-scripts", "--allow-git=none", "--no-audit", "--no-fund", "--no-update-notifier", "--loglevel=error"];
    if (options.registry) flags.push("--registry", options.registry);
    const install = locked ? ["ci", ...flags] : ["install", ...flags, "--", isFile ? "/work/package.tgz" : what];
    await docker(["run", ...limits, "--user", "node", "--workdir", "/work", image, "npm", ...install]);

    say(`Running ${title} in a sealed box with fake secrets and a fake internet.`);
    const job: Job = { home: bait.home, files: bait.files, env: bait.env, seconds: options.seconds, only: locked ? what.only : undefined };
    const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
    const files = {
      "package.json": '{"type":"module"}',
      "job.json": JSON.stringify(job),
      ...Object.fromEntries(["runner.js", "internet.js", "lockfile.js"].map((name) => [name, read(name)])),
    };
    const powers = ["CHOWN", "DAC_OVERRIDE", "FOWNER", "KILL", "NET_ADMIN", "NET_BIND_SERVICE", "SETGID", "SETUID", "SYS_PTRACE"].flatMap((name) => ["--cap-add", name]);
    const output = await docker(["run", ...limits, ...powers, "-i", "--network", "none", "--hostname", "dev-laptop",
      image, "node", "--input-type=module", "-e", `${unpack}\nawait import("/nosybox/runner.js");`, "/nosybox"], { text: JSON.stringify(files) });
    return JSON.parse(output);
  } finally {
    await remove(id);
  }
}
