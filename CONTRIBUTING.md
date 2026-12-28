# Contributing

Thanks for helping. Small, focused changes are the easiest to review.

## Set up

You need Node 22.18 or newer, and Docker.

```sh
git clone https://github.com/PerryAlex-hub/nosybox
cd nosybox
npm ci
npm run check
npm test
```

`npm run test:unit` runs only the tests that don't need Docker. To use your own box image, set `NOSYBOX_IMAGE`. It needs the programs listed in `box/Dockerfile` and a `/work` folder owned by the `node` user.

## Branches

1. Create a branch from `dev`, such as `feat/compare` or `fix/split-lines`.
2. Open a pull request into `dev`.
3. `dev` is merged into `main` for a release.

## Before you open a pull request

- Add a test for any behaviour you change. Never add real malware. Write a harmless package that acts like it.
- Add a line to `CHANGELOG.md` if users will notice the change.
- Avoid code comments unless they are truly needed, and keep them to one short sentence.

## Releases

1. Set the version in `package.json`, and add a section for it in `CHANGELOG.md`.
2. Merge `dev` into `main`.
3. Create a GitHub release from `main` with a new tag such as `v0.2.0`. GitHub tests it, fills in the notes and publishes it to npm.

## Project layout

| File | Job |
|---|---|
| `src/cli.ts` | Reads the command and its options |
| `src/docker.ts` | Downloads the package and starts the box |
| `src/bait.ts` | Makes the fake secrets |
| `src/runner.ts` | Runs inside the box, and records each step |
| `src/internet.ts` | Runs inside the box, and pretends to be the internet |
| `src/leaks.ts` | Looks for the fake secrets in what was sent |
| `src/trace.ts` | Turns the recording into events |
| `src/analyse.ts` | Turns events and leaks into facts about each package |
| `src/compare.ts` | Compares two versions |
| `src/lockfile.ts` | Reads `package-lock.json` and finds what changed |
| `src/project.ts` | Tests every changed package in a project |
| `src/action.ts`, `action.yml` | The GitHub Action |
| `page`, `src/page.ts` | The report page |
| `src/report.ts` | Prints the result for one version |
| `box/Dockerfile` | The box itself |
