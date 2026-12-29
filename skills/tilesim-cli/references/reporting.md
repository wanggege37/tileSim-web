# TileSim reporting templates

For personal sites, identify the HTTPS origin and owner-only visibility. Exclude credentials, terminal pairing codes, cookies and authorization headers. Do not imply that a run link grants access.

Start with the answer in the user's language. Keep the required fields for the matching workflow. Put context shared by all rows above the table and source fields shared by all rows below it.

## Parameter plan or validation

Put the site URL directly below the outcome. State the scenario, requested fidelity, and submission state (proposed, validated, or submitted). Label validation scope accurately. A successful local schema check is separate from Bridge admission.

Use the following table only for a parameter plan or a successful validation. For failed validation, use the rejection table below.

| Parameter          | Given or proposed value | Result              | Allowed values and unit  |
| ------------------ | ----------------------- | ------------------- | ------------------------ |
| Maximum batch size | `<value>`               | `<status or error>` | `<site-published range>` |

For failed validation, use this table for the rejected fields and copy each JSON Pointer verbatim from the error or matching field descriptor:

| Parameter | Field path (JSON Pointer)                | Given value | Violated rule | Allowed values and unit           |
| --------- | ---------------------------------------- | ----------- | ------------- | --------------------------------- |
| `<name>`  | `<instancePath or request_json_pointer>` | `<value>`   | `<rule>`      | `<applicable full range or enum>` |

Read `experiment fields` if the validation error lists only one bound. If the descriptor is unavailable, label the bound as partial. State whether a run was submitted. A proposed correction is not validated until it has been checked.

## Run details and metrics

For each run, report the site URL, scenario, run ID and relevant submitted settings. Use distinct labels for these fields:

| Field                         | Reads from                                                                                                           |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Run status                    | `run get` or `run wait` status                                                                                       |
| Requested fidelity            | The saved request or run metadata                                                                                    |
| Resolved fidelity             | The reported entries in `reports.run.resolved_fidelity_profile`, including downgrades or coverage gaps when relevant |
| DES completion (for DES runs) | `reports.run.multi_granularity_profile.des_completion_state`                                                         |
| Report status and coverage    | `reports.run.status`, the reported range, and the report's claim scope                                               |

Use the actual field value or explain its absence. A partial report can accompany a completed run and complete DES. A DES completion state does not supply a resolved fidelity tier. Summarize relevant limits in the user's language, such as the observed range and the scope of synthetic evidence.

Every reported metric in a single-run reply goes in this three-column table. Keep the Source column and copy the field names below for the common metrics you report.

| Metric                            |      Result | Source                                                        |
| --------------------------------- | ----------: | ------------------------------------------------------------- |
| Completed requests (requests)     |   `<count>` | `runtime-summary.complete_events`                             |
| End-to-end simulated latency (µs) | `<latency>` | `reports.run.summary.end_to_end_latency_us`                   |
| Network records (records)         |   `<count>` | `reports.run.summary.fabric_record_count`                     |
| Throughput (requests/s)           |    `<rate>` | `metrics.summary.throughput_requests_per_second`              |
| Tail attribution (ps and share)   |   `<score>` | `tail-cause-chain.attribution_ranking[].score_ps` and `share` |

Preserve verified zeros. For partial or failed runs, provide the observed reason and omit unsupported metrics or mark them unavailable. If replay was requested, report the actual saved path, size in bytes and SHA-256 verification outcome. If missing or unverified, explain why.

## Baseline comparison

Immediately after the outcome, add a labeled line with the actual site URL. Before the table, state the scenario, what changed, the common workload and topology, and requested and resolved fidelity. Include the run status, DES completion and report coverage for each row or state shared values once.

| Configuration | Origin            | Run ID     | Run status | Completed requests | Latency (µs) | Δ vs. baseline (µs / %) |
| ------------- | ----------------- | ---------- | ---------- | -----------------: | -----------: | ----------------------: |
| Baseline      | `<new or reused>` | `<run ID>` | `<status>` |          `<count>` |  `<latency>` |                       — |
| Variant       | `<new or reused>` | `<run ID>` | `<status>` |          `<count>` |  `<latency>` |               `<delta>` |

Below the table, include two lines:

- **Metric sources** — Map each metric to its source field using the single-run table above. Compute the difference as variant minus baseline. A zero baseline leaves the percentage undefined.
- **Run accounting** — State the count of newly accepted runs and the count included in the comparison. Flag failed or incomparable runs and explain their exclusion.

## Adaptive exploration

State the objective, eligibility constraints, and allowed values. Explain what evidence led to each candidate. Label every row with its origin and include the run ID, status, objective and eligibility.

| Round | Candidate     | Why selected          | Origin            | Run ID and status |    Objective value | Eligible              |
| ----- | ------------- | --------------------- | ----------------- | ----------------- | -----------------: | --------------------- |
| 1     | `<baseline>`  | Establish baseline    | `<new or reused>` | `<ID and status>` | `<value and unit>` | `<yes/no and reason>` |
| 2     | `<candidate>` | `<prior observation>` | `<new or reused>` | `<ID and status>` | `<value and unit>` | `<yes/no and reason>` |

Report three distinct facts in the summary: budget usage (number of unique new accepted runs / maximum submissions), runs considered (including reused runs), and the reason for stopping. Check the budget against the per-run origins. If a supplied stop label disagrees with the records, flag the discrepancy and preserve the verified count. List any untested allowed values and all ties among the best eligible tested results. State the tie-breaking rule if selecting one. If no run qualifies, explain which constraint was missed.

## Connection failure

State the endpoint attempted, observed failure and whether anything was submitted. If the site is unknown, ask for the approved HTTPS origin or the port of the separate local desktop Bridge. Do not request credentials.

## Files for review and reuse

When requested, save a Markdown report, a CSV table for comparison, and JSON evidence in the user's working directory. Use unique names for runs or a user-selected output folder. Preserve existing files unless the user authorized replacement.

In CSV, put units in column names and include the run ID and source field. Quote fields containing commas, quotes, or line breaks and double embedded quotes. Preserve unavailable values with an explicit reason. Keep original large JSON integers losslessly and preserve raw artifact bytes when exporting verified artifacts.

For exploration, maintain the candidate ledger as well as the summary. Link the actual saved paths in the response and note which replay files passed size and SHA-256 verification.

## Physical KV handoff and report modes

Cite the run ID, artifact and JSON pointer with units. For registered dense_pd_handoff read
metrics /system_summary/pd_disaggregation for handoff_record_count (physical transfers),
handoff_ready_event_count (request joins) and decode_wait_for_handoff_ps (sum of arrival-to-ready
intervals including prefill). Read /request_metrics for kv_pd_handoff_wait_ps and kv_bytes_migrated.
Check execution-replay /fabric/timeline and runtime-events /events for the last rank delivery and
kv_handoff_ready. Prefill produces the first token. Never add overlapping chunk durations or infer
that chunking is faster. Preserve historical zeros and distinguish fixed-delay PD.
The synthetic example is uncalibrated. With request_metrics_only, replay and attribution are
omitted by design. A raw device_wait_ps of zero in that mode cannot establish the absence of device waits. Use History to rerun with full reports. To change options open /experiment,
choose Registered workload, select a layout and run preflight. Only the signed-in workbench
submits these options. Do not place them in anonymous scenario requests.
