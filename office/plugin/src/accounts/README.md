# Worker accounts

`parseAccounts(text, nicknames)` returns only account IDs, tool kind, a user nickname or ordinal label, active
state, and usage. Unavailable usage is the literal `unknown`; zero percent is valid. When a tool has saved
accounts but none is active, Orca's system default login is shown as `system-<kind>`. The test fixture uses
placeholder emails and personal metadata on purpose, to exercise the output allowlist.

`parseTerminals(text)` and `mapTerminalAccounts(terminals, paneText, accounts)` join a full `ptyId` to the
version 2 pane key. The map is keyed by the terminal `handle`. Missing Codex pane mappings stay absent; they
do not fall back to the active Codex account. Claude and Antigravity use the active account of their kind.

`createCommandRunner(execFile?)` wraps Node's `execFile` with fixed Orca arguments, no shell, an 8 second
timeout and a 1 MiB cap per output stream. It returns a discriminated result with sanitized error codes.
`readAccountSnapshot({ run, readPaneAccounts, now }, nicknames)` composes the parsers with injected command,
file-text and clock sources and keeps partial results after source failures.

## Shape decisions and limits

- The CLI envelope is `{ ok, result: { terminals: [...] } }` with string `agentIdentity`, `handle`, `ptyId`
  and numeric `lastOutputAt`. Bare arrays and `{ terminals: [...] }` are also accepted.
- Account limits come from `result.rateLimits` for the active provider, the inactive Claude and Codex lists,
  and Antigravity's per-account list. A reported `usageMetadata.readingAccount.accountId` wins over assuming
  the limits belong to the active account.
- Only the 300 and 10080 minute aggregate windows are used. `resetsAt` is the earliest reset in Unix ms.
- `stale` means the provider marked the data stale or returned an error alongside usable percentages.

Run `npm run test:accounts`, or `npm test` for all suites.
