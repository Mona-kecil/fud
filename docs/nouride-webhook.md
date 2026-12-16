# Nouride report webhook

Fud pushes scheduled reports to Nouride. Nouride forwards each one to the Owner on WhatsApp.

## Enable a schedule

The Owner asks Nouride to call two MCP tools on Fud.

- `set_report_schedule({ period, enabled })` turns `weekly`, `biweekly` or `monthly` on or off. It needs write access. Fud stores the caller's consent id, client id and grant generation.
- `list_report_schedules({})` lists enabled periods and each `lastSentThrough`.
- `get_account_status` returns `ownerId`. It equals the `ownerId` in every delivery, so Nouride can map a delivery to a WhatsApp chat.

A schedule stops when the Owner revokes or changes the connection in Fud Settings. Fud deletes it at the next send and sends nothing.

## Timing

All sends happen at 08:00 Asia/Jakarta. Cron runs every five minutes and catches up after a missed run.

| Period     | Sent             | Covers                                          |
| ---------- | ---------------- | ----------------------------------------------- |
| `weekly`   | Every Monday     | Previous Monday to Sunday                       |
| `biweekly` | Every 2nd Monday | Previous 14 days. Parity counts from 2026-01-05 |
| `monthly`  | The 1st          | The whole previous month                        |

Enabling a schedule does not send the report already due. The first delivery is the next one.

## Request

Fud sends `POST` to `NOURIDE_WEBHOOK_URL` with `Content-Type: application/json`. Without both `NOURIDE_WEBHOOK_URL` and `NOURIDE_WEBHOOK_SECRET`, Fud sends nothing.

Headers:

- `Idempotency-Key: report:<ownerId>:<period>:<through>`
- `X-Fud-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256>`

Body:

```json
{
  "ownerId": "user_01...",
  "period": "weekly",
  "from": "2026-09-07",
  "through": "2026-09-13",
  "whatsapp": "*Fud · Weekly (2026-09-07 to 2026-09-13)*\n...",
  "report": {
    "period": "weekly",
    "from": "...",
    "through": "...",
    "idr": {},
    "groups": [],
    "transactions": []
  }
}
```

`whatsapp` is ready to send as text. `report` is the `json` export of `export_report`. Amounts are integer hundredths. Dates are Asia/Jakarta. For an SVG card or CSV file, Nouride calls `export_report` over MCP with the Owner's token.

## Verify

1. Read `t` and `v1` from `X-Fud-Signature`.
2. Reject the request when `t` differs from the current time by more than five minutes.
3. Compute the hex HMAC-SHA256 of `<t>.<raw request body>` with the shared secret. Use the raw bytes, not re-serialized JSON.
4. Compare with `v1` in constant time.

## Respond and deduplicate

Return a 2xx status after Nouride accepts the delivery. Fud then records `through` as sent. Any other status makes Fud retry up to three times at 60 second intervals, and cron queues the report again after one hour.

Delivery is at least once. Nouride stores each `Idempotency-Key` and drops a repeat.
