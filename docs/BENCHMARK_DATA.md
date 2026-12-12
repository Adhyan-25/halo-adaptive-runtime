# Reasoning effort benchmark data

Open **Performance explorer** on the [reasoning effort page](../web/effort.html). Import a local JSON file up to 2 MB with at most 2,000 rows. It replaces the current view for this page session. **Clear import** restores any bundled data. The file stays on the device and the explorer can run without a provider connection.

## Version 1 format

The top-level object has `schemaVersion: 1` and a `rows` array. HALO currently bundles an empty array. Test fixtures contain synthetic measurements and are excluded from production assets.

| Field | Meaning |
| --- | --- |
| `modelId`, `modelVersion` | HALO catalogue ID such as `provider:model`, plus the exact snapshot or build tested. |
| `effort` | One of `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`. Record the actual provider setting and map only documented equivalents. Preserve any mapping details in the conditions. |
| `benchmark`, `benchmarkVersion`, `taskSet` | Benchmark name, release or revision, and the exact task subset, including a revision or fingerprint when available. |
| `runConditions` | Shared comparable protocol. Record the endpoint/pricing basis, prompt and scoring revisions, repeat design, tool access, sampling settings, token and time limits, and how usage and cost are measured. Use a distinct group for any material difference. |
| `metric`, `metricName`, `unit` | Category, exact measurement definition, and unit. |
| `sampleSize`, `expectedSamples` | Number of measured samples and number planned. Complete measurements require all planned samples. Set measured samples to zero when there are none. |
| `status` | `complete`, `missing`, `unsupported`, `timed_out`, `incomplete`, or `incompatible`. |
| `value` | Finite nonnegative number for complete measurements. Use `null` for unavailable rows. A sourced partial or incompatible value may appear in the source table, but is excluded from charts. Percentage values must be between 0 and 100. |
| `sourceUrl`, `verifiedOn`, `reuse` | Public HTTPS provenance, verification date (`YYYY-MM-DD`), and the license, permission, or basis for recording the measurement. Provide a link rather than importing rows when reuse is unclear. HALO validates the format, not the source’s accuracy or legal status. |

### Metric categories

| Category | Example interpretation |
| --- | --- |
| `performance` | A pass rate in `%` or a named score in points. |
| `task_tokens` | Measured average input, output, or total tokens in `tokens/task`. Use distinct metric names for each definition. |
| `api_cost` | Sourced API-equivalent cost in `USD/task`. Document observed usage and pricing assumptions. |
| `provider_credit_rate` | Published credit rates using the provider’s own units. These appear in the source table only. |
| `subscription_usage` | Observed use of a subscription allowance using the provider’s own units. These can be charted independently of tokens. |

HALO groups by benchmark, version, task set, run conditions, and planned sample count. A plotted series uses a single metric definition and unit. Unsupported or absent efforts appear as gaps, including between known measurements. The heatmap divides each complete API-equivalent cost by the chosen complete, strictly positive baseline. A measured zero is a valid numerator. The scatter plot joins only complete performance and API-equivalent cost rows for the same model snapshot and effort in the selected evaluation.

Rate cards alone cannot establish measured task consumption. For example, OpenAI documents how reasoning tokens count toward output billing. For a cost comparison, the evaluation must still provide observed usage and an applicable price basis. [OpenAI reasoning API guide](https://developers.openai.com/api/docs/guides/reasoning)

For future routing work, `HaloCatalogue.benchmarkMetadata({ modelId, modelVersion })` returns the imported or bundled rows with provenance and status. The current router does not use these records to rank models.
