export type Job = {
  home: string;
  files: Record<string, string>;
  env: Record<string, string>;
  seconds: number;
};

export type Step = {
  package: string;
  action: "install" | "load";
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  incomplete: boolean;
  output: string;
  lookups: string[];
  trace: string;
};

export type BoxResult = {
  target: string;
  packages: number;
  steps: Step[];
};

export type StepEvent =
  | { kind: "secret"; path: string; opened: boolean; program: string; byNpm: boolean }
  | { kind: "write"; path: string; program: string }
  | { kind: "run"; program: string }
  | { kind: "connect"; address: string; program: string };
