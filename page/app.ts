import type { Fact, StepFacts } from "../src/analyse.ts";
import type { PageData } from "../src/page.ts";

type Moment = { step: StepFacts; fact: Fact; at: number; row: HTMLElement };
type Look = "bad" | "fresh" | "";

const data: PageData = JSON.parse(document.getElementById("data")!.textContent!);
const find = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const variables = "Environment variables";
const maxNodes = 12;
const flightTime = 700;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

const verdicts: Record<PageData["verdict"], [string, string]> = {
  pass: ["Nothing worrying", "It didn't go after the fake secrets."],
  changed: ["Something is new", "The new version does things the old one didn't."],
  unknown: ["Not sure", "Some of it could not be tested."],
  fail: ["Caught", "It went after the fake secrets."],
};

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

const lookOf = (fact: Fact): Look => (fact.bad ? "bad" : fact.fresh ? "fresh" : "");
const isNetwork = ({ kind }: Fact) => kind === "send" || kind === "contact" || kind === "lookup";

document.title = `${data.title} - Nosybox`;
document.body.dataset.verdict = data.verdict;
find("#title").textContent = data.title.replace(" -> ", " → ");
find("#verdict-name").textContent = verdicts[data.verdict][0];
find("#verdict-text").textContent = verdicts[data.verdict][1];
find("#reasons").append(...(data.problems.length > 0 ? data.problems : data.unsure).map((reason) => make("li", "", reason)));

function describeRow(step: StepFacts, fact: Fact): HTMLElement {
  const event = make(fact.detail ? "details" : "div", `event ${lookOf(fact)}`);
  const row = make(fact.detail ? "summary" : "div", "row");
  row.append(make("span", "time", `${(Math.max(0, fact.at - step.startedAt) / 1000).toFixed(2)}s`), make("span", "what", fact.text));
  if (fact.bad) row.append(make("span", "tag bad", fact.fresh ? "new, stealing" : "stealing"));
  else if (fact.fresh) row.append(make("span", "tag", "new"));
  event.append(row);
  if (fact.detail) event.append(make("pre", "", fact.detail));
  return event;
}

const moments: Moment[] = [];
let clock = 0;
const busy = data.steps.filter((step) => step.facts.length > 0);
for (const step of busy) {
  const card = make("article", "step");
  const heading = make("h3", "", `${step.package} `);
  heading.append(make("span", "", step.action === "install" ? `${step.when}: ${step.command}` : step.when));
  card.append(heading);
  let before = step.startedAt;
  clock += moments.length > 0 ? 600 : 300;
  for (const fact of step.facts) {
    // Long waits are shortened, and instant events are spread out so each one can be seen.
    clock += Math.min(900, Math.max(260, fact.at - before));
    before = fact.at;
    const row = describeRow(step, fact);
    card.append(row);
    moments.push({ step, fact, at: clock, row });
  }
  if (step.note) card.append(make("p", "note", step.note));
  find("#steps").append(card);
}
const quiet = data.steps.filter((step) => step.facts.length === 0);
if (quiet.length > 0) {
  find("#steps").append(make("p", "quiet", `Nothing unusual: ${quiet.map((step) => `${step.package} ${step.when}${step.note ? ` (${step.note})` : ""}`).join(", ")}`));
}
const length = clock + flightTime + 200;

function addNodes(side: string, names: string[], empty: string): Map<string, HTMLElement> {
  const list = find(`${side} ul`);
  const shown = names.slice(0, maxNodes);
  const nodes = new Map(shown.map((name) => {
    const node = make("li", "node", name);
    node.title = name;
    return [name, node];
  }));
  list.append(...nodes.values());
  if (names.length > maxNodes) list.append(make("li", "empty", `and ${names.length - maxNodes} more below`));
  if (names.length === 0) list.append(make("li", "empty", empty));
  return nodes;
}

const targets = (pick: (fact: Fact) => boolean) => [...new Set(moments.flatMap(({ fact }) => (fact.target && pick(fact) ? [fact.target] : [])))];
const worstFirst = (names: string[]) => {
  const bad = new Set(moments.flatMap(({ fact }) => (fact.bad && fact.target ? [fact.target] : [])));
  return names.sort((first, second) => Number(bad.has(second)) - Number(bad.has(first)));
};
const secretNodes = addNodes("#secrets", [...new Set([variables, ...data.bait, ...targets(({ kind }) => kind === "secret")])], "");
const hostNodes = addNodes("#hosts", worstFirst(targets(isNetwork)), "Nothing was contacted.");

const ticks = find("#ticks");
for (const { at, fact } of moments) {
  const tick = make("i", lookOf(fact));
  tick.style.left = `${(at / length) * 100}%`;
  ticks.append(tick);
}

const svg = find<SVGSVGElement>("#lines");
const stage = find("#stage");
const box = find("#package");

function curve(node: HTMLElement): string {
  const area = stage.getBoundingClientRect();
  const [from, to] = [node.getBoundingClientRect(), box.getBoundingClientRect()];
  const stacked = from.bottom < to.top || from.top > to.bottom ? matchMedia("(max-width: 720px)").matches : false;
  const point = (x: number, y: number) => [x - area.left - stage.clientLeft, y - area.top - stage.clientTop] as const;
  if (stacked) {
    const above = from.top < to.top;
    const [x1, y1] = point(from.left + from.width / 2, above ? from.bottom : from.top);
    const [x2, y2] = point(to.left + to.width / 2, above ? to.top : to.bottom);
    return `M${x1} ${y1} C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
  }
  const left = from.left < to.left;
  const [x1, y1] = point(left ? from.right : from.left, from.top + from.height / 2);
  const [x2, y2] = point(left ? to.left : to.right, to.top + to.height / 2);
  return `M${x1} ${y1} C${(x1 + x2) / 2} ${y1} ${(x1 + x2) / 2} ${y2} ${x2} ${y2}`;
}

function shape(name: "path" | "circle", className: string): SVGElement {
  const element = document.createElementNS("http://www.w3.org/2000/svg", name);
  element.setAttribute("class", className);
  return element;
}

// A secret can be stolen from the environment without opening any file, so show where it must have come from.
function usesVariables({ step, fact, at }: Moment): boolean {
  return Boolean(fact.bad) && isNetwork(fact) && !moments.some((other) => other.step === step && other.at < at && other.fact.kind === "secret" && other.fact.bad);
}

// The last picture is the one people remember, so it shows the package with the worst behaviour.
const worst = moments.findLast(({ fact }) => fact.bad && isNetwork(fact)) ?? moments.findLast(({ fact }) => fact.bad) ?? moments.findLast(({ fact }) => fact.fresh) ?? moments.at(-1);

function draw(now: number) {
  const reached = moments.filter(({ at }) => at <= now);
  const current = now >= length ? worst : reached.at(-1);
  const past = reached.filter((moment) => moment.step === current?.step);
  const step = current?.step ?? busy[0] ?? data.steps[0];
  find("#who").textContent = step?.package ?? data.title;
  find("#when").textContent = step ? step.when : "";
  const note = find("#now");
  note.textContent = current?.fact.text ?? (moments.length > 0 ? "" : "Nothing unusual happened.");
  note.className = `now ${current?.fact.bad ? "bad" : ""}`;

  for (const node of [...secretNodes.values(), ...hostNodes.values()]) node.className = "node";
  const paths = new Map<HTMLElement, Look>();
  const flights: { node: HTMLElement; progress: number; inward: boolean; look: Look }[] = [];
  const mark = (node: HTMLElement | undefined, moment: Moment, inward: boolean, delay = 0) => {
    if (!node) return;
    const look = lookOf(moment.fact);
    const old = paths.get(node);
    const best = old === "bad" || look === "bad" ? "bad" : old === "fresh" || look === "fresh" ? "fresh" : "";
    paths.set(node, best);
    node.className = `node touched ${best}`;
    const progress = (now - moment.at - delay) / flightTime;
    if (!calm && progress >= 0 && progress < 1) flights.push({ node, progress, inward, look });
  };
  for (const moment of past) {
    const { fact } = moment;
    if (fact.kind === "secret") mark(secretNodes.get(fact.target!), moment, true);
    if (usesVariables(moment)) mark(secretNodes.get(variables), moment, true);
    if (isNetwork(fact)) mark(hostNodes.get(fact.target!), moment, false);
  }

  svg.replaceChildren();
  const drawn = new Map<HTMLElement, SVGPathElement>();
  for (const [node, look] of [...paths].sort(([, first], [, second]) => Number(first === "bad") - Number(second === "bad"))) {
    const path = shape("path", look) as SVGPathElement;
    path.setAttribute("d", curve(node));
    svg.append(path);
    drawn.set(node, path);
  }
  for (const { node, progress, inward, look } of flights) {
    const path = drawn.get(node)!;
    const eased = 1 - (1 - progress) ** 3;
    const { x, y } = path.getPointAtLength(path.getTotalLength() * (inward ? eased : 1 - eased));
    const dot = shape("circle", look);
    dot.setAttribute("cx", String(x));
    dot.setAttribute("cy", String(y));
    dot.setAttribute("r", look === "bad" ? "7" : "5");
    svg.append(dot);
  }
  for (const { at, row } of moments) row.classList.toggle("later", at > now);
}

const slider = find<HTMLInputElement>("#position");
const play = find<HTMLButtonElement>("#play");
const speed = find<HTMLSelectElement>("#speed");
let now = length;
let playing = false;
let last = 0;

function show(value: number) {
  now = Math.min(length, Math.max(0, value));
  slider.value = String((now / length) * 1000);
  slider.setAttribute("aria-valuetext", `${moments.filter(({ at }) => at <= now).length} of ${moments.length} actions`);
  draw(now);
}

function setPlaying(value: boolean) {
  playing = value;
  play.textContent = value ? "Pause" : now >= length ? "Replay" : "Play";
  if (!value) return;
  last = performance.now();
  requestAnimationFrame(frame);
}

function frame(time: number) {
  if (!playing) return;
  show(now + Math.max(0, time - last) * Number(speed.value));
  last = time;
  if (now >= length) setPlaying(false);
  else requestAnimationFrame(frame);
}

play.addEventListener("click", () => {
  if (!playing && now >= length) show(0);
  setPlaying(!playing);
});
slider.addEventListener("input", () => {
  show((Number(slider.value) / 1000) * length);
  setPlaying(false);
});
new ResizeObserver(() => draw(now)).observe(stage);

const choices: [string, (fact: Fact) => boolean][] = [
  ["All", () => true],
  ["Stealing", (fact) => Boolean(fact.bad)],
  ["New", (fact) => Boolean(fact.fresh)],
  ["Secrets", ({ kind }) => kind === "secret"],
  ["Internet", isNetwork],
  ["Programs", ({ kind }) => kind === "run"],
  ["Files changed", ({ kind }) => kind === "write"],
];
const available = choices.filter(([, matches], index) => index === 0 || moments.some(({ fact }) => matches(fact)));
if (moments.length === 0) find(".player").hidden = true;
if (available.length > 2) {
  for (const [name, matches] of available) {
    const button = make("button", "", `${name} ${moments.filter(({ fact }) => matches(fact)).length}`);
    button.type = "button";
    button.setAttribute("aria-pressed", String(name === "All"));
    button.addEventListener("click", () => {
      for (const other of find("#filters").children) other.setAttribute("aria-pressed", String(other === button));
      for (const { fact, row } of moments) row.hidden = !matches(fact);
      for (const card of document.querySelectorAll<HTMLElement>(".step")) card.hidden = name !== "All" && !card.querySelector(".event:not([hidden])");
    });
    find("#filters").append(button);
  }
}

show(length);
setPlaying(false);
