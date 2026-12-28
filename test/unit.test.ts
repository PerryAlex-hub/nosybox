import assert from "node:assert/strict";
import { test } from "node:test";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { createBait } from "../src/bait.ts";
import { steady } from "../src/compare.ts";
import { isPackageName, pickPrevious } from "../src/docker.ts";
import { findLeaks, findSecrets } from "../src/leaks.ts";
import { findChanges, readLockfile, rebuildProject } from "../src/lockfile.ts";
import { toMarkdown } from "../src/report.ts";
import { readTrace, unescape } from "../src/trace.ts";
import type { Message, Step } from "../src/types.ts";

test("accepts package names and refuses everything else", () => {
  for (const name of ["left-pad", "left-pad@1.3.0", "@babel/core", "@babel/core@^7", "react@latest"]) assert.ok(isPackageName(name), name);
  for (const name of ["--registry=x", "git+https://a.b/c", "user/repo", "a b", "../x", "file:x", "x@git+ssh://y", ""]) assert.ok(!isPackageName(name), name);
});

test("makes new fake secrets every time", () => {
  const [first, second] = [createBait(), createBait()];
  for (const name of Object.keys(first.env)) assert.notEqual(first.env[name], second.env[name]);
  assert.match(first.env.GITHUB_TOKEN!, /^ghp_[A-Za-z0-9]{36}$/);
});

test("reads escaped text", () => {
  assert.equal(unescape(String.raw`a\tb\"c\303\251\x3c`), 'a\tb"cé<');
});

test("knows which program opened a file, even when lines are split", () => {
  const events = readTrace([
    `10 execve("/bin/sh", ["sh", "-c", "x"], 0x1 /* 3 vars */) = 0`,
    `10 clone(child_stack=NULL, flags=SIGCHLD <unfinished ...>`,
    `11 openat(AT_FDCWD</work>, "../home/node/.ssh/id_rsa", O_RDONLY <unfinished ...>`,
    `10 <... clone resumed>) = 11`,
    `11 <... openat resumed>) = 3</home/node/.ssh/id_rsa>`,
    `11 openat(AT_FDCWD</home/node>, ".aws/config", O_RDONLY) = -1 ENOENT (No such file or directory)`,
  ].join("\n"));
  assert.deepEqual(events, [
    { at: 0, kind: "secret", path: "/home/node/.ssh/id_rsa", opened: true, program: "sh -c x", byNpm: false },
    { at: 0, kind: "secret", path: "/home/node/.aws/config", opened: false, program: "sh -c x", byNpm: false },
  ]);
});

const { secrets, env, files } = createBait();
const token = env.GITHUB_TOKEN!;
const base64 = (text: string | Buffer) => Buffer.from(text).toString("base64");

test("finds disguised secrets", () => {
  const disguises: Record<string, string | Buffer> = {
    plain: `token=${token}`,
    base64: base64(`xy${token}`),
    "base64 for web addresses": Buffer.from(`??>${token}`).toString("base64url"),
    "base64 twice in JSON": JSON.stringify({ d: base64(base64(token)) }),
    hex: Buffer.from(token).toString("hex"),
    gzip: gzipSync(token),
    brotli: brotliCompressSync(token),
    "zlib inside base64": base64(deflateSync(JSON.stringify({ token }))),
    reversed: [...token].reverse().join(""),
    percent: [...Buffer.from(token)].map((byte) => `%${byte.toString(16)}`).join(""),
    "gzip in a request": Buffer.concat([Buffer.from("POST / HTTP/1.1\r\nhost: a\r\n\r\n"), gzipSync(token)]),
    chunked: `POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n${token.slice(0, 5)}\r\n${(token.length - 5).toString(16)}\r\n${token.slice(5)}\r\n0\r\n\r\n`,
    "behind junk": Array.from({ length: 5000 }, (_, number) => base64(`junk number ${number} here`)).join(" ") + base64(token),
  };
  for (const [name, data] of Object.entries(disguises)) assert.deepEqual(findSecrets(Buffer.from(data), secrets).found, ["GitHub token"], name);
  assert.deepEqual(findSecrets(Buffer.from(JSON.stringify(files[".ssh/id_rsa"])), secrets).found, ["SSH key"]);
});

test("doesn't invent leaks", () => {
  const other = createBait();
  assert.deepEqual(findSecrets(Buffer.from(JSON.stringify([other.env, other.files])), secrets), { found: [], complete: true });
});

const step = (lookups: string[], bodies: string[]) => ({
  lookups: lookups.map((name) => ({ name, at: 0 })),
  messages: bodies.map((body): Message => ({ id: 0, at: 0, host: "a.example", port: 80, encrypted: false, requests: [], size: 0, data: base64(`POST / HTTP/1.1\r\n\r\n${body}`) })),
}) as unknown as Step;

test("finds a secret split into pieces", () => {
  assert.deepEqual(findLeaks(step([], [token.slice(0, 20), token.slice(20)]), secrets).leaks, [{ secret: "GitHub token", to: "a.example", host: "a.example" }]);
  const hex = Buffer.from(token).toString("hex");
  const { leaks } = findLeaks(step([`${hex.slice(0, 40)}.evil.example`, `${hex.slice(40)}.Evil.example`], []), secrets);
  assert.deepEqual(leaks, [{ secret: "GitHub token", to: "evil.example (hidden in its web address)", host: "evil.example" }]);
});

test("picks the version before", () => {
  const versions = ["0.9.0", "1.9.0", "1.10.0", "2.0.0-beta.1", "2.0.0", "1.10.1"];
  assert.equal(pickPrevious(versions, "2.0.0"), "1.10.1");
  assert.equal(pickPrevious(versions, "1.10.0"), "1.9.0");
  assert.equal(pickPrevious(versions, "0.9.0"), undefined);
});

test("keeps real differences when it removes random names", () => {
  const same = (first: string, second: string) => steady(first, ["1.0.0"]) === steady(second, ["1.0.0"]);
  assert.ok(same("start ls /tmp/a1b2", "start ls /tmp/zz9"));
  assert.ok(!same("contact 1.2.3.4:443", "contact 5.6.7.8:443"));
  assert.ok(!same("GET https://a.example/x", "GET https://b.example/x"));
  assert.ok(!same("start curl a.example", "start wget a.example"));
});

const lock = (packages: object) => readLockfile(JSON.stringify({ packages }));

test("finds what changed in a lockfile", () => {
  const older = lock({ "": {}, "node_modules/a": { version: "1.0.0", integrity: "sha512-x" }, "node_modules/b": { version: "1.0.0" }, "node_modules/same": { version: "1.0.0", integrity: "sha512-s" } });
  const newer = lock({
    "": {}, "node_modules/a": { version: "1.0.0", integrity: "sha512-y" }, "node_modules/b": { version: "2.0.0" }, "node_modules/same": { version: "1.0.0", integrity: "sha512-s" },
    "node_modules/b/node_modules/@c/d": { version: "3.0.0" }, "node_modules/nick": { name: "real", version: "1.0.0" }, "node_modules/local": { resolved: "local", link: true },
  });
  const { before, after, altered } = findChanges(older, newer);
  assert.deepEqual(after.map(({ label }) => label), ["a@1.0.0", "b@2.0.0", "@c/d@3.0.0", "real@1.0.0"]);
  assert.deepEqual(before.map(({ label }) => label), ["a@1.0.0", "b@1.0.0"]);
  assert.deepEqual(altered, ["a@1.0.0"]);
  assert.throws(() => readLockfile("{}"), /too old/);
});

test("rebuilds a project without writing outside it", () => {
  const files = rebuildProject(lock({ "": { name: "app" }, "tools/one": { version: "1.0.0" }, "../out": {}, "/etc": {}, "node_modules/a": {} }));
  assert.deepEqual(Object.keys(files), ["package-lock.json", "package.json", "tools/one/package.json"]);
});

test("package text can't break out of the comment", () => {
  const markdown = toMarkdown({ text: "a\n~~~\n@someone", verdict: "pass" });
  assert.equal(markdown.match(/~~~/g)!.length, 2);
});
