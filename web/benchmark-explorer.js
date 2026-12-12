(() => {
  "use strict";

  const data = HaloBenchmarkData;
  const catalogue = HaloCatalogue;
  const get = name => document.getElementById("benchmark-" + name);
  const controls = Object.fromEntries(["evaluation", "model", "effort", "performance", "consumption", "cost", "baseline"]
    .map(name => [name, get(name)]));
  const formatter = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 5 });
  const money = value => value !== 0 && (value < 0.0001 || value >= 1e8)
    ? value.toExponential(2) : formatter.format(value);
  const text = (tag, value) => Object.assign(document.createElement(tag), { textContent: value });
  const unique = (rows, key, label) => [...new Map(rows.map(row => [key(row), label(row)]))];
  const effortLabel = effort => effort === "xhigh" ? "X-high" : effort.charAt(0).toUpperCase() + effort.slice(1);
  const metricLabel = row => `${row.metricName} (${row.unit})`;
  let usingImport = false;

  function options(select, values, fallback) {
    const previous = select.value;
    select.replaceChildren(...(values.length ? values : [["", fallback]]).map(([value, label]) => new Option(label, value)));
    if (values.some(([value]) => value === previous)) select.value = previous;
    select.disabled = !values.length;
  }

  function svgNode(tag, attrs, label) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    if (label !== undefined) node.textContent = label;
    return node;
  }

  function chart(container, label, maxY, yUnit, xLabels) {
    const svg = svgNode("svg", { viewBox: "0 0 640 250", role: "img", "aria-label": label });
    const X = fraction => 92 + fraction * 527;
    const Y = fraction => 209 - fraction * 173;
    for (let tick = 0; tick <= 4; tick++) {
      const fraction = tick / 4;
      svg.append(svgNode("line", { x1: X(0), x2: X(1), y1: Y(fraction), y2: Y(fraction), class: "benchmark-gridline" }),
        svgNode("text", { x: X(0) - 8, y: Y(fraction) + 4, "text-anchor": "end" }, money(fraction * maxY)));
    }
    svg.append(svgNode("text", { x: X(0), y: 18 }, yUnit));
    for (const [fraction, value] of xLabels) {
      svg.append(svgNode("text", { x: X(fraction), y: 231, "text-anchor": "middle" }, value));
    }
    const scroller = document.createElement("div");
    scroller.className = "benchmark-plot";
    scroller.tabIndex = 0;
    scroller.setAttribute("aria-label", label);
    scroller.append(svg);
    container.replaceChildren(scroller);
    return { svg, X, Y };
  }

  function lineChart(container, rows) {
    const series = data.effortSeries(rows);
    const values = series.flatMap(line => line.values.filter(value => value !== null));
    if (!values.length) return container.replaceChildren(text("p", "No complete measurements for these filters."));
    if (series.length > 12) return container.replaceChildren(text("p", "Select a model to chart this evaluation."));
    const max = Math.max(...values) || 1;
    const last = data.EFFORTS.length - 1;
    const metric = metricLabel(rows[0]);
    const { svg, X, Y } = chart(container, `${metric} by reasoning effort. Exact values follow in Measurements and sources.`,
      max, metric, data.EFFORTS.map((effort, i) => [i / last, effortLabel(effort)]));
    const legend = document.createElement("ul");
    legend.className = "benchmark-legend";
    series.forEach((line, modelIndex) => {
      const group = svgNode("g", { class: `benchmark-series series-${modelIndex % 6}` });
      let previous = null;
      line.values.forEach((value, i) => {
        if (value === null) { previous = null; return; }
        const cx = X(i / last);
        const cy = Y(value / max);
        if (previous) group.append(svgNode("line", { x1: previous.cx, y1: previous.cy, x2: cx, y2: cy }));
        const dot = svgNode("circle", { cx, cy, r: 4 });
        dot.append(svgNode("title", {}, `${line.label} · ${effortLabel(data.EFFORTS[i])} · ${money(value)}`));
        group.append(dot);
        previous = { cx, cy };
      });
      svg.append(group);
      if (line.values.some(value => value !== null)) {
        const item = text("li", line.label);
        item.className = `series-${modelIndex % 6}`;
        legend.append(item);
      }
    });
    container.append(legend);
  }

  function table(headers) {
    const result = document.createElement("table");
    const heading = result.createTHead().insertRow();
    for (const label of headers) heading.append(Object.assign(text("th", label), { scope: "col" }));
    const wrap = document.createElement("div");
    wrap.className = "table-wrap";
    wrap.append(result);
    return { wrap, body: result.createTBody() };
  }

  function heatmap(rows, baseline) {
    const root = get("heatmap");
    const normalized = data.normalizeCosts(rows, baseline);
    if (!normalized.length) return root.replaceChildren(text("p", "A complete, nonzero API cost is needed as a baseline."));
    const { wrap, body } = table(["Model", ...data.EFFORTS.map(effortLabel)]);
    const cells = new Map(normalized.map(point => [data.pointKey(point.row), point]));
    const models = new Map(rows.map(row => [data.modelKey(row), row]));
    for (const row of models.values()) {
      const tr = body.insertRow();
      tr.append(Object.assign(text("th", data.modelLabel(row)), { scope: "row" }));
      for (const effort of data.EFFORTS) {
        const point = cells.get(data.pointKey({ ...row, effort }));
        const cell = tr.insertCell();
        if (point?.ratio == null) {
          cell.textContent = point && point.row.status !== "complete" ? data.STATUS_LABELS[point.row.status] : "Unavailable";
        } else {
          cell.textContent = money(point.ratio) + "×";
          cell.dataset.cost = point.ratio < 1 ? "lower" : point.ratio === 1 ? "equal" : "higher";
        }
      }
    }
    root.replaceChildren(wrap, text("p", "1× equals the selected baseline. Below 1× costs less; above 1× costs more."));
  }

  function scatter(points, performanceMetric, costMetric) {
    const root = get("scatter");
    if (!points.length) return root.replaceChildren(text("p", "No matching complete performance and API cost measurements."));
    const maxX = Math.max(...points.map(point => point.cost)) || 1;
    const maxY = Math.max(...points.map(point => point.performance)) || 1;
    const { svg, X, Y } = chart(root, `${performanceMetric} versus ${costMetric}. Exact values follow in Measurements and sources.`,
      maxY, performanceMetric, [0, .25, .5, .75, 1].map(fraction => [fraction, money(fraction * maxX)]));
    for (const point of points) {
      const dot = svgNode("circle", { cx: X(point.cost / maxX), cy: Y(point.performance / maxY), r: 5, class: "benchmark-dot" });
      dot.append(svgNode("title", {}, `${point.label} · ${money(point.cost)} USD/task · ${money(point.performance)}`));
      svg.append(dot);
    }
    root.append(text("p", "Horizontal axis: " + costMetric));
  }

  function renderSources(rows) {
    const { wrap, body } = table(["Model", "Effort", "Metric", "Value", "Samples", "Status", "Source"]);
    for (const row of rows) {
      const tr = body.insertRow();
      for (const value of [data.modelLabel(row), effortLabel(row.effort),
        `${data.METRICS[row.metric]} · ${metricLabel(row)}`, row.value === null ? "—" : money(row.value),
        `${row.sampleSize} / ${row.expectedSamples}`, data.STATUS_LABELS[row.status]]) tr.insertCell().textContent = value;
      const source = text("a", "Source dated " + row.verifiedOn);
      source.href = row.sourceUrl;
      source.target = "_blank";
      source.rel = "noopener noreferrer";
      tr.insertCell().append(source, text("p", row.reuse));
    }
    get("source-table").replaceChildren(rows.length ? wrap : text("p", "No measurements for these filters."));
  }

  function render() {
    const all = catalogue.benchmarkMetadata();
    get("results").hidden = !all.length;
    get("clear").hidden = !usingImport;
    if (!all.length) return;
    const evaluations = data.groups(all);
    options(controls.evaluation, [...evaluations].map(([key, [row]], i) => [
      key, `${i + 1}. ${row.benchmark} ${row.benchmarkVersion} · ${row.taskSet}`
    ]));
    const evaluation = controls.evaluation.value;
    const group = evaluations.get(evaluation);
    options(controls.model, [["", "All models"], ...unique(group, data.modelKey, data.modelLabel)]);
    const modelRows = group.filter(row => !controls.model.value || data.modelKey(row) === controls.model.value);
    options(controls.effort, [["", "All efforts"], ...data.EFFORTS.map(effort => [
      effort, effortLabel(effort) + (modelRows.some(row => row.effort === effort && row.status !== "unsupported") ? "" : " · unavailable")
    ])]);
    const rows = modelRows.filter(row => !controls.effort.value || row.effort === controls.effort.value);
    get("conditions").textContent = group[0].runConditions + (evaluations.size > 1
      ? " Other evaluation groups have different conditions, task sets, versions or sample plans and are kept separate." : "");
    const metricOptions = (control, kinds) => options(control,
      unique(group.filter(row => kinds.includes(row.metric)), data.metricKey, metricLabel), "Unavailable");
    metricOptions(controls.performance, ["performance"]);
    metricOptions(controls.consumption, ["task_tokens", "subscription_usage"]);
    metricOptions(controls.cost, ["api_cost"]);
    const metricRows = control => data.comparableMetric(rows, evaluation, control.value);
    const performance = metricRows(controls.performance);
    const cost = metricRows(controls.cost);
    const baselines = data.comparableMetric(group, evaluation, controls.cost.value)
      .filter(row => row.status === "complete" && row.value > 0);
    options(controls.baseline, baselines.map(row => [data.pointKey(row), data.pointLabel(row)]), "No nonzero cost available");
    lineChart(get("performance-chart"), performance);
    lineChart(get("consumption-chart"), metricRows(controls.consumption));
    heatmap(cost, baselines.find(row => data.pointKey(row) === controls.baseline.value));
    scatter(data.performanceCosts(rows, evaluation, controls.performance.value, controls.cost.value),
      performance.length ? metricLabel(performance[0]) : "", cost.length ? metricLabel(cost[0]) : "");
    renderSources(rows);
  }

  Object.values(controls).forEach(select => select.addEventListener("change", render));
  const status = get("import-status");
  const empty = status.textContent;
  function loadBundle() {
    try {
      const count = catalogue.importBenchmarks(get("bundle").textContent);
      usingImport = false;
      status.textContent = count ? `Loaded ${count} bundled benchmark rows.` : empty;
      render();
    } catch {
      status.textContent = "Bundled data could not be read. You can still import a benchmark file.";
    }
  }
  let importVersion = 0;
  get("file").addEventListener("change", async event => {
    const input = event.currentTarget;
    const file = input.files[0];
    if (!file) return;
    input.value = "";
    const version = ++importVersion;
    try {
      if (file.size > data.MAX_BYTES) throw new Error("Benchmark files must be 2 MB or smaller.");
      const source = await file.text();
      if (version !== importVersion) return;
      const count = catalogue.importBenchmarks(source);
      usingImport = true;
      status.textContent = count ? `Loaded ${count} benchmark rows for this session.` : empty;
      render();
    } catch (error) {
      if (version === importVersion) status.textContent = error.message;
    }
  });
  get("clear").addEventListener("click", () => {
    importVersion++;
    loadBundle();
    get("file").focus();
  });
  loadBundle();
})();
