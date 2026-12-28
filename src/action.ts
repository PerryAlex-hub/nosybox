import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, posix } from "node:path";
import { createBait } from "./bait.ts";
import { emptyLockfile, readLockfile, type Lockfile } from "./lockfile.ts";
import { compareLockfiles } from "./project.ts";
import { renderPage } from "./page.ts";
import { plainReport, toMarkdown, type Report } from "./report.ts";

const env = (name: string) => process.env[name] ?? "";
const lockPath = posix.normalize(env("LOCKFILE") || "package-lock.json");
const marker = `<!-- nosybox: ${`${env("GITHUB_WORKFLOW")}/${env("GITHUB_JOB")}/${lockPath}`.replace(/[^\w ./]/g, "")} -->`;
const repository = `/repos/${env("GITHUB_REPOSITORY")}`;

function github(path: string, init: RequestInit & { accept?: string } = {}): Promise<Response> {
  return fetch(env("GITHUB_API_URL") + path, {
    ...init,
    headers: { accept: init.accept ?? "application/vnd.github+json", authorization: `Bearer ${env("GH_TOKEN")}` },
  });
}

async function check(response: Response): Promise<Response> {
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${new URL(response.url).pathname}`);
  return response;
}

async function readOld(path: string, commit: string): Promise<string | undefined> {
  const address = `${repository}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${commit}`;
  const response = await github(address, { accept: "application/vnd.github.raw+json" });
  return response.status === 404 ? undefined : (await check(response)).text();
}

async function openOld(): Promise<Lockfile> {
  // The first parent of the tested commit is what the pull request will be merged into.
  const { parents } = await (await check(await github(`${repository}/commits/${env("GITHUB_SHA")}`))).json() as { parents: { sha: string }[] };
  const parent = parents[0]?.sha;
  if (!parent) return emptyLockfile;
  const [text, manifest] = await Promise.all([readOld(lockPath, parent), readOld(posix.join(posix.dirname(lockPath), "package.json"), parent)]);
  return text === undefined ? emptyLockfile : readLockfile(text, manifest);
}

function openNew(): Lockfile {
  if (!existsSync(lockPath)) throw new Error(`There is no ${lockPath}. Nosybox needs npm's package-lock.json.`);
  const manifest = posix.join(dirname(lockPath), "package.json");
  return readLockfile(readFileSync(lockPath, "utf8"), existsSync(manifest) ? readFileSync(manifest, "utf8") : undefined);
}

async function findComment(issue: string): Promise<number | undefined> {
  for (let page = 1; ; page++) {
    const comments = await (await check(await github(`${issue}/comments?per_page=100&page=${page}`))).json() as { id: number; body: string; user: { login: string } }[];
    const found = comments.find(({ body, user }) => user.login === "github-actions[bot]" && body.startsWith(marker));
    if (found || comments.length < 100) return found?.id;
  }
}

async function comment(markdown: string, onlyUpdate: boolean) {
  if (env("COMMENT") !== "true" || !env("PR_NUMBER")) return;
  try {
    const issue = `${repository}/issues/${env("PR_NUMBER")}`;
    const id = await findComment(issue);
    if (id === undefined && onlyUpdate) return;
    const body = JSON.stringify({ body: `${marker}\n${markdown}` });
    await check(await (id === undefined ? github(`${issue}/comments`, { method: "POST", body }) : github(`${repository}/issues/comments/${id}`, { method: "PATCH", body })));
  } catch (error) {
    console.log(`::warning::Nosybox could not comment. It needs pull-requests: write, which pull requests from forks do not get. The result is in the job summary. (${(error as Error).message})`);
  }
}

async function finish(report: Report, onlyUpdate = false) {
  console.log(report.text);
  const markdown = toMarkdown(report);
  if (env("GITHUB_STEP_SUMMARY")) appendFileSync(env("GITHUB_STEP_SUMMARY"), markdown);
  if (env("REPORT")) {
    writeFileSync(env("REPORT"), renderPage(report));
    appendFileSync(env("GITHUB_OUTPUT"), `report=${env("REPORT")}\n`);
  }
  await comment(markdown, onlyUpdate);
  const bad = report.verdict === "fail" || (env("STRICT") === "true" && report.verdict !== "pass");
  process.exitCode = bad ? 1 : 0;
}

try {
  const options = { seconds: Number(env("TIMEOUT")) || 20, memory: "2g", cpus: "2", registry: env("REGISTRY") || undefined };
  const report = await compareLockfiles(await openOld(), openNew(), options, createBait(), (message) => console.log(message));
  if (report) await finish(report);
  else await finish(plainReport("No packages were added or updated.", "pass"), true);
} catch (error) {
  await finish(plainReport(`Nosybox could not run: ${(error as Error).message}`, "unknown"));
  process.exitCode = 2;
}
