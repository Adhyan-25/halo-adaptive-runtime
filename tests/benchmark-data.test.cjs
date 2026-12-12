const test = require("node:test");
const assert = require("node:assert/strict");
const data = require("../web/benchmark-data.js");
const catalogue = require("../web/model-catalogue.js");

// Synthetic measurements for tests only.
const make = changes => ({
  modelId: "fixture:alpha", modelVersion: "v1", effort: "low", benchmark: "Fixture eval",
  benchmarkVersion: "2026.1", taskSet: "fixed prompts", runConditions: "Frozen prompt; no tools",
  metric: "performance", metricName: "Pass rate", unit: "%", status: "complete",
  sourceUrl: "https://example.invalid/fixture", verifiedOn: "2026-12-08", reuse: "Synthetic test fixture",
  expectedSamples: 10, sampleSize: 10, value: 60, ...changes
});
const validate = (...rows) => data.validateDataset({ schemaVersion: 1, rows });
const cost = changes => make({ metric: "api_cost", metricName: "API equivalent", unit: "USD/task", value: 0.01, ...changes });

test("validates versions, provenance, samples, metric units and duplicate keys", () => {
  assert.throws(() => data.validateDataset({ schemaVersion: 2, rows: [] }), /version 1/);
  assert.throws(() => validate(make({ sourceUrl: "javascript:alert(1)" })), /HTTPS/);
  assert.throws(() => validate(make({ sourceUrl: "https://name:pass@example.invalid" })), /HTTPS/);
  assert.throws(() => validate(make({ verifiedOn: "2026-02-29" })), /verification date/);
  assert.throws(() => validate(make({ reuse: "" })), /reuse/);
  assert.throws(() => validate(make({ sampleSize: 9 })), /every expected sample/);
  assert.throws(() => validate(cost({ unit: "tokens/task" })), /USD\/task/);
  assert.throws(() => validate(make({ value: 101 })), /valid value/);
  assert.throws(() => validate(make(), make({ value: 61 })), /Duplicate/);
});

test("effort series contain gaps for unsupported, missing, timed-out and partial measurements", () => {
  const rows = validate(make(),
    make({ effort: "off", status: "unsupported", value: null, sampleSize: 0 }),
    make({ effort: "minimal", status: "missing", value: null, sampleSize: 0 }),
    make({ effort: "medium", status: "timed_out", value: null, sampleSize: 3 }),
    make({ effort: "high", status: "incomplete", value: 70, sampleSize: 6 }),
    make({ effort: "xhigh", status: "incompatible", value: 75 }),
    make({ effort: "max", value: 80 }));
  assert.deepEqual(data.effortSeries(rows)[0].values, [null, null, 60, null, null, null, 80]);
});

test("normalizes like-for-like costs against a positive baseline and preserves zero measurements", () => {
  const [base, high, zero, partial, other] = validate(cost(), cost({ effort: "high", value: 0.025 }),
    cost({ effort: "off", value: 0 }), cost({ effort: "medium", status: "incomplete", sampleSize: 7, value: 0.02 }),
    cost({ benchmarkVersion: "2026.2", value: 0.03 }));
  const rows = [base, high, zero, partial, other];
  assert.deepEqual(data.normalizeCosts(rows, base).map(point => point.ratio), [1, 2.5, 0, null]);
  for (const invalid of [null, zero, partial, make(), { ...base, value: null }]) {
    assert.deepEqual(data.normalizeCosts(rows, invalid), []);
  }
});

test("joins performance and cost only for the same evaluation, exact model version and effort", () => {
  const score = make();
  const rows = validate(score, cost(),
    cost({ modelVersion: "v2", value: 0.03 }),
    cost({ effort: "high", value: 0.025 }),
    cost({ runConditions: "Tools enabled" }),
    cost({ taskSet: "Different prompts" }),
    cost({ expectedSamples: 20, sampleSize: 20 }),
    make({ effort: "high", status: "incomplete", sampleSize: 2, value: 85 }));
  assert.equal(data.groups(rows).size, 4);
  assert.deepEqual(data.performanceCosts(rows, data.groupKey(score), data.metricKey(score), data.metricKey(cost())),
    [{ label: "fixture:alpha · v1 · low", performance: 60, cost: 0.01 }]);
});

test("catalogue exposes imported metadata without replacing it on an invalid import", () => {
  assert.equal(catalogue.importBenchmarks(JSON.stringify({ schemaVersion: 1, rows: [
    make({ metric: "provider_credit_rate", metricName: "List credit rate", unit: "credits/request", value: 2 }),
    make({ metric: "subscription_usage", metricName: "Observed usage", unit: "messages/task", value: 1 })
  ] })), 2);
  assert.throws(() => catalogue.importBenchmarks("not JSON"), /valid JSON/);
  const rows = catalogue.benchmarkMetadata({ modelId: "fixture:alpha", modelVersion: "v1" });
  assert.deepEqual(rows.map(row => row.metric), ["provider_credit_rate", "subscription_usage"]);
  assert.equal(catalogue.benchmarkMetadata({ modelId: "fixture:alpha", modelVersion: "v2" }).length, 0);
});
