---
name: tilesim-cli
description: Operate a TileSim Bridge through its CLI. Use for parameterized simulations, experiment comparisons, bounded experiment exploration, capability discovery, run management, or verified results and replay.
---

# TileSim CLI

The downloadable toolkit includes a portable CLI at `tools/tilesim-cli/tilesim.mjs` inside this Skill's folder. If present, run it with Node.js 20.3+ and an absolute path so it works from the user's project directory. Otherwise use `tilesim` if installed, or run the same relative path from the tileSim-web checkout with the project's dependencies installed.

## Connect to a personal workspace

For a task delegated to a local Agent, start a new interactive CLI child with writable stdin and separate stdout/stderr. Use the absolute path to this Skill's `tools/tilesim-cli/tilesim.mjs`. Keep that process alive for the whole task. Do not use a browser login, another terminal's authorization, or credentials from chat.

- Use the exact origin the user selected on the site's `/skill` page. For the institute's TileSim HTTP trial the command is `node <absolute-cli-path> --base-url http://10.26.65.251:5175 --http-trial --agent auth login`. Only use HTTP when the user has selected the private trial. The alias h1.syscall.cn is a landing page. Use the numeric origin shown after the redirect. Warn that HTTP exposes commands, credentials and results. Do not send sensitive data.
- For HTTPS use `node <absolute-cli-path> --base-url https://<approved-host> --agent auth login`. Never bypass TLS checks, scan ports or switch to another site on failure.
- Show the user the exact approval link printed by this CLI on stderr. It contains a public challenge. Ask them to open it in their own browser within two minutes, check the account and approve read-only access for queries or manage access for submitting experiments. Never approve your own request. Never request a password, Cookie, token, or grant. If the process exits, the link is obsolete.
- Wait for `Agent CLI ready.` and verify the returned account and scope. Send one command per line to the same stdin, beginning with `site doctor`. Parse JSON on stdout, check stderr for errors. Use input files in the user's working directory. Never pass another base URL inside this process. Only perform actions the user requested. End with `exit` to revoke. Approval lasts up to ten minutes. The user can revoke all grants on the site. If the environment cannot keep a process alive, offer the manual terminal flow.
- The CLI can act only on that user's data. No sharing, administration or server-side Agent routes are available. Plan experiments locally and call the permitted CLI commands.

For manual terminal use, omit `--agent`. The user enters the terminal's pairing code on `/skill`, checks the account and scope in the terminal, then types `confirm`. A separate local desktop Bridge accepts a user-supplied loopback origin with `--base-url` or `TILESIM_BASE_URL` (omit `/api`). Ask for the site if unknown.

Keep each run ID, idempotency key, and downloaded artifact associated with its site. Read `site catalog` for current scenarios and modes. Use `commands` or `<group> <command> --help` for actual command names, parameters and effects.

## Choose the workflow

- Start every task with `site doctor`, then read `site catalog` when the scenario or fidelity is unknown. This separates an unavailable site from an invalid experiment.
- Use the standard built-in request for one ordinary run. Use `experiment validate` before a write when the user is still deciding on parameters.
- Use `overrides` for a small parameter change on a built-in scenario. Use `custom_inputs` for request, token, participant, TP, or topology changes. Use a Trace package only when the catalog says that package is available.
- For two or more configurations, freeze the workload, topology, and requested fidelity first. For adaptive exploration, require an objective, eligible-result constraints, allowed values, and a maximum number of submissions before the first write.
- After a write, keep the original request and idempotency key. Follow the returned run ID through `run wait`, reports, artifacts, and replay. Do not create another run to recover an uncertain response until the original key has been inspected.

## Prepare and submit

See [request examples](references/request-examples.md) for standard runs, overrides, custom-input preparation, and a bounded exploration plan.

- For an available built-in scenario with its standard settings, start with `{"scenario_id":"<id>"}`. For example, `{"scenario_id":"s1_des_example"}` uses that scenario's built-in DES defaults. For an explicit fidelity change, check the scenario's allowed values in `experiment fields`.
- For custom inputs, use `experiment fields` for the create-run shape. `experiment template --scenario-id <id>` returns reference data such as `runtime_trace` and `topology`. Copy the required values into the corresponding create-run fields instead of submitting the template response as the request. Preserve the user's phases, tokens, request counts, placement, and fidelity. Verify that participating device IDs exist and agree with TP, domain links provide the required routes, and KV capacity covers the intended workload.
- Run `experiment validate --input request.json` for local schema validation and a live descriptor revision check. Check descriptor predicates for conditional fields. Bridge submission performs semantic checks. Schema rejection can occur before the descriptor is fetched. For a field error, use `experiment fields` to get the applicable type, units, full bounds or allowed values when the error output supplies only the violated bound. Use a CLI build matching the site's schema when revisions differ.
- For a Trace package, use `trace list` and `trace inspect --package-id <id>`. Use the published ID in `trace_package_id`. This mode is exclusive with custom inputs, overrides and design-space candidates. An unavailable catalog requires a configured package directory and eligible package on the target site.
- For operator replacement, use `operator describe` to check modes, model and admission status, then `operator validate --input request.json` on the actual request. Revalidate after changing the input or target revision.
- Submit once with `run create --input request.json --idempotency-key <stable-key>`. Use a separate key for each distinct intended experiment. Preserve the original request and key when retrying an uncertain submission. HTTP 409 requires inspecting the conflict before proceeding. For a formal design-space manifest use `experiment design_space` with the same input and key options, then retrieve the run's `design-space` artifact.

## Parameterized runs, comparison and exploration

- Use `overrides` for published adjustments to a built-in scenario. For example, `{"scenario_id":"s1_des_example","fidelity_policy":"des","overrides":{"runtime":{"max_batch_size":4}}}` changes the batch limit. The live descriptor defines supported fields, units and ranges. To change request count, token lengths, TP or the device list, use `custom_inputs.runtime_trace` and `custom_inputs.topology` when supported. Use the scenario template as the starting point for both inputs. Overlays and custom inputs are mutually exclusive.
- For a controlled comparison, keep the scenario, workload, topology and fidelity fixed except for the requested variables. Record each run ID and effective parameter values. Verify that existing baseline evidence matches the intended baseline before reusing it. Report baseline and variant metrics in the same units and label absolute or percentage changes. A zero baseline has no percentage change. Exclude failed or incomparable runs from ranking and state why.
- For autonomous exploration, use the user's objective, constraints, allowed values and run budget. Clarify missing bounds that affect submissions. Choose a baseline, then let measured results determine the next candidate within those bounds. Keep a record of candidates, run IDs, outcomes and why each next candidate was selected. Use one idempotency key per candidate, and count accepted runs, including failures, against the submission budget. Wait for each result before choosing an adaptive next step. Stop at the budget, user-defined stopping rule, or a blocking failure. Report the best eligible tested configuration and the evidence scope. Use the Bridge design-space workflow when the user requests its formal manifest and S6 screening semantics.
- Do not silently widen the search. If a user gives only a goal but no range or budget, ask for those limits. If a candidate is rejected, record it against the budget only when the Bridge accepted the submission, and explain whether it was excluded from ranking.

## Observe and manage

- Use `run list` to locate a run and `run get --run-id <id>` for current status and diagnostics. `run events --run-id <id> --last-event-id 1` resumes SSE after event 1. `run wait --run-id <id> --timeout 300` returns a terminal run or a resumable wait result.
- Exit 2 is a command, validation, or HTTP error. Inspect the Bridge code, field path, and retryability. For 429, wait for available capacity before resending the same request and key. Exit 3 from `run wait` is a terminal failure, cancellation or incomplete run. Exit 4 ends the local wait, so resume by run ID. A terminal `cli_timeout` is the server execution limit and cannot be extended with the CLI wait timeout. `route_unavailable` calls for checking the topology and the reported communication step.
- Rename, cancel or delete only when requested for the selected run. Rename takes `{"run_name":"New name"}` via `--input`. Cancel takes a separate idempotency key and JSON containing `run_id`, `backend_identity`, and `schema_set_revision` from the verified run context. Recheck stale identity errors. Follow cancellation with `run get` or `run wait` and distinguish `confirmed_cancelled`, `already_terminal` and `cancel_unknown`. Delete terminal runs after retrieving any requested evidence.

For multi-run work, save the site URL, planned inputs, key, and known run ID in a local ledger. Record each run's origin (new in this task or reused), acceptance, and terminal result. Count each newly accepted run ID once against the submission budget, including accepted failures. Reused runs, rejected submissions, and retries returning the same ID add zero. If asked to resume, recover each known run by ID. For an uncertain create response with no ID, replay the exact original request with its original key when appropriate. [See the recovery checklist](references/recovery.md).

## Read evidence

- Use `report list --run-id <id>` for outcomes and `artifact list --run-id <id>` for per-file availability. `artifact get --run-id <id> --artifact-id <artifact>` verifies raw bytes against the manifest before parsing. `replay read --run-id <id> --output replay.json` verifies and writes the original bytes to a new file.
- When available, read completed requests from `complete_events` in the `runtime-summary` artifact and network records from `reports.run.summary.fabric_record_count` in `report list`. Prefer these fields to counting items in a different replay stream. Extract requested fields locally when a report or replay is large.
- Distinguish zero records, expected absence, rejected artifacts and partial coverage. Preserve picosecond and byte counters with lossless JSON. A completed run may carry partial evidence. Report requested and resolved fidelity and preserve the provenance and claim scope.
- `calibration rules` reads the evidence map. `calibration examples --operation runWeek7CalibrationExample` and `--operation runWeek7OrchestrationExample` execute the site's fixed examples. Their output applies to those fixtures. `agent describe` reports current provider and orchestration availability. Browser-only workflows use the browser.

## Present results

Read the matching [reporting template](references/reporting.md) before reporting any validation or run result. Lead with the outcome in the user's language. Use a compact Markdown table for several parameters, metrics, or runs. Before sending, check the fields for that workflow:

For validation and run replies, put the actual site URL in a labeled line immediately after the outcome. For failed validation, use the rejection table with a `Field path` column. Copy the exact JSON Pointer for each failed field. Confirm each path appears in the draft before sending.

- **Run results:** site URL, scenario, run ID, relevant submitted settings, run status, requested and reported resolved fidelity, DES completion for DES runs, and report status or coverage. Label run status, DES completion, and report coverage separately. For one run, use the template's three columns: metric, result with unit, and source field. For multiple runs, end the table with a “Metric sources” line mapping every reported metric to its field. Report effective settings only with evidence. Preserve verified zeroes and mark missing values with a reason.
- **Comparison or exploration:** label each row as newly submitted or reused. Report newly accepted submissions and runs included in the analysis as separate counts. Use the run ledger over a prose summary if they disagree. For exploration, report budget used and limit, why the work stopped, untested candidates, and all ties within the eligible set.
- **Validation or connection failure:** state whether anything was submitted. For validation, include the failing field path, given value, violated rule and full applicable range when available. If the site is unknown, ask for its approved origin.
- **Requested artifacts:** link actual saved paths and state the size and SHA-256 verification outcome for replay. Keep raw JSON in artifacts unless requested.

When the user requests files, use the export guidance in the reporting templates. Save Markdown summaries and CSV comparisons alongside JSON evidence and any replay, then link the saved files. Preserve units, source fields, and run IDs in exported tables.
