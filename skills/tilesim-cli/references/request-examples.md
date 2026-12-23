# TileSim request examples

Use these as shapes for the current Bridge. For direct simulations pass the JSON to `run simulate --input request.json`. Use `--validate-only` for validation without execution. Only persistent workspace submissions use `experiment fields`, `experiment validate` and idempotency keys.

## Standard run

```json
{
  "scenario_id": "s1_des_example",
  "fidelity_policy": "des"
}
```

## Small parameter override

```json
{
  "scenario_id": "s1_des_example",
  "fidelity_policy": "des",
  "overrides": {
    "runtime": {
      "max_batch_size": 4,
      "batch_scheduler": "fifo",
      "kv_capacity_tokens": 8192
    }
  }
}
```

The example changes runtime policy while keeping the built-in workload and topology. The live descriptor remains authoritative for allowed values.

## Parameter comparison plan

Keep one baseline request and create one variant per allowed value. For persistent submissions give every candidate a distinct idempotency key. Record the request JSON beside its run ID so the result can be reproduced.

| Candidate | One changed field          | Fixed inputs                           | Stop condition     |
| --------- | -------------------------- | -------------------------------------- | ------------------ |
| Baseline  | none                       | scenario, workload, topology, fidelity | baseline completes |
| Variant A | `runtime.max_batch_size=4` | same as baseline                       | result is terminal |

## Custom workload or topology

Start from `experiment template --scenario-id <id>`, then copy only the supported `runtime_trace` and `topology` fields into `custom_inputs`. The template response itself is reference data and may contain top-level fields the create-run schema does not accept.

Before submitting, check that every request participant exists in the topology, TP matches its participants, links connect the required domains, and KV capacity covers the requested tokens.

## Exploration contract

Write the exploration request in plain language with these four parts:

1. Objective, such as minimizing end-to-end simulated latency.
2. Eligibility, such as all requests must complete and fidelity must be DES.
3. Search space, such as `max_batch_size` in `1, 2, 4, 8`.
4. Budget and stopping rule, such as at most three submissions or stop once latency is below a threshold.

Do not claim an untested value is best. Report the best eligible tested candidate and list values that were not tested.
