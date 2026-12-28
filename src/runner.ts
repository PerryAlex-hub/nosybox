import { spawn } from "node:child_process";
import { chmodSync, chownSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { certificateFile, startInternet, startRecording, takeRecording } from "./internet.ts";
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
  name?: string;
  version?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
};
type Package = { folder: string; manifest: Manifest };

function readManifest(folder: string): Manifest {
  return JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
}

function findPackages(folder: string): Package[] {
  const modules = join(folder, "node_modules");
  if (!existsSync(modules)) return [];
  const names = readdirSync(modules).filter((name) => !name.startsWith(".")).flatMap((name) =>
    name.startsWith("@") ? readdirSync(join(modules, name)).map((child) => join(name, child)) : [name],
  );
  return names.map((name) => join(modules, name)).flatMap((path) => [
    ...findPackages(path),
    ...(existsSync(join(path, "package.json")) ? [{ folder: path, manifest: readManifest(path) }] : []),
  ]);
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

function runStep(info: Pick<Step, "package" | "action" | "command">, folder: string, argv: string[], extraEnv: Record<string, string>): Promise<Step> {
  const tracePath = `/trace/${process.hrtime.bigint()}`;
  startRecording();
  const child = spawn("strace", ["-f", "-qq", "-y", "-s", "4096", "-u", "node", "-e", `trace=${calls}`, "-e", "signal=none", "-o", tracePath, ...argv], {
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
      resolve({ ...info, exitCode, timedOut, incomplete: incomplete || tooMuch, output, trace, ...recording });
    });
  });
}

function installCommands({ folder, manifest }: Package): [string, string][] {
  const scripts = { ...manifest.scripts };
  if (!scripts.install && !scripts.preinstall && existsSync(join(folder, "binding.gyp"))) {
    scripts.install = "node-gyp rebuild";
  }
  return ["preinstall", "install", "postinstall"].flatMap((name): [string, string][] => (scripts[name] ? [[name, scripts[name]]] : []));
}

mkdirSync("/trace", { mode: 0o700 });
placeBait();
await startInternet();
chmodSync("/nosybox", 0o711);
chmodSync("/nosybox/job.json", 0o600);

const target = Object.keys(readManifest(app).dependencies ?? {})[0]!;
const packages = findPackages(app);
const label = ({ manifest }: Package) => `${manifest.name}@${manifest.version}`;
const targetPackage = packages.find(({ folder }) => folder === join(app, "node_modules", target))!;
const ordered = [...packages.filter((item) => item !== targetPackage), targetPackage];

const steps: Step[] = [];
for (const item of ordered) {
  for (const [event, command] of installCommands(item)) {
    steps.push(await runStep({ package: label(item), action: "install", command }, item.folder, ["sh", "-c", command], {
      npm_lifecycle_event: event,
      npm_lifecycle_script: command,
      npm_package_name: item.manifest.name ?? "",
      npm_package_version: item.manifest.version ?? "",
      npm_command: "install",
    }));
  }
}
const load = `await import(${JSON.stringify(target)})`;
steps.push(await runStep({ package: label(targetPackage), action: "load", command: load }, app, ["node", "--input-type=module", "-e", load], {}));

const result: BoxResult = { target: label(targetPackage), packages: packages.map(label), steps };
process.stdout.write(JSON.stringify(result), () => process.exit(0));
