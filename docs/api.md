# Local API v1

The agent listens on `http://127.0.0.1:<port>` (default port `47821`, configurable). All paths are under `/api/v1`. This
document describes what `src/agent/http.ts` implements; tests are in `src/agent/http.test.ts`. User-facing messages
(`detail`) are in Italian and are meant to be shown to the shop operator.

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
  "detail": "Messaggio in italiano per l'operatore.",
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
    "xReport": true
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

`state` is one of `ready`, `busy`, `offline`, `paper_out`, `cover_open`, `error`. `fiscalDayOpen` is present only if the
printer reports it. If a command is in flight the answer is `busy` without queueing. `503 NOT_CONFIGURED` without a printer.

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
- `payments`: 1 to 8, `method` is `cash`, `card` or `other`, `amountCents` integer >= 1. Payments must cover the total; a payment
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

`kind`: `receipt`, `refund`, `void`, `z-report`, `x-report`. `status`: `running`, `unknown`, `completed`, `failed`.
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
