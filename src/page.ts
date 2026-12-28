import { readFileSync } from "node:fs";
import { createBait } from "./bait.ts";
import type { Report } from "./report.ts";

export type PageData = Pick<Report, "title" | "verdict" | "steps" | "problems" | "unsure"> & { bait: string[] };

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

export function renderPage({ title, verdict, steps, problems, unsure }: Report): string {
  const data: PageData = { title, verdict, steps, problems, unsure, bait: Object.keys(createBait().files).map((name) => `~/${name}`) };
  const parts: Record<string, string> = {
    STYLE: read("../page/style.css"),
    DATA: JSON.stringify(data).replaceAll("<", "\\u003c"),
    SCRIPT: read("./page/app.js"),
  };
  return read("../page/index.html").replace(/%%(STYLE|DATA|SCRIPT)%%/g, (_, name: string) => parts[name]!);
}
