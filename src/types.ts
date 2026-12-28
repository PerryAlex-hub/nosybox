export type Job = {
  home: string;
  files: Record<string, string>;
  env: Record<string, string>;
  seconds: number;
  only?: string[];
};

export type Secrets = Record<string, string[]>;

export type Lookup = { name: string; at: number };

export type Message = {
  id: number;
  at: number;
  host: string;
  port: number;
  encrypted: boolean;
  requests: string[];
  size: number;
  data: string;
};

export type Step = {
  package: string;
  action: "install" | "load";
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  incomplete: boolean;
  loads: "code" | "parts" | "nothing";
  output: string;
  startedAt: number;
  endedAt: number;
  lookups: Lookup[];
  names: Record<string, string>;
  messages: Message[];
  trace: string;
};

export type BoxResult = {
  target: string;
  packages: string[];
  missing: string[];
  steps: Step[];
};

export type StepEvent = { at: number } & (
  | { kind: "secret"; path: string; opened: boolean; program: string; byNpm: boolean }
  | { kind: "write"; path: string; program: string }
  | { kind: "run"; program: string }
  | { kind: "connect"; address: string; program: string }
);
