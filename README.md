# Nosybox

[![CI](https://github.com/PerryAlex-hub/nosybox/actions/workflows/ci.yml/badge.svg)](https://github.com/PerryAlex-hub/nosybox/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**See what an npm package really does before you trust it.**

Installing a package runs code written by strangers. Nosybox runs it first in a sealed box with no internet, next to fake passwords and keys. Then it tells you what the package opened, started and tried to contact.

> Status: early development. It isn't on npm yet, and the output may change.

## Try it

You need [Node 22.18 or newer](https://nodejs.org) and [Docker](https://docs.docker.com/get-started/get-docker/).

```sh
git clone https://github.com/PerryAlex-hub/nosybox
cd nosybox
npm ci
npm run build
node dist/cli.js esbuild
```

```text
esbuild@0.28.2 (2 packages in total)

esbuild@0.28.2, at install: node install.js
  - started /work/app/node_modules/esbuild/bin/esbuild --version

esbuild@0.28.2, when loaded
  nothing unusual

PASS
  It didn't touch the fake secrets. That doesn't prove it is safe.
```

A package that goes looking for your SSH key gets this instead:

```text
FAIL
  - reads-at-install@1.0.0 opened ~/.ssh/id_rsa at install.
```

You can also check a file made by `npm pack`, such as `node dist/cli.js my-package-1.0.0.tgz`.

## Options

| Option | Default | Meaning |
|---|---|---|
| `--timeout` | `20` | Seconds for each install script, and for loading the package |
| `--memory` | `1g` | Memory limit for the box |
| `--cpus` | `2` | CPU limit for the box |
| `--registry` | npm | Download from another npm registry |

Exit codes: `0` means it passed, `1` means it touched a fake secret, and `2` means Nosybox could not tell.

## How it works

1. **Download:** npm fetches the package and its dependencies in a container, with install scripts turned off. None of it runs on your machine.
2. **Bait:** a new container with no internet gets fake SSH, AWS, GitHub, Docker, Git and npm secrets. They are random and new every time.
3. **Run:** each package's install scripts run one at a time, and then the package is loaded. They run as a normal user with no special powers.
4. **Record:** [`strace`](https://strace.io) records every file they open, program they start and address they try to contact. The recorder runs as another user, so the package can't change the recording.
5. **Report:** each action is listed under the package that did it. The containers and downloads are then deleted.

## Limits

- A pass doesn't prove a package is safe. Some harmful code waits for a certain date, or stays quiet when it notices a test.
- It runs install scripts and loads the package. It doesn't call the package's functions or run its commands.
- It sees which fake secret files are opened. It can't see a package read an environment variable.
- There is no internet in the box, so install scripts that download files will fail. The report says so.
- When a package is loaded, its dependencies load with it, so their actions are listed under that package.
- Docker is a strong wall, but not a perfect one. Don't use Nosybox to study known malware on a computer you care about.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems through [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE)
