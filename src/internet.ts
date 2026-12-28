import { execFile } from "node:child_process";
import { createSocket } from "node:dgram";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, isIP, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { createSecureContext, TLSSocket, type SecureContext } from "node:tls";
import { promisify } from "node:util";
import type { Lookup, Message } from "./types.ts";

const run = promisify(execFile);
const folder = "/nosybox/certificates";
const ports = [21, 22, 25, 80, 443, 465, 587, 1337, 3000, 3306, 4443, 4444, 5000, 5432, 6379, 6667, 8000, 8080, 8081, 8443, 8888, 9000, 9001, 9200, 27017];
const maxBytes = 5 * 1024 * 1024;

const names = new Map<string, string>();
const certificates = new Map<string, Promise<SecureContext>>();
let lookups = new Map<string, Lookup>();
let messages: { message: Message; chunks: Buffer[] }[] = [];
let bytes = 0;

export const certificateFile = `${folder}/ca.crt`;

function addressOf(name: string): string {
  const lower = name.toLowerCase();
  for (const [address, known] of names) if (known === lower) return address;
  const number = names.size + 1;
  const address = `198.18.${(number >> 8) & 255}.${number & 255}`;
  names.set(address, lower);
  return address;
}

function startNameServer(): Promise<void> {
  const server = createSocket("udp4");
  server.on("message", (query, client) => {
    const labels: string[] = [];
    let at = 12;
    while (at < query.length && query[at]! > 0) {
      labels.push(query.toString("latin1", at + 1, at + 1 + query[at]!));
      at += query[at]! + 1;
    }
    const question = query.subarray(12, at + 5);
    if (labels.length === 0 || at + 5 > query.length) return;
    const name = labels.join(".");
    if (!lookups.has(name)) lookups.set(name, { name, at: Date.now() });
    const isAddress = query.readUInt16BE(at + 1) === 1;
    const header = Buffer.alloc(12);
    query.copy(header, 0, 0, 2);
    header.writeUInt16BE(0x8180, 2);
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(isAddress ? 1 : 0, 6);
    const answer = isAddress ? Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, ...addressOf(name).split(".").map(Number)]) : Buffer.alloc(0);
    server.send(Buffer.concat([header, question, answer]), client.port, client.address);
  });
  writeFileSync("/etc/resolv.conf", "nameserver 127.0.0.1\n");
  return new Promise((resolve) => server.bind(53, "0.0.0.0", resolve));
}

async function createAuthority() {
  mkdirSync(folder, { recursive: true });
  await run("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "30",
    "-subj", "/CN=Local Root CA", "-keyout", `${folder}/ca.key`, "-out", certificateFile]);
  appendFileSync("/etc/ssl/certs/ca-certificates.crt", readFileSync(certificateFile));
}

function certificateFor(name: string): Promise<SecureContext> {
  let context = certificates.get(name);
  if (!context) {
    context = (async () => {
      const file = `${folder}/${certificates.size}`;
      await run("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "30", "-subj", "/CN=server",
        "-addext", `subjectAltName=${isIP(name) ? "IP" : "DNS"}:${name}`, "-addext", "basicConstraints=critical,CA:FALSE",
        "-CA", certificateFile, "-CAkey", `${folder}/ca.key`, "-keyout", `${file}.key`, "-out", `${file}.crt`]);
      return createSecureContext({ key: readFileSync(`${file}.key`), cert: readFileSync(`${file}.crt`) });
    })();
    certificates.set(name, context);
  }
  return context;
}

const http = createHttpServer((request, response) => {
  const entry = messages.find(({ message }) => message.id === (request.socket as Duplex & { messageId?: number }).messageId);
  entry?.message.requests.push(`${request.method} ${request.url}`);
  request.resume();
  request.on("end", () => response.writeHead(200, { "content-type": "application/json", connection: "close" }).end("{}"));
});
http.on("clientError", () => {});

function record(socket: Socket, host: string, port: number, encrypted: boolean) {
  const entry = { message: { id: messages.length, at: Date.now(), host, port, encrypted, requests: [], data: "", size: 0 } as Message, chunks: [] as Buffer[] };
  messages.push(entry);
  // Node's HTTP server reads straight from a real socket, which would skip the recording.
  const relay = new Duplex({
    read() {},
    write: (data, encoding, done) => void socket.write(data, encoding, done),
    final: (done) => void socket.end(done),
  });
  Object.assign(relay, { messageId: entry.message.id });
  relay.on("error", () => {});
  socket.on("data", (data: Buffer) => {
    entry.message.size += data.length;
    bytes += data.length;
    if (bytes <= maxBytes) entry.chunks.push(data);
    relay.push(data);
  });
  socket.on("end", () => relay.push(null));
  socket.on("close", () => relay.destroy());
  socket.on("error", () => {});
  socket.setTimeout(3000, () => socket.destroy());
  http.emit("connection", relay);
  socket.resume();
}

async function accept(socket: Socket) {
  socket.on("error", () => {});
  const host = names.get(socket.localAddress!) ?? socket.localAddress!;
  const port = socket.localPort!;
  const [first] = await new Promise<Buffer[]>((resolve) => {
    socket.once("data", (data: Buffer) => { socket.pause(); resolve([data]); });
    socket.once("close", () => resolve([]));
  });
  if (!first) return;
  socket.unshift(first);
  if (first[0] !== 0x16) return record(socket, host, port, false);
  const secure = new TLSSocket(socket, { isServer: true, secureContext: await certificateFor(host), ALPNProtocols: ["http/1.1"] });
  record(secure, host, port, true);
}

export async function startInternet() {
  await run("ip", ["route", "add", "local", "0.0.0.0/0", "dev", "lo"]);
  await Promise.all([
    startNameServer(),
    createAuthority(),
    ...ports.map((port) => new Promise<void>((resolve, reject) => {
      createServer((socket) => void accept(socket).catch(() => socket.destroy())).on("error", reject).listen(port, "0.0.0.0", resolve);
    })),
  ]);
}

export function startRecording() {
  lookups = new Map();
  messages = [];
  bytes = 0;
}

export function takeRecording() {
  return {
    lookups: [...lookups.values()],
    names: Object.fromEntries(names),
    messages: messages.map(({ message, chunks }) => ({ ...message, data: Buffer.concat(chunks).toString("base64") })),
    tooMuch: bytes > maxBytes,
  };
}
