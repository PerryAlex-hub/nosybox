# Working rules

## Identity
- Author and committer of every commit: `Perry Alex <ifechinwokedi@gmail.com>` (GitHub: PerryAlex-hub).
- No AI author, co-author trailers, session links or "generated with" footers in commits or PRs.

## Branches
- `main`: releases only. `dev`: integration. Never commit directly to `main`.
- Flow: work branch -> `dev` -> `main`, through pull requests.
- Starting out: one work branch (`feat/foundation`) can hold a lot of work. Later: one small branch per piece of work.

## Open source standard
- MIT licence, full README, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY, CHANGELOG, issue and PR templates, CI.
- GitHub description and topics set. Semantic version tags and releases.

## Cost
- Everything must run free: on the user's machine or in their own CI. No hosted servers.

## Teaching
- The owner is learning. Build one stage, then stop and teach it before the next one:
  what was built, why and how the code works.
- Assume TypeScript/Node knowledge. Explain Linux, Docker and security ideas from the basics.
- End each stage with something to run, something to break and questions to answer.

## Code style
- TypeScript, with no runtime dependencies, so it can be published to npm.
- No comments unless extremely necessary. When one is needed, keep it to one short sentence that explains why.
- Teaching goes in chat, not in code comments.

## Product
- Package code only ever runs in the sealed box, never on the user's machine and never with internet access.
- Never use real secrets as bait. Test with harmless packages written here, never real malware.
- Users can set time, memory and CPU limits.
- Claim only what a test shows. A pass never means a package is safe.
