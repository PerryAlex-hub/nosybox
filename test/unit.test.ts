import assert from "node:assert/strict";
import { test } from "node:test";
import { createBait } from "../src/bait.ts";
import { isPackageName } from "../src/docker.ts";
import { readTrace, unescape } from "../src/trace.ts";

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
    { kind: "secret", path: "/home/node/.ssh/id_rsa", opened: true, program: "sh -c x", byNpm: false },
    { kind: "secret", path: "/home/node/.aws/config", opened: false, program: "sh -c x", byNpm: false },
  ]);
});
