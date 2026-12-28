import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { createBait } from "./bait.ts";
import type { BoxResult, Job, Secrets } from "./types.ts";

export type Options = { seconds: number; memory: string; cpus: string; registry?: string };

const maxOutput = 400 * 1024 * 1024;
const unpackAndRun = `
let text = "";
for await (const part of process.stdin) text += part;
const { mkdirSync, writeFileSync } = await import("node:fs");
mkdirSync("/nosybox", { mode: 0o700 });
for (const [name, content] of Object.entries(JSON.parse(text))) writeFileSync("/nosybox/" + name, content);
await import("/nosybox/runner.js");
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

export async function runInBox(spec: string, options: Options, say: (message: string) => void): Promise<{ result: BoxResult; secrets: Secrets }> {
  await docker(["version", "--format", "{{.Server.Version}}"]);
  const image = await getImage(say);
  const id = `nosybox-${randomBytes(6).toString("hex")}`;
  const limits = ["--rm", "--init", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "512",
    "--memory", options.memory, "--memory-swap", options.memory, "--cpus", options.cpus, "--log-driver", "none", "-v", `${id}:/work`];

  const clean = async () => {
    await docker(["rm", "-f", id]).catch(() => {});
    await docker(["volume", "rm", "-f", id]).catch(() => {});
  };
  const stop = () => void clean().finally(() => process.exit(2));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    const isFile = spec.endsWith(".tgz");
    if (isFile) {
      await docker(["run", ...limits, "-i", "--name", id, "--network", "none", "--user", "node", image, "sh", "-c", "cat > /work/package.tgz"], { file: spec });
    }

    say(`Downloading ${spec} without running it.`);
    const install = ["npm", "install", "--prefix", "/work/app", "--ignore-scripts", "--allow-git=none", "--no-audit", "--no-fund", "--no-update-notifier", "--loglevel=error"];
    if (options.registry) install.push("--registry", options.registry);
    await docker(["run", ...limits, "--name", id, "--user", "node", "--workdir", "/work", image, ...install, "--", isFile ? "/work/package.tgz" : spec]);

    say("Running it in a sealed box with fake secrets and a fake internet.");
    const { secrets, ...bait } = createBait();
    const job: Job = { ...bait, seconds: options.seconds };
    const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
    const files = { "package.json": '{"type":"module"}', "job.json": JSON.stringify(job), "runner.js": read("runner.js"), "internet.js": read("internet.js") };
    const powers = ["CHOWN", "DAC_OVERRIDE", "FOWNER", "KILL", "NET_ADMIN", "NET_BIND_SERVICE", "SETGID", "SETUID", "SYS_PTRACE"].flatMap((name) => ["--cap-add", name]);
    const output = await docker(["run", ...limits, ...powers, "-i", "--name", id, "--network", "none", "--hostname", "dev-laptop",
      image, "node", "--input-type=module", "-e", unpackAndRun], { text: JSON.stringify(files) });
    return { result: JSON.parse(output), secrets };
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await clean();
  }
}
