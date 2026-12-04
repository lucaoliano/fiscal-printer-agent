# Local API v1

The agent listens on `http://127.0.0.1:<port>` (default port `47821`, configurable). All paths are under `/api/v1`. This
document describes what `src/agent/http.ts` implements; tests are in `src/agent/http.test.ts`. User-facing messages
(`detail`) are meant to be shown to the shop operator: Italian by default, English on request (see
[Message language](#message-language)).

## Access rules

Checked in this order on every request:

1. **Host**: the `Host` header must be `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>`; otherwise `403 HOST_NOT_ALLOWED`
   (protects against DNS rebinding).
2. **Origin**: if the request has an `Origin` header (a browser), it must be in the allowed-origins list; otherwise
   `403 ORIGIN_NOT_ALLOWED`. Allowed origins get `Access-Control-Allow-Origin: <origin>`, `Vary: Origin` and
   `Access-Control-Expose-Headers: Idempotent-Replay`. Requests without `Origin` (not a browser) need only the token.
   Origins in settings are `https://host[:port]` (no path); `http` is accepted only for `localhost` / `127.0.0.1`.
3. **Preflight**: `OPTIONS` answers `204` with `Access-Control-Allow-Methods: GET, POST, OPTIONS`,
   `Access-Control-Allow-Headers: Authorization, Content-Type, Idempotency-Key`, `Access-Control-Max-Age: 600`, and
   `Access-Control-Allow-Private-Network: true` when the request asks for it.
4. **Token**: every endpoint except `GET /api/v1/health` requires `Authorization: Bearer <token>`; otherwise
   `401 UNAUTHORIZED` with `WWW-Authenticate: Bearer`.

Request bodies must be `application/json` (`415 UNSUPPORTED_MEDIA_TYPE` otherwise), at most 256 KiB (`413 PAYLOAD_TOO_LARGE`),
valid JSON (`400 VALIDATION`). Unknown fields are rejected. Responses carry `Cache-Control: no-store`.

## Errors

Errors are `application/problem+json`:

```json
{
  "type": "about:blank",
  "title": "Conflict",
  "status": 409,
  "detail": "Messaggio per l'operatore (italiano, o inglese con Accept-Language).",
  "code": "OPERATION_OUTCOME_UNKNOWN"
}
```

| status | `code`                                   | meaning                                                                                                             |
| :----- | :--------------------------------------- | :------------------------------------------------------------------------------------------------------------------ |
| 400    | `VALIDATION`                             | invalid body, invalid key in the path                                                                               |
| 400    | `IDEMPOTENCY_KEY_REQUIRED`               | missing or malformed `Idempotency-Key`                                                                              |
| 400    | `CONFIG`                                 | invalid configuration                                                                                               |
| 401    | `UNAUTHORIZED`                           | missing or wrong token                                                                                              |
| 403    | `HOST_NOT_ALLOWED`, `ORIGIN_NOT_ALLOWED` | see access rules                                                                                                    |
| 404    | `NOT_FOUND`                              | unknown path, or unknown operation key                                                                              |
| 409    | `OPERATION_IN_PROGRESS`                  | an operation with this key is running (extra: `operationStatus`)                                                    |
| 409    | `OPERATION_OUTCOME_UNKNOWN`              | the previous operation with this key has an unknown outcome: reconcile it, do not repeat (extra: `operationStatus`) |
| 409    | `NOT_UNKNOWN`                            | `resolve` on an operation that is not in the `unknown` state                                                        |
| 413    | `PAYLOAD_TOO_LARGE`                      |                                                                                                                     |
| 415    | `UNSUPPORTED_MEDIA_TYPE`                 |                                                                                                                     |
| 422    | `KEY_REUSED`                             | the key was used for another kind of operation or with different content                                            |
| 500    | `INTERNAL`                               | unexpected error (details only in the agent log)                                                                    |

Printer errors add `outcome` (`not_sent` | `rejected` | `unknown`) and `retryable` (boolean):

| status | `code`                                                                   |
| :----- | :----------------------------------------------------------------------- |
| 503    | `NOT_CONFIGURED`, `BUSY`, `OFFLINE`                                      |
| 409    | `PAPER_OUT`, `COVER_OPEN`, `UNKNOWN_OUTCOME`                             |
| 422    | `REJECTED`                                                               |
| 400    | `VALIDATION`                                                             |
| 501    | `UNSUPPORTED` (the printer does not support refunds, voids or X reports) |

`outcome: "unknown"` means the command was sent and the result is not known: never repeat it blindly.

### Message language

The text of `detail` (and nothing else) depends on the request's `Accept-Language` header. **Italian is the default.**
English is used when the best language the client asks for among the supported ones (`it`, `en`; highest q-value, then
first listed) is `en`: `en`, `en-US`, `en-US,en;q=0.9`, `fr, en;q=0.8`. A missing, unsupported (`fr`, `*`), malformed or
oversized (more than 512 characters) header gives Italian; it never causes an error. Entries with `q=0` are ignored.

Statuses, `code`, `outcome`, `retryable`, `operationStatus`, response shapes and idempotency behavior are identical in both
languages. Problem responses also carry `Content-Language: it` or `en` (additive). `Accept-Language` is a CORS-safelisted
request header: browsers can send it without a preflight.

The language is not part of the request's identity: the same `Idempotency-Key` replayed with a different `Accept-Language` is
the same operation (one emission). Replays return the stored successful `result` as it is (it contains no message text).
The operation journal stores error messages in Italian, whatever the language of the request that caused them; `GET
/api/v1/operations/{key}` returns that stored text in its `error.message`. Clients should rely on `code`, not on the text.

Some printer-originated details (for example the reason a printer gives for refusing a refund) are passed through as the
printer library reports them and are not translated.

## Read endpoints

### `GET /api/v1/health` (no token)

```json
{ "status": "ok", "version": "0.1.0", "apiVersion": 1 }
```

`apiVersion` was added in 0.1.0; clients should treat it as optional.

### `GET /api/v1/info`

```json
{
  "configured": true,
  "driver": {
    "id": "custom-rt",
    "label": "Custom RT (Q3X-F, Kube II-F, Big Plus)"
  },
  "capabilities": {
    "refund": true,
    "void": true,
    "lottery": true,
    "xReport": true,
    "testPrint": true,
    "rtStatus": true,
    "voucher": true,
    "nonFiscal": true
  },
  "agentVersion": "0.1.0",
  "apiVersion": 1
}
```

When no printer is configured: `configured: false`, `driver: null`, `capabilities: null`. `agentVersion` and `apiVersion` are
additive fields.

### `GET /api/v1/status`

```json
{ "state": "ready", "paperNearEnd": false, "fiscalDayOpen": true }
```

`state` is one of `ready`, `busy`, `offline`, `paper_out`, `cover_open`, `error`. `fiscalDayOpen`, `journalNearEnd` and
`journalFull` (electronic journal running out / full) are present only if the printer reports them. If a command is in flight the answer is `busy` without queueing. `503 NOT_CONFIGURED` without a printer.

### `GET /api/v1/rt-status`

State of the fiscal recorder (RT), read from the printer. Needs the token like every endpoint except `health`.

```json
{
  "state": "ready",
  "isRT": true,
  "inService": true,
  "trainingMode": false,
  "serialNumber": "99IEB000000",
  "inServiceSince": "2024-03-15",
  "journal": { "usedPercent": 42.5, "nearEnd": false, "full": false },
  "transmission": {
    "ok": true,
    "errorCodes": { "application": "000", "http": "200", "xml": "000" }
  }
}
```

- `state`: `ready` (data below), `busy` or `offline`. Same rule as `/status`: if a command is in flight the answer is `busy`
  **without queueing and without reading the printer**; if the printer does not answer it is `offline` (HTTP 200, like
  `/status`). In both cases every other field is `null` (`journal` keeps its three fields, all `null`).
- Each part is read on its own: a part that fails or cannot be interpreted is `null` while the others are still returned.
  If the link drops, the remaining reads are skipped. If nothing at all could be read, the error of the first read is returned (a link failure shows as `offline`).
- `trainingMode: true` means the printer is in training mode: documents issued then have no fiscal value.
- `serialNumber`: letters and digits only (up to 16), `null` otherwise. It is returned only to the authenticated client and
  never written to the agent log. `inServiceSince`: `YYYY-MM-DD`, `null` if missing or not a real date.
- `journal.usedPercent`: 0-100 with one decimal, `null` if not a finite number in range. `nearEnd` / `full`: electronic
  journal running out / exhausted.
- `transmission`: last transmission to the tax authority. `ok` is `false` if any error code is non-zero (HTTP codes `2xx`
  count as success), `true` if the printer reports success and no error, `null` if the answer does not tell. The whole
  object is `null` if the answer was empty. Codes are 1-3 letters or digits, `null` when empty; they are the printer's own
  codes, not raw printer text.
- What to do about transmission errors, or a nearly full journal, is a question for your own tax consultant or the printer's
  technician; the agent only reports what the printer says.
- `501 UNSUPPORTED` if the driver cannot read the status (`capabilities.rtStatus` is `false`), `503 NOT_CONFIGURED` without a
  printer. The read does not use `Idempotency-Key` and is not journaled (it emits nothing).

## Operations (idempotent)

All `POST` operations require the header `Idempotency-Key`: 8 to 128 characters from `A-Z a-z 0-9 . _ : -` (for example the
sale id). Semantics:

- First request with a key: executed once on the printer, serialized with all other operations (one at a time).
- Same key, same content, already completed: `200` with the stored result and the header `Idempotent-Replay: true`. Nothing is
  printed again.
- Same key while the first is running: `409 OPERATION_IN_PROGRESS`.
- Same key after an unknown outcome (timeout, lost connection, agent crash): `409 OPERATION_OUTCOME_UNKNOWN` until reconciled.
- Same key after a definite failure (`not_sent` / `rejected`): the operation may be repeated, also with corrected content.
- Same key with different content, or for a different operation kind: `422 KEY_REUSED`.

The journal (`journal.jsonl` in the data folder) survives restarts; an operation that was running when the agent died becomes
`unknown`.

### `POST /api/v1/receipt`

```json
{
  "lines": [
    {
      "description": "Articolo",
      "quantity": 1,
      "unitPriceCents": 1000,
      "vatRatePercent": 22
    }
  ],
  "payments": [{ "method": "cash", "amountCents": 1000 }],
  "lotteryCode": "ABCD1234",
  "fiscalCode": "RSSMRA80A01H501U",
  "footerLines": ["Grazie"]
}
```

- `lines`: 1 to 200. `description` 1-200 printable characters; `quantity` > 0, at most 99999, at most 3 decimals;
  `unitPriceCents` integer 1 to 99999999 (VAT included); `vatRatePercent` 0 to 100, at most 2 decimals.
- Total = sum of `round(quantity * unitPriceCents)` per line, between 1 and 99999999.
- `payments`: 1 to 8, `method` is `cash`, `card`, `voucher` (only if `capabilities.voucher`) or `other`, `amountCents` integer >= 1. Payments must cover the total; a payment
  before the last must not already reach the total; an excess is allowed only as change on a final `cash` payment. The agent
  orders non-cash payments first, cash last.
- `lotteryCode` (optional): 8 uppercase alphanumerics. `fiscalCode` (optional): 16 uppercase alphanumerics (format only).
  `footerLines` (optional): up to 6 lines of 1-48 characters.

Response `200`: the driver result plus the agent-computed total:

```json
{
  "totalCents": 1000,
  "documentNumber": 12,
  "zReportNumber": 8,
  "issuedAt": "2026-01-15T10:30:00Z"
}
```

`documentNumber`, `zReportNumber` and `issuedAt` are present when the printer returns them.

### `POST /api/v1/refund`

```json
{
  "reference": {
    "zReportNumber": 8,
    "documentNumber": 12,
    "date": "2026-01-15",
    "deviceSerial": "ABC123"
  },
  "lines": [
    {
      "description": "Articolo",
      "quantity": 1,
      "unitPriceCents": 1000,
      "vatRatePercent": 22
    }
  ]
}
```

`reference`: positive integers up to 99999999, `date` `YYYY-MM-DD`, `deviceSerial` 1-16 letters or digits (the serial of the
printer that issued the original document). Response: same shape as `/receipt` results. `501 UNSUPPORTED` if the printer
cannot do refunds.

### `POST /api/v1/void`

```json
{
  "reference": {
    "zReportNumber": 8,
    "documentNumber": 12,
    "date": "2026-01-15",
    "deviceSerial": "ABC123"
  }
}
```

Response: same shape as `/receipt` results. `501 UNSUPPORTED` if the printer cannot void.

### `POST /api/v1/z-report`

Empty body (or `{}`). Closes the fiscal day. Response: `{ "zReportNumber": 9 }` (field present if returned by the printer).

### `POST /api/v1/x-report`

Empty body (or `{}`). Response: `{}`. `501 UNSUPPORTED` if the printer cannot print X reports.

### `POST /api/v1/test-print`

Empty body (or `{}`). Prints a short **non-fiscal** document: the application name, local date and time, a line saying it is
a non-fiscal test print and that the printer is responding. No customer data, no fiscal value, no change to fiscal totals; the
printer's training mode is not used. The text is in the language of `Accept-Language` (`it` by default). Response:
`{ "printedAt": "2026-01-15T10:30:00.000Z" }`.

It is an idempotent operation like the others: `Idempotency-Key` required, one key prints at most once (a repeat is a replay),
it is serialized with every other command, and it is journaled with `kind: "test-print"`. A failure is always reported as
definite (`not_sent` / `rejected`, never `unknown`): nothing fiscal can have been issued, and the agent closes a non-fiscal
document left open before the next command. `501 UNSUPPORTED` if the printer cannot do it (`capabilities.testPrint` is `false`).

### `POST /api/v1/non-fiscal`

Prints a **non-fiscal** document with text chosen by the web app (for example a gift receipt without prices, or the receipt
of a gift voucher). It never touches fiscal totals. Only if `capabilities.nonFiscal`.

```json
{
  "lines": ["SCONTRINO REGALO", "Montatura", "Cambio entro il 15/02/2026"],
  "barcode": "2900000000018"
}
```

- `lines`: 1 to 100 texts of 1-200 printable characters (no control characters, so no escape sequences). The driver wraps them
  to the printer's columns and replaces characters outside ASCII (accents are removed, typographic quotes and the euro sign
  are transliterated, anything else becomes `?`).
- `barcode` (optional): an EAN-13 code, 13 digits with a correct check digit, printed after the text with its digits below.

Response: `{ "printedAt": "2026-01-15T10:30:00.000Z" }`. It is an idempotent operation like the others: one key prints at most
once; it is journaled with `kind: "non-fiscal"` (the journal never stores the text). A failure is always reported as definite
(`not_sent` / `rejected`, never `unknown`): nothing fiscal can have been issued. Part of the paper may nevertheless have come
out, so repeating after a failure can leave a second, incomplete or identical copy. `501 UNSUPPORTED` if the printer cannot do it.

## Operations journal

### `GET /api/v1/operations/{key}`

`key` follows the same pattern as `Idempotency-Key`. Returns the record without the internal request hash, or `404 NOT_FOUND`:

```json
{
  "key": "sale-0001",
  "kind": "receipt",
  "status": "unknown",
  "updatedAt": "2026-01-15T10:30:00.000Z",
  "error": { "code": "UNKNOWN_OUTCOME", "message": "…", "outcome": "unknown" }
}
```

`kind`: `receipt`, `refund`, `void`, `z-report`, `x-report`, `test-print`, `non-fiscal`. `status`: `running`, `unknown`, `completed`, `failed`.
`result` is present when completed (or resolved as printed); `error` when failed or unknown.

### `POST /api/v1/operations/{key}/resolve`

Manual reconciliation of an operation in the `unknown` state, after someone checked what the printer actually issued.

```json
{ "printed": true, "result": { "documentNumber": 12, "zReportNumber": 8 } }
```

or `{ "printed": false }`. When `printed` is `true`, `result` is required (an object of at most 10 number or string fields);
when `false`, `result` must be omitted. Other fields are rejected. Response: the updated record. `printed: false` makes the key
usable again; `printed: true` stores the result so that repeats become replays. `409 NOT_UNKNOWN` if the operation is not in the
`unknown` state, `404 NOT_FOUND` if the key does not exist.
