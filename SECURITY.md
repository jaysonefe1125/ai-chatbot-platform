# Security & Repo Hygiene

## Rules for this repo

1. **No auto-running editor config.** `.vscode/tasks.json` with `runOn: folderOpen`, `.vscode/launch.json` from other projects, and similar are rejected by CI. Don't commit `.vscode/` unless reviewed.
2. **No hidden code.** No source line over 1,000 characters (minified build output goes to `dist/`, which is git-ignored). No `eval`, `new Function`, `child_process`, or remote-payload loaders in source.
3. **Review dependencies.** Commit lockfiles, review new packages, run `npm audit`, prefer few dependencies.
4. **Secrets never in git.** Use `.env.local` (ignored) and the host's secret store. Rotate on any suspicion.
5. **Protect the account.** 2FA on GitHub and the hosting provider, fine-grained tokens with minimal scope, branch protection on `main`, require PR review, enable secret scanning and signed commits.
6. **Line endings are normalized** via `.gitattributes` so whole-file rewrites can't hide changes in a diff.
7. **Untrusted code:** don't run `npm install`, `vercel dev`, or open-and-trust a folder you haven't read.

## Reporting

Report vulnerabilities privately to the maintainer. Do not open public issues for security problems.
