import { spawn, spawnSync } from "node:child_process";
import { chmodSync, chownSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { certificateFile, startInternet, startRecording, takeRecording } from "./internet.ts";
import { listPackages, type LockedPackage } from "./lockfile.ts";
import type { BoxResult, Job, Step } from "./types.ts";

const job: Job = JSON.parse(readFileSync("/nosybox/job.json", "utf8"));
const app = "/work/app";
const user = 1000;
const maxTrace = 100 * 1024 * 1024;
const calls = [
  "execve", "execveat", "?fork", "?vfork", "clone", "?clone3",
  "?open", "openat", "?openat2", "?creat",
  "connect", "sendto", "sendmsg", "sendmmsg",
].join(",");

type Manifest = {
  scripts?: Record<string, string>;
  bin?: unknown;
  directories?: { bin?: string };
};
type Package = LockedPackage & { path: string; parent: string; manifest: Manifest };

function findPackages(): { target: string; packages: Package[]; missing: string[] } {
  const lockfile = JSON.parse(readFileSync(join(app, "package-lock.json"), "utf8"));
  const listed = listPackages(lockfile).filter(({ folder }) => !job.only || job.only.includes(folder));
  const installed = listed.filter(({ folder }) => existsSync(join(app, folder, "package.json")));
  const depth = ({ folder }: LockedPackage) => folder.split("node_modules/").length;
  return {
    target: Object.keys(lockfile.packages[""].dependencies ?? {})[0] ?? "",
    packages: installed.sort((first, second) => depth(second) - depth(first)).map((item) => ({
      ...item,
      path: join(app, item.folder),
      parent: join(app, item.folder.slice(0, item.folder.lastIndexOf("node_modules/"))),
      manifest: JSON.parse(readFileSync(join(app, item.folder, "package.json"), "utf8")),
    })),
    missing: listed.filter((item) => !installed.includes(item)).map(({ folder }) => folder),
  };
}

function placeBait() {
  // Root owns the bait and the folder is sticky, so a package can't move a file aside and read it unseen.
  chownSync(job.home, 0, user);
  chmodSync(job.home, 0o1770);
  for (const [name, content] of Object.entries(job.files)) {
    const path = join(job.home, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, { mode: 0o644 });
  }
}

function stopPackageProcesses() {
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      if (statSync(`/proc/${pid}`).uid === user || readFileSync(`/proc/${pid}/status`, "utf8").includes(`\nUid:\t${user}\t`)) {
        process.kill(Number(pid), "SIGKILL");
      }
    } catch {}
  }
}

function runStep(info: Pick<Step, "package" | "action" | "command" | "loads">, folder: string, argv: string[], extraEnv: Record<string, string>): Promise<Step> {
  const tracePath = `/trace/${process.hrtime.bigint()}`;
  startRecording();
  const startedAt = Date.now();
  const child = spawn("strace", ["-f", "-qq", "-ttt", "-y", "-s", "4096", "-u", "node", "-e", `trace=${calls}`, "-e", "signal=none", "-o", tracePath, ...argv], {
    cwd: folder,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      HOME: job.home,
      USER: "node",
      PATH: `${join(folder, "node_modules/.bin")}:${app}/node_modules/.bin:/usr/local/bin:/usr/bin:/bin`,
      INIT_CWD: app,
      npm_config_user_agent: `npm/11.0.0 node/${process.version} linux ${process.arch} workspaces/false`,
      NODE_EXTRA_CA_CERTS: certificateFile,
      ...job.env,
      ...extraEnv,
    },
  });

  let output = "";
  let timedOut = false;
  let incomplete = false;
  const keep = (data: Buffer) => { output = (output + data.toString()).slice(-4000); };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);

  const deadline = Date.now() + job.seconds * 1000;
  const watch = setInterval(() => {
    if (Date.now() > deadline) timedOut = true;
    if (existsSync(tracePath) && statSync(tracePath).size > maxTrace) incomplete = true;
    if (timedOut || incomplete) stopPackageProcesses();
  }, 200);

  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (exitCode) => {
      clearInterval(watch);
      const trace = existsSync(tracePath) && !incomplete ? readFileSync(tracePath, "utf8") : "";
      if (!/execve\(.* = 0$/m.test(trace)) incomplete = true;
      const { tooMuch, ...recording } = takeRecording();
      resolve({ ...info, exitCode, timedOut, incomplete: incomplete || tooMuch, output, trace, startedAt, endedAt: Date.now(), ...recording });
    });
  });
}

function installCommands({ path, manifest }: Package): [string, string][] {
  const scripts = { ...manifest.scripts };
  if (!scripts.install && !scripts.preinstall && existsSync(join(path, "binding.gyp"))) {
    scripts.install = "node-gyp rebuild";
  }
  return ["preinstall", "install", "postinstall"].flatMap((name): [string, string][] => (scripts[name] ? [[name, scripts[name]]] : []));
}

// Finding the entry file runs none of the package's code, so the answer can't be faked.
function loadCommand({ folder, parent }: Package): string | undefined {
  const name = JSON.stringify(folder.slice(folder.lastIndexOf("node_modules/") + "node_modules/".length));
  const ways = [
    [`(await import("node:fs")).accessSync(new URL(import.meta.resolve(${name})))`, `await import(${name})`],
    [`(await import("node:module")).createRequire(process.cwd() + "/").resolve(${name})`,
      `(await import("node:module")).createRequire(process.cwd() + "/")(${name})`],
  ] as const;
  return ways.find(([check]) => spawnSync("node", ["--input-type=module", "-e", check], { cwd: parent, uid: user, gid: user, env: { PATH: process.env.PATH } }).status === 0)?.[1];
}

mkdirSync("/trace", { mode: 0o700 });
placeBait();
await startInternet();
chmodSync("/nosybox", 0o711);
chmodSync("/nosybox/job.json", 0o600);

const { target, packages, missing } = findPackages();
const main = packages.find(({ folder }) => folder === `node_modules/${target}`);
const ordered = job.only || !main ? packages : [...packages.filter((item) => item !== main), main];
const loading = (job.only ? ordered : ordered.slice(-1)).map((item) => ({ item, command: loadCommand(item) }));

const steps: Step[] = [];
for (const item of ordered) {
  for (const [event, command] of installCommands(item)) {
    steps.push(await runStep({ package: item.label, action: "install", command, loads: "code" }, item.path, ["sh", "-c", command], {
      npm_lifecycle_event: event,
      npm_lifecycle_script: command,
      npm_package_name: item.name,
      npm_package_version: item.entry.version ?? "",
      npm_command: "install",
    }));
  }
}
for (const { item, command } of loading) {
  const info = { package: item.label, action: "load", command: command ?? "" } as const;
  if (command) steps.push(await runStep({ ...info, loads: "code" }, item.parent, ["node", "--input-type=module", "-e", command], {}));
  else {
    const hasCode = readdirSync(item.path, { recursive: true }).some((file) => !String(file).startsWith("node_modules/") && /\.([cm]?js|node|wasm)$/.test(String(file)));
    const loads = hasCode || item.manifest.bin || item.manifest.directories?.bin ? "parts" : "nothing";
    steps.push({ ...info, loads, exitCode: 0, timedOut: false, incomplete: false, output: "", trace: "", startedAt: 0, endedAt: 0, lookups: [], names: {}, messages: [] });
  }
}

const result: BoxResult = { target: main?.label ?? "", packages: packages.map(({ label }) => label), missing, steps };
process.stdout.write(JSON.stringify(result), () => process.exit(0));
