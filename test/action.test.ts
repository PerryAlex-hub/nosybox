import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { folder } from "./helpers.ts";

const lockfile = JSON.stringify({ packages: { "": { name: "app" }, "node_modules/a": { version: "1.0.0" } } });

async function runAction({ old, comments = [], canComment = true, lock = lockfile }: { old?: string; comments?: object[]; canComment?: boolean; lock?: string }) {
  const calls: string[] = [];
  const server = createServer((request, response) => {
    const url = request.url!;
    const send = (status: number, body: string) => response.writeHead(status).end(body);
    if (request.method !== "GET") calls.push(`${request.method} ${url}`);
    if (url === "/repos/me/app/commits/abc") return send(200, JSON.stringify({ parents: [{ sha: "base" }, { sha: "head" }] }));
    if (url === "/repos/me/app/contents/web/package-lock.json?ref=base") return old === undefined ? send(404, "") : send(200, old);
    if (url.startsWith("/repos/me/app/issues/7/comments?")) return send(200, JSON.stringify(comments));
    if (request.method !== "GET") return send(canComment ? 200 : 403, "{}");
    return send(404, "");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const cwd = mkdtempSync(join(folder, "action-"));
  mkdirSync(join(cwd, "web"));
  writeFileSync(join(cwd, "web/package-lock.json"), lock);
  const summary = join(cwd, "summary.md");
  writeFileSync(summary, "");
  const { code, output } = await new Promise<{ code: number; output: string }>((done) => {
    execFile(process.execPath, [resolve("dist/action.js")], {
      cwd,
      env: {
        PATH: process.env.PATH, GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, GITHUB_REPOSITORY: "me/app", GITHUB_SHA: "abc",
        GITHUB_WORKFLOW: "CI", GITHUB_JOB: "box", GITHUB_STEP_SUMMARY: summary, GH_TOKEN: "t", PR_NUMBER: "7", COMMENT: "true", LOCKFILE: "./web/package-lock.json",
      },
    }, (error, stdout, stderr) => done({ code: Number(error?.code ?? 0), output: stdout + stderr }));
  });
  server.close();
  return { code, output, calls, summary: readFileSync(summary, "utf8") };
}

const mine = { id: 99, body: "<!-- nosybox: CI/box/web/packagelock.json -->\nold", user: { login: "github-actions[bot]" } };

test("stays quiet when no packages changed", async () => {
  const { code, calls, output } = await runAction({ old: lockfile });
  assert.equal(code, 0, output);
  assert.match(output, /No packages were added or updated/);
  assert.deepEqual(calls, []);
});

test("updates its own comment and nobody else's", async () => {
  const { calls } = await runAction({ old: lockfile, comments: [{ ...mine, id: 1, user: { login: "someone" } }, mine] });
  assert.deepEqual(calls, ["PATCH /repos/me/app/issues/comments/99"]);
});

test("says so when it can't run, and survives without permission to comment", async () => {
  const { code, calls, output, summary } = await runAction({ old: lockfile, lock: "{}", canComment: false });
  assert.equal(code, 2, output);
  assert.match(output, /::warning::Nosybox could not comment/);
  assert.match(summary, /could not run: This lockfile is too old/);
  assert.deepEqual(calls, ["POST /repos/me/app/issues/7/comments"]);
});
