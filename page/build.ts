import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const source = readFileSync(new URL("app.ts", import.meta.url), "utf8");
mkdirSync(new URL("../dist/page/", import.meta.url), { recursive: true });
writeFileSync(new URL("../dist/page/app.js", import.meta.url), stripTypeScriptTypes(source).replaceAll("</script", "<\\/script"));
