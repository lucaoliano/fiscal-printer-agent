# fiscal-printer-agent

[Italiano](README.it.md)

A small tray agent (Electron) that exposes a **local REST API on `127.0.0.1`**. A web app running in the browser calls it to
print fiscal receipts, refunds, voids and Z/X reports on **Italian RT fiscal printers** (registratori telematici). The first
supported family is **Custom RT** (Q3X-F, Kube II-F, Big Plus) through
[`@lucaoliano/custom-fiscal-printer`](https://github.com/lucaoliano/custom-fiscal-printer). The agent runs on the computer
at the till, talks to the printer over Ethernet or serial/USB, and keeps an append-only journal so a receipt is never
printed twice.

> **Status: pre-1.0.** Not yet validated on real hardware. The «Custom DLL» protocol is experimental. Expect breaking changes
> between minor versions until 1.0.

## Disclaimer

This is an unofficial, independent project, **not affiliated with, endorsed by or supported by Custom S.p.A.** or any
printer manufacturer. It is provided "as is", without warranty of any kind (see [LICENSE](LICENSE)). The certified fiscal
device is the RT printer; this software only sends it commands. Whether and how you may use it in your business, and what
your obligations are (fiscal, tax, privacy), are questions to ask your own consultant: do not take anything here as
legal or tax advice.

## Install

Download the latest release from the [Releases page](https://github.com/lucaoliano/fiscal-printer-agent/releases):

- **Windows**: run `Setup.exe` (Squirrel installer). The agent starts at every login and lives in the system tray.
- **macOS**: unzip and move the app to Applications (development/testing use; the build may be unsigned, in which case macOS
  will ask you to confirm the first launch).

Build from source: see [CONTRIBUTING.md](CONTRIBUTING.md).

## Configuration

Click the tray icon (or «Impostazioni…» in its menu) to open the settings window. It opens by itself the first time, or
when something needs attention. The interface (tray, settings, dialogs) follows the system language: Italian if it is your
preferred language, English otherwise. The local API answers with Italian messages by default and English when the request
sends `Accept-Language: en` (see [docs/api.md](docs/api.md)).

| Setting         | Notes                                                                                                                                                                                                                |
| :-------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Printer model   | Currently «Custom RT».                                                                                                                                                                                               |
| Connection      | Ethernet (IP address and port, default 9100) or serial/USB (port and baud rate).                                                                                                                                     |
| **Protocollo**  | `Custom` or `Custom DLL`. It must be the same value programmed in the printer, menu (910) PARAMETRI COMUNICAZ. → PROTOCOLLO. Custom DLL is experimental.                                                             |
| Payment ids     | Optional: payment form numbers (1-10) programmed in the printer for «card», «voucher or gift card» and «other».                                                                                                      |
| Agent port      | Default `47821`, range 1024-65535.                                                                                                                                                                                   |
| Allowed origins | Web app addresses allowed to call the agent from a browser, one per line, e.g. `https://app.example.com` (https only; http only for `localhost`). Empty by default: no browser can call the agent until you add one. |
| Access token    | Random secret that the web app sends as `Authorization: Bearer <token>`. Regenerating it invalidates the old one immediately.                                                                                        |

Use «Verifica collegamento» to test the printer. Settings are stored in `settings.json` in the data folder (readable only by
your user).

### Import from RX Configurator (read only)

In the settings window, the «Import settings» button reads the XML settings export of
RX Configurator and proposes the connection (channel, IP address, port, baud rate), the protocol and the card and other
payment methods. The file is only read, in the main process: nothing is written to the printer, nothing is saved
automatically (you review the filled form and press «Save»), and its content is not copied, logged or sent to the window
(only the proposal is). Files over 2 MB, non-UTF-8 files and files with DOCTYPE, comments or processing instructions are
refused. Importing starts again from the saved values in the printer fields: unsaved changes in those fields must be entered again. If the file has no usable payment methods, the «card» and «other» menus stay on «— none —», and saving removes an index already saved.

- If the file says CUSTOM DLL, that protocol is proposed as it is. NONE and XON-XOFF are not supported: choose the protocol by hand.
- The channel «automatic» in the file leaves the choice open: if the file has an IP address, the form starts from Ethernet
  with the IP and port filled in (you can switch to serial). If DHCP is on in the file, the IP address may no longer be valid.
- The card and other payment methods are two drop-down lists with the file's usable payment methods (electronic for «card»,
  non-electronic for «other»). «Card» starts from CARTA DI CREDITO, otherwise from the first electronic method; «other» starts from PAGAMENTO GENERICO
  when present, otherwise from «— none —». A message asks you to review them. Which flags to choose and how to match them to your web app's payment
  methods are questions for your own consultant.

### Environment variables

| Variable                         | Effect                                                                                                    |
| :------------------------------- | :-------------------------------------------------------------------------------------------------------- |
| `FISCAL_AGENT_DATA_DIR`          | Folder for `settings.json`, `journal.jsonl` and `agent.log`. Default: the application's user-data folder. |
| `FISCAL_AGENT_DISABLE_UPDATES=1` | Turns automatic updates off.                                                                              |
| `FISCAL_AGENT_MACOS_SIGNED=1`    | Allows automatic updates on macOS. Set it only for builds that are signed and notarized.                  |

## Local API

Summary: `GET /api/v1/health | info | status | rt-status`, `POST /api/v1/receipt | refund | void | z-report | x-report | test-print | non-fiscal`,
`GET /api/v1/operations/{key}`, `POST /api/v1/operations/{key}/resolve`. Full reference: [docs/api.md](docs/api.md).

```sh
curl -X POST http://127.0.0.1:47821/api/v1/receipt \
  -H "Authorization: Bearer $TOKEN" -H "Idempotency-Key: sale-0001" -H "Content-Type: application/json" \
  -d '{"lines":[{"description":"Item","quantity":1,"unitPriceCents":1000,"vatRatePercent":22}],
       "payments":[{"method":"cash","amountCents":1000}]}'
```

## Security model

- **Loopback only**: the server binds to `127.0.0.1`, not to the shop network.
- **Token**: every endpoint except `health` requires the bearer token (constant-time comparison).
- **Allowed origins and Host check**: browsers are accepted only from configured origins, and only with a loopback `Host`
  header (DNS rebinding protection). Private Network Access preflights are answered.
- **Idempotency-Key**: each operation carries a key. The same key never prints twice: repeats return the stored result. If
  the outcome is unknown (timeout, crash), the key is blocked until someone checks what the printer issued and calls
  `resolve`.
- **No customer data in logs**; the journal keeps keys, kinds, statuses and result numbers only.
- The settings window is a sandboxed page with a minimal IPC; developer tools and reload are disabled in installed builds.

Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).

## Updates

Installed builds check for updates a short time after start and every 6 hours, through
[update.electronjs.org](https://update.electronjs.org) (GitHub Releases), and download in the background. Windows is
supported; macOS only for signed and notarized builds with `FISCAL_AGENT_MACOS_SIGNED=1`. Updates are off in development
builds and with `FISCAL_AGENT_DISABLE_UPDATES=1`. Because the agent drives a fiscal printer, it **never restarts by itself**:
when an update is downloaded the tray shows «Aggiornamento pronto: si installa al prossimo avvio» and «Riavvia e aggiorna», which
refuses while a command is running or while any operation is pending or has an unknown outcome. Otherwise the update is applied
the next time the agent starts. The tray entry «Verifica aggiornamenti» runs a check right away (only present when updates are enabled). A failed check (offline, release not published yet) is only a line in `agent.log`.

## Code signing (maintainers)

Release builds are signed only if the secrets exist in the GitHub repository; otherwise they are built unsigned. See
[CONTRIBUTING.md](CONTRIBUTING.md#releasing-maintainer). Whether you need signed binaries for your deployment is a question
for your IT consultant.

## License

[MIT](LICENSE) © 2026 Luca Oliano
