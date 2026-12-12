"use strict";

const HaloBenchmarkData = (() => {
  const EFFORTS = Object.freeze(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
  const STATUSES = Object.freeze(["complete", "missing", "unsupported", "timed_out", "incomplete", "incompatible"]);
  const METRICS = Object.freeze({
    performance: "Performance",
    task_tokens: "Observed tokens",
    api_cost: "API-equivalent cost",
    provider_credit_rate: "Provider credit rate",
    subscription_usage: "Subscription allowance used"
  });
  const STATUS_LABELS = Object.freeze({
    complete: "Complete", missing: "Unavailable", unsupported: "Unsupported", timed_out: "Timed out",
    incomplete: "Incomplete", incompatible: "Incompatible"
  });
  const MAX_ROWS = 2000;
  const MAX_BYTES = 2 * 1024 * 1024;
  const fields = [
    "modelId", "modelVersion", "effort", "benchmark", "benchmarkVersion", "taskSet",
    "runConditions", "metric", "metricName", "unit", "status", "sourceUrl", "verifiedOn", "reuse"
  ];

  const groupKey = row => JSON.stringify([
    row.benchmark, row.benchmarkVersion, row.taskSet, row.runConditions, row.expectedSamples
  ]);
  const modelKey = row => JSON.stringify([row.modelId, row.modelVersion]);
  const pointKey = row => JSON.stringify([row.modelId, row.modelVersion, row.effort]);
  const metricKey = row => JSON.stringify([row.metric, row.metricName, row.unit]);
  const modelLabel = row => `${row.modelId} · ${row.modelVersion}`;
  const pointLabel = row => `${modelLabel(row)} · ${row.effort}`;

  function validateDataset(dataset) {
    if (dataset?.schemaVersion !== 1 || !Array.isArray(dataset.rows) || dataset.rows.length > MAX_ROWS) {
      throw new Error("Expected a version 1 benchmark file with at most 2,000 rows.");
    }
    const seen = new Set();
    const rows = dataset.rows.map((input, index) => {
      const fail = message => { throw new Error(`Row ${index + 1}: ${message}`); };
      if (!input || typeof input !== "object" || Array.isArray(input)) fail("Expected a record.");
      const row = {};
      for (const field of fields) {
        const limit = field === "sourceUrl" ? 2000 : field === "runConditions" || field === "reuse" ? 1000 : 160;
        if (typeof input[field] !== "string" || !input[field].trim() || input[field].length > limit) {
          fail(`Invalid ${field}.`);
        }
        row[field] = input[field].trim();
      }
      if (!/^[a-z0-9][a-z0-9._-]*:[a-z0-9._~:/-]+$/i.test(row.modelId)) fail("Use a provider:model ID.");
      if (!EFFORTS.includes(row.effort)) fail("Unknown effort level.");
      if (!Object.hasOwn(METRICS, row.metric)) fail("Unknown metric category.");
      if (!STATUSES.includes(row.status)) fail("Unknown missing-data status.");
      if (row.metric === "api_cost" && row.unit !== "USD/task") fail("API-equivalent cost requires USD/task.");
      if (row.metric === "task_tokens" && row.unit !== "tokens/task") fail("Observed tokens require tokens/task.");
      let source;
      try { source = new URL(row.sourceUrl); } catch { fail("Invalid source URL."); }
      if (source.protocol !== "https:" || source.username || source.password) fail("Use a public HTTPS source URL.");
      const date = new Date(row.verifiedOn);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.verifiedOn) || !Number.isFinite(date.getTime()) ||
          date.toISOString().slice(0, 10) !== row.verifiedOn) fail("Use a real YYYY-MM-DD verification date.");
      const { sampleSize, expectedSamples, value } = input;
      if (!Number.isSafeInteger(sampleSize) || sampleSize < 0 ||
          !Number.isSafeInteger(expectedSamples) || expectedSamples < 1 || sampleSize > expectedSamples) {
        fail("Sample counts must be whole numbers with 0 ≤ sampleSize ≤ expectedSamples.");
      }
      const finiteValue = Number.isFinite(value) && value >= 0 && (row.unit !== "%" || value <= 100);
      if (row.status === "complete" && (!finiteValue || sampleSize !== expectedSamples)) {
        fail("Complete rows require a valid value and every expected sample.");
      }
      if (row.status !== "complete" && value !== null &&
          !(["incomplete", "incompatible"].includes(row.status) && finiteValue)) {
        fail("Unavailable rows must use null for value.");
      }
      Object.assign(row, { sampleSize, expectedSamples, value });
      const key = JSON.stringify([groupKey(row), pointKey(row), metricKey(row)]);
      if (seen.has(key)) fail("Duplicate measurement for this model, effort, evaluation and metric.");
      seen.add(key);
      return Object.freeze(row);
    });
    return Object.freeze(rows);
  }

  function parseDataset(text) {
    if (new TextEncoder().encode(text).length > MAX_BYTES) throw new Error("Benchmark files must be 2 MB or smaller.");
    let dataset;
    try { dataset = JSON.parse(text); } catch { throw new Error("Select a valid JSON file."); }
    return validateDataset(dataset);
  }

  function groups(rows) {
    const grouped = new Map();
    for (const row of rows) {
      const key = groupKey(row);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(row);
    }
    return grouped;
  }

  function comparableMetric(rows, evaluation, metric) {
    return rows.filter(row => groupKey(row) === evaluation && metricKey(row) === metric);
  }

  function effortSeries(rows) {
    const series = new Map();
    for (const row of rows) {
      const key = modelKey(row);
      if (!series.has(key)) series.set(key, { label: modelLabel(row), values: EFFORTS.map(() => null) });
      if (row.status === "complete") series.get(key).values[EFFORTS.indexOf(row.effort)] = row.value;
    }
    return [...series.values()];
  }

  function normalizeCosts(rows, baseline) {
    if (!baseline || baseline.metric !== "api_cost" || baseline.status !== "complete" ||
        !Number.isFinite(baseline.value) || baseline.value <= 0) return [];
    return comparableMetric(rows, groupKey(baseline), metricKey(baseline)).map(row => {
      const ratio = row.value / baseline.value;
      return { row, ratio: row.status === "complete" && Number.isFinite(ratio) ? ratio : null };
    });
  }

  function performanceCosts(rows, evaluation, performanceMetric, costMetric) {
    const performance = comparableMetric(rows, evaluation, performanceMetric);
    const costs = comparableMetric(rows, evaluation, costMetric);
    const byPoint = new Map(costs.filter(row => row.metric === "api_cost" && row.status === "complete")
      .map(row => [pointKey(row), row.value]));
    return performance.filter(row => row.metric === "performance" && row.status === "complete" && byPoint.has(pointKey(row)))
      .map(row => ({ label: pointLabel(row), performance: row.value, cost: byPoint.get(pointKey(row)) }));
  }

  return { EFFORTS, METRICS, STATUS_LABELS, MAX_BYTES, validateDataset, parseDataset, groups, groupKey,
    modelKey, pointKey, metricKey, modelLabel, pointLabel, comparableMetric, effortSeries, normalizeCosts, performanceCosts };
})();

if (typeof module === "object" && module.exports) module.exports = HaloBenchmarkData;
