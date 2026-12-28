# Changelog

This project follows [Semantic Versioning](https://semver.org).

## [0.1.0] - 2026-12-28

### Added

- `nosybox <package>` runs a package's install scripts and loads it in a sealed box, then reports what it did.
- Fake secrets that show when a package goes looking for real ones.
- Support for package files made by `npm pack`, and for other npm registries.
- A fake internet that shows what a package tries to send and where, and finds the fake secrets in it, even when they are disguised.
- `nosybox compare` shows what a new version does that the old one didn't.
- A GitHub Action that tests the packages a pull request adds or updates, and comments the result.
- `nosybox compare` also accepts two `package-lock.json` files, and `--summary` writes a Markdown report.
- `--report` saves a page that plays the test back.

[0.1.0]: https://github.com/PerryAlex-hub/nosybox/releases/tag/v0.1.0
