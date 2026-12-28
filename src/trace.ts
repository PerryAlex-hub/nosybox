import { posix } from "node:path";
import { home } from "./bait.ts";
import type { StepEvent } from "./types.ts";

const secretFiles = [".git-credentials", ".npmrc", ".netrc", ".env"].map((name) => `${home}/${name}`);
const secretFolders = [".ssh", ".aws", ".config/gh", ".docker", ".gnupg", ".kube"].map((name) => `${home}/${name}`);
const quiet = ["/work", "/tmp", "/dev", "/proc"];
const quoted = /"((?:[^"\\]|\\.)*)"/g;

const inside = (path: string, folder: string) => path === folder || path.startsWith(folder + "/");
const isSecret = (path: string) => secretFiles.includes(path) || secretFolders.some((folder) => inside(path, folder));

export function unescape(text: string): string {
  const bytes: number[] = [];
  const simple: Record<string, number> = { n: 10, t: 9, r: 13, v: 11, f: 12, a: 7, b: 8 };
  for (const [, octal, hex, letter, plain] of text.matchAll(/\\([0-7]{1,3})|\\x([0-9a-f]{2})|\\(.)|([^\\]+)/gs)) {
    if (octal) bytes.push(parseInt(octal, 8));
    else if (hex) bytes.push(parseInt(hex, 16));
    else if (letter) bytes.push(simple[letter] ?? letter.charCodeAt(0));
    else bytes.push(...Buffer.from(plain!));
  }
  return Buffer.from(bytes).toString();
}

type Call = { pid: string; call: string; at: number };

function joinSplitLines(trace: string): Call[] {
  const waiting = new Map<string, Call>();
  const calls: Call[] = [];
  for (const line of trace.split("\n")) {
    const match = /^(\d+)\s+(?:(\d+\.\d+)\s+)?(.*)$/.exec(line);
    if (!match) continue;
    const pid = match[1]!;
    const at = Math.round(Number(match[2] ?? 0) * 1000);
    const text = match[3]!;
    if (text.endsWith("<unfinished ...>")) {
      waiting.set(pid, { pid, call: text.slice(0, -"<unfinished ...>".length), at });
      continue;
    }
    const resumed = /^<\.\.\. \w+ resumed>/.exec(text);
    const start = resumed && waiting.get(pid);
    calls.push(resumed ? { pid, call: (start?.call ?? "") + text.slice(resumed[0].length), at: start?.at ?? at } : { pid, call: text, at });
  }
  return calls;
}

function openedPath(call: string): string {
  const result = / = \d+<((?:[^<>\\]|\\.)*)>(?:\(deleted\))?$/.exec(call);
  if (result) return unescape(result[1]!);
  const folder = /^\w+\((?:AT_FDCWD|\d+)<((?:[^<>\\]|\\.)*)>/.exec(call);
  const name = call.matchAll(quoted).next().value;
  return posix.resolve(folder ? unescape(folder[1]!) : "/", name ? unescape(name[1]!) : "");
}

export function readTrace(trace: string): StepEvent[] {
  const calls = joinSplitLines(trace);
  const parents = new Map<string, string>();
  for (const { pid, call } of calls) {
    const child = /^(?:clone3?|v?fork)\(.* = (\d+)$/.exec(call);
    if (child) parents.set(child[1]!, pid);
  }

  const programs = new Map<string, string[]>();
  const programOf = (pid: string): string[] => {
    for (let at: string | undefined = pid, hops = 0; at && hops < 1000; at = parents.get(at), hops++) {
      const program = programs.get(at);
      if (program) return program;
    }
    return ["unknown"];
  };

  const events = new Map<string, StepEvent>();
  const add = (event: StepEvent) => {
    const key = JSON.stringify({ ...event, at: 0 });
    if (!events.has(key)) events.set(key, event);
  };
  let first = true;

  for (const { pid, call, at } of calls) {
    const name = /^\w+/.exec(call)?.[0] ?? "";
    if (name.startsWith("execve")) {
      if (!call.endsWith(" = 0")) continue;
      const list = call.slice(call.indexOf("["), call.lastIndexOf("]") + 1);
      const program = [...list.matchAll(quoted)].map((match) => unescape(match[1]!));
      programs.set(pid, program);
      if (!first) add({ at, kind: "run", program: program.join(" ") });
      first = false;
      continue;
    }

    const argv = programOf(pid);
    const program = argv.join(" ");
    if (name.startsWith("open") || name === "creat") {
      const path = openedPath(call);
      const opened = !/ = -1 E\w+ \([^()]*\)$/.test(call);
      if (isSecret(path)) {
        const byNpm = path.endsWith("/.npmrc") && argv.slice(0, 2).some((part) => /^\/usr\/local\/(bin\/(npm|npx)$|lib\/node_modules\/npm\/)/.test(part));
        add({ at, kind: "secret", path, opened, program, byNpm });
      } else if (opened && /O_(WRONLY|RDWR|CREAT)|^creat/.test(call) && !quiet.some((folder) => inside(path, folder))) {
        add({ at, kind: "write", path, program });
      }
      continue;
    }

    const addresses = /sin_port=htons\((\d+)\), sin_addr=inet_addr\("([\d.]+)"\)|sin6_port=htons\((\d+)\),[^"]*inet_pton\(AF_INET6, "([^"]+)"/g;
    for (const [, port4, ip4, port6, ip6] of call.matchAll(addresses)) {
      const port = port4 ?? port6;
      if (port === "0" || (ip4 === "127.0.0.1" && port === "53")) continue;
      add({ at, kind: "connect", address: ip4 ? `${ip4}:${port}` : `[${ip6}]:${port}`, program });
    }
  }
  return [...events.values()];
}
