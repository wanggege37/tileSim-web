# Recovering TileSim runs

| What you see                                       | What to do                                                                                                                               |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Unknown endpoint                                   | Confirm the approved HTTPS origin or local desktop port.                                                                                 |
| TLS failure                                        | Stop and ask the site operator to verify the hostname, certificate chain and trust configuration.                                        |
| HTTP 401                                           | Have the user pair again in their own terminal and verify the same site and account before resuming.                                     |
| HTTP 403                                           | Check the scope. Only the user can approve manage access. Admin and Agent APIs remain unavailable.                                       |
| Bridge is reachable but the request schema differs | Check `site doctor` and use the toolkit from the target deployment before submitting.                                                    |
| A field fails validation                           | Report the field, supplied value, and allowed type or range. Validate again after correcting it.                                         |
| HTTP 429                                           | Wait for a free slot, then retry the same request with the same key.                                                                     |
| Network interruption during submission             | Keep the exact request and key. If a run ID is known, query it. Otherwise use the same key if retrying. Stop and inspect a 409 conflict. |
| `run wait` exits 4                                 | Resume waiting by run ID. Use the returned event ID when resuming SSE.                                                                   |
| Terminal `cli_timeout` or `route_unavailable`      | Report the backend reason. For a route failure, check participants and links. An increased local wait cannot change a server timeout.    |
| Replay missing or checksum mismatch                | Report that replay is unavailable or could not be verified. Keep the verified metrics and their sources.                                 |

For comparisons and adaptive exploration, store a simple table or JSON file with a row per candidate. Record the fixed experiment inputs and the planned comparison before submitting.

| Candidate | Request file    | Idempotency key  | Run ID          | Status            | Objective and eligibility             |
| --------- | --------------- | ---------------- | --------------- | ----------------- | ------------------------------------- |
| Baseline  | `baseline.json` | `<original key>` | `<ID if known>` | `<actual status>` | `<measured result or missing reason>` |

Record the origin (new or reused) and acceptance alongside each row. A newly accepted failed run still uses a slot in the budget. Reuse, a rejected submission, and a retry returning the same run ID add zero. Read back known run IDs before choosing another candidate. Publish this table after each round when the chat supports progress updates.
