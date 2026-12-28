# Nosybox

[![CI](https://github.com/PerryAlex-hub/nosybox/actions/workflows/ci.yml/badge.svg)](https://github.com/PerryAlex-hub/nosybox/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/nosybox)](https://www.npmjs.com/package/nosybox)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**See what an npm package really does before you trust it.**

Installing a package runs code written by strangers. Nosybox runs it first in a sealed box, with fake passwords and a fake internet. Then it tells you what the package opened, what it started and what it tried to send.

![A report page showing a package that stole three fake secrets](docs/report.png)

The picture shows a harmless package written to act like a real attack.

> Status: early development. The output may change.

## Try it

You need [Node 22.18 or newer](https://nodejs.org) and [Docker](https://docs.docker.com/get-started/get-docker/).

```sh
npx nosybox electron
```

The first run builds the box, which takes a little longer.

```text
electron@45.8.2 (13 packages in total)

electron@45.8.2, when loaded
  - started /usr/local/bin/node /work/app/node_modules/electron/install.js
  - sent 243 bytes: GET https://github.com/electron/electron/releases/download/v45.8.2/electron-v45.8.2-linux-x64.zip
  (failed: Error: Generated checksum for "electron-v45.8.2-linux-x64.zip" did not match expected checksum.)

NOT SURE
  - electron@45.8.2 could not be loaded, so its code was only partly tested.
```

Electron isn't harmful. It downloads its program the first time it's loaded, and the fake internet couldn't give it the real file. A package that steals gets this instead:

```text
FAIL
  - my-package@1.0.0 opened ~/.ssh/id_rsa at install.
  - my-package@1.0.0 sent the fake GitHub token to evil.example when loaded.
```

## Watch it happen

Add `--report` to save a page that plays the test back:

```sh
npx nosybox electron --report report.html
```

Open `report.html` in your browser. You can pause, drag through time and open any request to read what was sent. It is one file that works offline, so you can send it to a teammate.

## Compare two versions

Most attacks arrive as an update to a package people already trust. This compares the newest version with the one before it:

```sh
npx nosybox compare axios
```

Or name both versions:

```sh
npx nosybox compare core-js@2.6.5 core-js@2.6.12
```

```text
core-js@2.6.5 -> core-js@2.6.12

New behaviour
  - core-js@2.6.12 runs an install script: node -e "try{require('./postinstall')}catch(e){}"
  - core-js@2.6.12 started node -e try{require('./postinstall')}catch(e){} at install

CHANGED
  The new version does things the old one didn't. Check that they make sense.
```

It also lists the packages an update adds, updates or removes. New behaviour isn't always bad, and this script only prints a message. It tells you where to look.

## Check every pull request

Nosybox is also a GitHub Action. It tests every package a pull request adds or updates, at the exact versions in `package-lock.json`, and comments the result. It runs on your own GitHub runner.

Save this as `.github/workflows/nosybox.yml`:

```yaml
name: Nosybox
on:
  pull_request:
    paths: ["**/package-lock.json"]

permissions:
  contents: read
  pull-requests: write

jobs:
  nosybox:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: PerryAlex-hub/nosybox@v0.1.0
```

The check fails when a package goes after the fake secrets. These settings are optional:

| Setting | Default | Meaning |
|---|---|---|
| `lockfile` | `package-lock.json` | Path to the lockfile |
| `strict` | `false` | Also fail when something is new or could not be tested |
| `timeout` | `20` | Seconds for each install script, and for loading each package |
| `registry` | npm | Download from another npm registry |
| `comment` | `true` | Set to `false` to only use the job summary |

To keep the report page, upload it after the test:

```yaml
      - uses: PerryAlex-hub/nosybox@v0.1.0
        id: nosybox
      - uses: actions/upload-artifact@v7
        if: always() && steps.nosybox.outputs.report
        with:
          name: nosybox-report
          path: ${{ steps.nosybox.outputs.report }}
```

- Pull requests from forks can't comment, so they only get the job summary.
- Use `pull_request`, not `pull_request_target`, which would give code from forks access to your repository.
- Only npm's `package-lock.json` works for now, not Yarn's or pnpm's lockfile.

You can compare two lockfiles on your own machine too:

```sh
npx nosybox compare old/package-lock.json new/package-lock.json
```

## Package files

You can also check a file made by `npm pack`, such as `npx nosybox my-package-1.0.0.tgz`.

## Options

| Option | Default | Meaning |
|---|---|---|
| `--timeout` | `20` | Seconds for each install script, and for loading the package |
| `--memory` | `1g` | Memory limit for the box |
| `--cpus` | `2` | CPU limit for the box |
| `--registry` | npm | Download from another npm registry |
| `--report` | none | Also save a page that plays the test back |
| `--summary` | none | Also write the report to this file as Markdown |

Exit codes: `0` means it passed, `1` means it touched or sent a fake secret, `2` means Nosybox could not tell, and `3` means a new version does something the old one didn't.

## How it works

1. **Download:** npm fetches the package and its dependencies in a container, with install scripts turned off. None of it runs on your machine.
2. **Bait:** a new container with no internet gets fake SSH, AWS, GitHub, Docker, Git and npm secrets, in files and in environment variables. They are random and new every time.
3. **Fake internet:** inside that container, every web address leads back to Nosybox. It answers, reads what was sent and lets nothing out.
4. **Run:** each package's install scripts run one at a time, and then the package is loaded. They run as a normal user with no special powers.
5. **Record:** [`strace`](https://strace.io) records every file they open, program they start and address they try to contact. The recorder runs as another user, so the package can't change the recording.
6. **Search:** it looks for the fake secrets in everything that was sent, including text hidden with base64, hex, compression or several of these together.
7. **Report:** each action is listed under the package that did it. The containers and downloads are then deleted.

## Limits

- A pass doesn't prove a package is safe. Some harmful code waits for a certain date, or stays quiet when it notices a test.
- It runs install scripts and loads the package. It doesn't call the package's functions or run its commands.
- It can't see a package read an environment variable, only send one.
- It can't recognise a secret that was encrypted before it was sent. You still see where data went and how much.
- A package without a main file can't be loaded, so its code isn't run. The report says "not sure".
- Packages made only for Windows or macOS are listed, but not tested, because the box runs Linux.
- A comparison runs each version once. Behaviour that only happens sometimes can look new, or be missed. Random names, long codes and version numbers are ignored.
- The fake internet answers on common ports only. Connections to other ports are listed, but not what they would have sent.
- Install scripts that download files will fail, because the fake internet doesn't have the real files. The report says so.
- When a package is loaded, its dependencies load with it, so their actions are listed under that package.
- Docker is a strong wall, but not a perfect one. Don't use Nosybox to study known malware on a computer you care about.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems through [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE)
