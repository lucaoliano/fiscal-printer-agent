# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows
[Semantic Versioning](https://semver.org/) (pre-1.0: minor versions may change behavior).

## [Unreleased]

## [0.1.0] - 2026-11-28

First public import. Not yet validated on real hardware.

### Added

- Tray agent exposing a local REST API v1 on `127.0.0.1` (token, allowed origins, `Idempotency-Key`, persistent
  operation journal with manual reconciliation of operations whose outcome is unknown).
- Driver for Custom RT printers (Q3X-F, Kube II-F, Big Plus) through `@lucaoliano/custom-fiscal-printer`, over TCP or
  serial, with a «Protocollo» setting (Custom / Custom DLL; Custom DLL is experimental).
- Settings window (Italian UI): printer model and connection, port, allowed origins, access token.
- `agentVersion` and `apiVersion` fields in `GET /api/v1/info`, and `apiVersion` in `GET /api/v1/health` (additive).
- Automatic updates through `update.electronjs.org` (Windows; macOS opt-in for signed builds), installed only while the
  agent is idle. Can be disabled with `FISCAL_AGENT_DISABLE_UPDATES=1`.
- No default application menu or developer tools in the installed app; minimal menu on macOS and an editing
  context menu in text fields.
- CI (lint, typecheck, tests, packaging) and a release workflow for Windows (Squirrel) and macOS (zip).

[Unreleased]: https://github.com/lucaoliano/fiscal-printer-agent/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/lucaoliano/fiscal-printer-agent/releases/tag/v0.1.0
