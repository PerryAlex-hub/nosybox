import { brotliDecompressSync, gunzipSync, inflateRawSync, inflateSync } from "node:zlib";
import type { Secrets, Step } from "./types.ts";

const maxOutputLength = 20 * 1024 * 1024;
const maxDepth = 4;
const maxSearched = 100 * 1024 * 1024;
const unpackers = [gunzipSync, inflateSync, inflateRawSync, brotliDecompressSync];

function unpack(data: Buffer): Buffer[] {
  return unpackers.flatMap((unpacker) => {
    try {
      const result = unpacker(data, { maxOutputLength });
      return result.length > 0 ? [result] : [];
    } catch {
      return [];
    }
  });
}

function bodyOf(data: Buffer): Buffer[] {
  const end = data.indexOf("\r\n\r\n");
  if (end < 0) return [];
  const body = data.subarray(end + 4);
  if (!/transfer-encoding: *chunked/i.test(data.toString("latin1", 0, end))) return [body];
  const parts: Buffer[] = [];
  for (let at = 0; at < body.length;) {
    const line = body.indexOf("\r\n", at);
    const size = parseInt(body.toString("latin1", at, line), 16);
    if (line < 0 || !(size > 0)) break;
    parts.push(body.subarray(line + 2, line + 2 + size));
    at = line + size + 4;
  }
  return [Buffer.concat(parts)];
}

function decode(data: Buffer): Buffer[] {
  const text = data.toString("latin1");
  const results = [...bodyOf(data), ...unpack(data)];
  if (/%[0-9a-f]{2}/i.test(text)) results.push(Buffer.from(text.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))), "latin1"));
  if (/\\[nr"\\/u]/.test(text)) {
    const plain = text.replace(/\\u00([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\n/g, "\n").replace(/\\r/g, "\r").replace(/\\(["\\/])/g, "$1");
    results.push(Buffer.from(plain, "latin1"));
  }
  for (const [match] of text.matchAll(/(?:[0-9a-f]{2}){10,}/gi)) results.push(Buffer.from(match, "hex"));
  for (const [match] of text.matchAll(/[A-Za-z0-9+/_-]{16,}/g)) {
    for (let skip = 0; skip < 4; skip++) results.push(Buffer.from(match.slice(skip), "base64"));
  }
  return results;
}

export function findSecrets(data: Buffer, secrets: Secrets): { found: string[]; complete: boolean } {
  const found = new Set<string>();
  const needles = Object.entries(secrets).flatMap(([label, values]) =>
    values.flatMap((value) => [value, [...value].reverse().join("")].map((text) => ({ label, needle: Buffer.from(text) }))));
  const seen = new Set<string>();
  let layer = [data];
  let searched = 0;
  for (let depth = 0; depth <= maxDepth && layer.length > 0; depth++) {
    const fresh = layer.filter((item) => {
      const key = item.toString("latin1");
      if (item.length < 16 || seen.has(key) || searched > maxSearched) return false;
      seen.add(key);
      searched += item.length;
      return true;
    });
    for (const item of fresh) for (const { label, needle } of needles) if (item.includes(needle)) found.add(label);
    layer = depth < maxDepth ? fresh.flatMap(decode) : [];
  }
  return { found: [...found], complete: searched <= maxSearched };
}

export type Leak = { secret: string; to: string; host: string };

export function findLeaks(step: Step, secrets: Secrets): { leaks: Leak[]; complete: boolean } {
  const leaks: Leak[] = [];
  let complete = true;
  const search = (data: Buffer, host: string, to = host) => {
    const result = findSecrets(data, secrets);
    complete &&= result.complete;
    leaks.push(...result.found.map((secret) => ({ secret, to, host })));
  };

  const sent = new Map<string, Buffer[]>();
  for (const message of step.messages) {
    const data = Buffer.from(message.data, "base64");
    search(data, message.host);
    sent.set(message.host, [...(sent.get(message.host) ?? []), ...bodyOf(data)]);
  }
  for (const [host, bodies] of sent) if (bodies.length > 1) search(Buffer.concat(bodies), host);

  const hosts = new Map<string, string[]>();
  for (const { name } of step.lookups) {
    const labels = name.split(".");
    const parent = labels.slice(-2).join(".").toLowerCase();
    hosts.set(parent, [...(hosts.get(parent) ?? []), labels.slice(0, -2).join("")]);
  }
  for (const [parent, parts] of hosts) {
    search(Buffer.from([...parts, parts.join("")].join("\n")), parent, `${parent} (hidden in its web address)`);
  }
  return { leaks: [...new Map(leaks.map((leak) => [JSON.stringify(leak), leak])).values()], complete };
}
