# Contributing

Thanks for helping. Read [AGENTS.md](AGENTS.md) first: it lists the rules (API contract, idempotency, privacy, tests).

## Setup

Requirements: Node.js 24 (see `.nvmrc`; the printer library needs >= 22.13) and npm.

The printer library `@lucaoliano/custom-fiscal-printer` is published on GitHub Packages, which requires authentication even
to read public packages. Create a GitHub personal access token (classic) with the `read:packages` scope and add it to your
**user** `~/.npmrc` (never to the repository):

```
//npm.pkg.github.com/:_authToken=YOUR_TOKEN
```

The repository `.npmrc` already maps the `@lucaoliano` scope to `https://npm.pkg.github.com`.

```sh
npm install
npm start            # run the tray agent in development (F12 opens developer tools)
```

For a throwaway data folder: `FISCAL_AGENT_DATA_DIR=/tmp/fpa-dev npm start`.

## Checks

```sh
npm run lint && npm run typecheck && npm test
npx electron-forge package     # smoke-test the package
```

`npm run lint:fix` applies the formatter (oxfmt) and the safe lint fixes. Tests use Vitest; the Custom driver is also tested
against the emulator shipped with the printer library (`src/agent/drivers/custom.emulator.test.ts`), so no hardware is needed.

## Adding a driver

A driver translates the agent's neutral operations into the protocol of one printer family. The HTTP API does not change.

1. Implement `FiscalPrinterDriver` and describe it with a `DriverDescriptor` (see `src/agent/driver.ts`):
   - `id`, `label`, `fields` (the settings form is generated from `fields`: `text`, `number`, `select`, `serial-port`,
     with `visibleWhen`), `parseConfig(raw)` (validate and throw `ConfigError` with an Italian message naming problem and fix)
     and `create(config, { logger })`.
   - `capabilities` (`refund`, `void`, `lottery`, `xReport`): the API answers `501 UNSUPPORTED` for what is not supported.
   - Throw `DriverError(code, outcome, message)` with the right `outcome`: `not_sent` (nothing printed, safe to retry),
     `rejected` (the printer refused, nothing printed) or `unknown` (the command left and the result is not known: never retry
     blindly). Anything unclassified is treated as `unknown`.
   - Never log receipt contents or customer data.
2. Register it in `src/main.ts`: `registry.register(createMyDescriptor())` (see `src/agent/registry.ts`).
3. Add tests next to the driver, including hostile and failure cases (timeouts mid-command, malformed answers, invalid
   configuration). `src/agent/testing.ts` has a `FakeDriver` for core tests.
4. Document it in both READMEs.

## Pull requests

Keep changes focused, update `CHANGELOG.md` under _Unreleased_, keep `docs/api.md` in sync with any API change, and make sure
the checks above pass. Report security issues privately (see [SECURITY.md](SECURITY.md)).

## Releasing (maintainer)

1. Update the version in `package.json` and `CHANGELOG.md`, commit.
2. Tag `vX.Y.Z` (or `vX.Y.Z-beta.1` for a prerelease) and push the tag: the `Release` workflow builds Windows (Squirrel) and
   macOS (zip) and publishes a GitHub Release. The tag must match `package.json`.

Optional signing secrets (skipped cleanly when absent): `WINDOWS_CERTIFICATE_PFX_BASE64` + `WINDOWS_CERTIFICATE_PASSWORD`;
`MACOS_CERTIFICATE_P12_BASE64` + `MACOS_CERTIFICATE_PASSWORD` + `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID`.
