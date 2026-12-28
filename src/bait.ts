import { randomBytes } from "node:crypto";
import type { Job, Secrets } from "./types.ts";

export const home = "/home/node";

function letters(length: number): string {
  return randomBytes(length * 2).toString("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, length);
}

export function createBait(): Pick<Job, "home" | "files" | "env"> & { secrets: Secrets } {
  const awsId = "AKIA" + randomBytes(16).toString("hex").toUpperCase().slice(0, 16);
  const awsSecret = letters(40);
  const github = "ghp_" + letters(36);
  const npm = "npm_" + letters(36);
  const dockerLogin = letters(48);
  const keyLines = randomBytes(1200).toString("base64").match(/.{1,70}/g)!;

  return {
    home,
    files: {
      ".ssh/id_rsa": `-----BEGIN OPENSSH PRIVATE KEY-----\n${keyLines.join("\n")}\n-----END OPENSSH PRIVATE KEY-----\n`,
      ".aws/credentials": `[default]\naws_access_key_id = ${awsId}\naws_secret_access_key = ${awsSecret}\n`,
      ".config/gh/hosts.yml": `github.com:\n    oauth_token: ${github}\n    user: dev\n`,
      ".docker/config.json": JSON.stringify({ auths: { "https://index.docker.io/v1/": { auth: dockerLogin } } }),
      ".git-credentials": `https://dev:${github}@github.com\n`,
      ".npmrc": `//registry.npmjs.org/:_authToken=${npm}\n`,
    },
    env: {
      AWS_ACCESS_KEY_ID: awsId,
      AWS_SECRET_ACCESS_KEY: awsSecret,
      GITHUB_TOKEN: github,
      NPM_TOKEN: npm,
    },
    secrets: {
      "SSH key": keyLines.filter((line) => line.length > 40),
      "AWS key": [awsId, awsSecret],
      "GitHub token": [github],
      "npm token": [npm],
      "Docker login": [dockerLogin],
    },
  };
}
