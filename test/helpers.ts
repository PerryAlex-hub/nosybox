import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
export const folder = mkdtempSync(join(tmpdir(), "nosybox-test-"));
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));

export async function pack(name: string, files: Record<string, string>, manifest: { name?: string; version?: string; [field: string]: unknown } = {}): Promise<string> {
  const version = manifest.version ?? "1.0.0";
  const source = join(folder, `${name}-${version}`);
  for (const [file, content] of Object.entries({ "package.json": JSON.stringify({ name, version: "1.0.0", ...manifest }), ...files })) {
    mkdirSync(dirname(join(source, file)), { recursive: true });
    writeFileSync(join(source, file), content);
  }
  await run("npm", ["pack", "--ignore-scripts", "--pack-destination", folder], { cwd: source });
  return join(folder, `${manifest.name ?? name}-${version}.tgz`);
}

export async function nosybox(...args: string[]): Promise<{ code: number; text: string }> {
  try {
    const { stdout, stderr } = await run(process.execPath, ["dist/cli.js", ...args]);
    return { code: 0, text: stdout + stderr };
  } catch (error) {
    const { code, stdout, stderr } = error as { code: number; stdout: string; stderr: string };
    return { code, text: stdout + stderr };
  }
}
