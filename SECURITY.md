# Security policy

## Supported versions

This project is pre-1.0. Only the latest released version receives security fixes.

## Reporting a vulnerability

Please do **not** open a public issue. Report privately through GitHub Security Advisories:
<https://github.com/lucaoliano/fiscal-printer-agent/security/advisories/new>

Include the version, the steps to reproduce and, if possible, the impact. Do not include customer data, receipt
contents, real tokens or real fiscal printer serial numbers. You can expect an acknowledgement within a few days.

## Scope

In scope: the local HTTP API (authentication, origin and host checks, idempotency), the settings window and its IPC,
the updater, and the packaging. Out of scope: the firmware or the protocol of the fiscal printers, and the web
applications that call the agent.

## Security model in short

The agent listens on `127.0.0.1` only, requires a bearer token on every endpoint except `GET /api/v1/health`, accepts
browser requests only from configured origins and only with a loopback `Host` header (DNS rebinding), and refuses to
emit twice for the same `Idempotency-Key`. Details are in the README and in [docs/api.md](docs/api.md).
