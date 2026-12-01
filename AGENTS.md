# fiscal-printer-agent — Rules for agents and developers

Electron tray agent that exposes a local REST API (`127.0.0.1`) so a web app can print fiscal receipts on Italian RT fiscal
printers. Custom RT is the first driver (through `@lucaoliano/custom-fiscal-printer`). Pre-1.0, not yet validated on real hardware.

## Layout

- `src/main.ts` main process (tray, settings window, IPC, updater wiring); `src/preload.ts` + `src/renderer.ts` settings UI.
- `src/agent/` the core, free of Electron: `agent.ts` (driver + mutex + journal), `http.ts` (local API), `validation.ts`
  (request parsing), `journal.ts` (append-only operation journal), `runtime.ts` (settings + driver + server),
  `driver.ts` (driver contract), `registry.ts`, `drivers/custom.ts`.
- `src/updater.ts` auto-update logic (pure decisions + a thin wiring over Electron's `autoUpdater`); `src/app-menu.ts` menus.
- `docs/api.md` documents the HTTP API exactly as implemented; keep it in sync with `http.ts` and its tests.

## Rules

- **Do not change the local HTTP API contract** (paths under `/api/v1`, request/response shapes, token, `Idempotency-Key`,
  journal semantics) in a breaking way: a web app depends on it. Additive fields are fine; update `docs/api.md` and the tests.
- **Idempotency and the journal must not be weakened.** One key = at most one emission. An error the driver did not classify is
  an unknown outcome and is never retried blindly. Corrections to the journal are append-only (manual `resolve`).
- **Every change to the printing or fiscal flow needs tests, including hostile inputs** (malformed JSON, oversize bodies,
  wrong types, unknown fields, control characters, reused keys, concurrent requests, unauthorized origins/hosts).
- **Never log customer data or document contents** (descriptions, fiscal codes, lottery codes, amounts per receipt, tokens).
  Log codes, keys and counts only.
- **Security defaults stay strict**: loopback only, bearer token (constant-time comparison), allowed origins, `Host` check
  against DNS rebinding. Do not add a "disable security" switch.
- **Updates must be safe**: `quitAndInstall` only through `canInstallNow` (no command in flight, nothing pending or unknown in
  the journal). A failing update check never crashes the agent and never shows an error to shop staff.
- **Language**: UI copy and user-facing messages exist in Italian and English, in one typed catalog
  (`src/agent/messages.ts`, rendered with `src/agent/i18n.ts`; a missing translation is a compile error, and tests check
  both languages use the same parameters). The app UI (tray, dialogs, menus, settings window) follows the system language
  (Italian if preferred, else English). HTTP API messages are Italian by default and English when `Accept-Language` asks for
  it; code, status and shapes never change with the language. Errors in the core carry a message key (`msg(...)`) and are
  rendered at the edge; do not build user-facing text with template strings, add a catalog entry. Messages name the problem
  and the fix, without internal names (no enum values, permission names or stack traces). Log messages stay as they are
  (not user-facing). Code, comments, docs and rules files in English; existing Italian comments may stay.
- **Legal points** (tax, fiscal, privacy) are written as questions for one's own consultant, never as asserted obligations
  (in both languages).
  The certified fiscal device is the RT printer; this software is not.
- **Follow the existing patterns**; flag inconsistencies instead of half-migrating a module.
- **No secrets in the repository**: no tokens, certificates, `.npmrc` auth lines, real shop data, VAT numbers, serial numbers
  or real IP addresses (use documentation addresses such as `192.168.1.50`).
- Keep dependencies pinned as in `package.json`; commit the lockfile.

## Verification (CI runs the same)

```sh
npm run lint        # oxlint + oxfmt --check   (npm run lint:fix to fix)
npm run typecheck   # tsc --noEmit
npm test            # vitest
npx electron-forge package
```

## Environment variables

`FISCAL_AGENT_DATA_DIR` (data folder), `FISCAL_AGENT_DISABLE_UPDATES=1`, `FISCAL_AGENT_MACOS_SIGNED=1`. Keep them
documented in both READMEs when adding or renaming one.
