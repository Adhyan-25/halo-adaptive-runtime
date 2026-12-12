"use strict";

const HaloCatalogue = (() => {
  const URL = "https://openrouter.ai/api/v1/models";
  const STORAGE_KEY = "halo.openrouter.catalogue.v1";
  const TTL_MS = 6 * 60 * 60 * 1000;
  const MAX_SNAPSHOT = 4 * 1024 * 1024;
  const CHAT = "/api/v1/chat/completions";
  const TOKEN_PRICES = ["prompt", "completion", "input_cache_read", "input_cache_write",
    "input_cache_write_1h", "internal_reasoning"];
  const BASE_CHARGES = ["prompt", "completion", "request", "input_cache_read", "input_cache_write"];
  const object = value => value && typeof value === "object" && !Array.isArray(value);

  function validModelId(provider, model) {
    return typeof model === "string" && model === model.trim() && model.length <= 120 && (
      /^[a-zA-Z0-9._:/-]+$/.test(model) ||
      (provider === "openrouter" && /^~[a-zA-Z0-9._-]+\/[a-zA-Z0-9._:-]+$/.test(model))
    );
  }

  function publicId(model) {
    return validModelId("openrouter", model) &&
      /^~?[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*(?::[a-zA-Z0-9][a-zA-Z0-9._-]*)?$/.test(model);
  }

  function positiveInt(value) {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }

  function tags(value) {
    return Array.isArray(value)
      ? [...new Set(value.filter(item => typeof item === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(item)))].slice(0, 80)
      : [];
  }

  function amount(value) {
    if (typeof value !== "string" && typeof value !== "number") return null;
    const raw = String(value);
    if (!/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw)) return null;
    const result = Number(raw);
    if (!Number.isFinite(result) || (result === 0 && /[1-9]/.test(raw.split(/e/i)[0]))) return null;
    return result;
  }

  function normalize(row) {
    if (!object(row) || !publicId(row.id)) return null;
    const input = tags(row.architecture?.input_modalities);
    const output = tags(row.architecture?.output_modalities);
    if (!input.includes("text") || !output.includes("text")) return null;
    if (Object.hasOwn(row, "endpoints") &&
        (!Array.isArray(row.endpoints) || !row.endpoints.includes(CHAT))) return null;
    const rawPrices = object(row.pricing) ? row.pricing : {};
    const charges = Object.entries(rawPrices).filter(([key]) => key !== "overrides");
    const prices = Object.fromEntries(TOKEN_PRICES.map(key => {
      const value = amount(rawPrices[key]);
      return [key, value !== null && Number.isFinite(value * 1e6) ? value * 1e6 : null];
    }));
    prices.request = amount(rawPrices.request);
    const noOverrides = !Object.hasOwn(rawPrices, "overrides") ||
      (Array.isArray(rawPrices.overrides) && !rawPrices.overrides.length);
    const free = BASE_CHARGES.every(key => amount(rawPrices[key]) === 0) &&
      charges.every(([, price]) => amount(price) === 0) && noOverrides;
    const created = positiveInt(row.created);
    return {
      model: row.id,
      label: typeof row.name === "string" && row.name.trim() ? row.name.trim().slice(0, 160) : row.id,
      description: typeof row.description === "string" ? row.description.trim().slice(0, 600) : "",
      input, output, parameters: tags(row.supported_parameters),
      contextTokens: positiveInt(row.context_length),
      topContextTokens: positiveInt(row.top_provider?.context_length),
      maxOutputTokens: positiveInt(row.top_provider?.max_completion_tokens),
      createdAt: created && created <= 4102444800 ? created * 1000 : null,
      availability: "listed",
      prices,
      priceState: charges.some(([, price]) => amount(price) > 0) ? "paid" : free ? "free" :
        prices.prompt === 0 && prices.completion === 0 ? "zero-tokens" : "unknown"
    };
  }

  function normalizeSnapshot(payload) {
    if (!Array.isArray(payload?.data) || payload.data.length > 2000) throw new Error("Invalid catalogue");
    const models = payload.data.map(normalize).filter(Boolean);
    if (!models.length || new Set(models.map(entry => entry.model)).size !== models.length) {
      throw new Error("Invalid catalogue");
    }
    return models;
  }

  function createCatalogue({ storage, fetcher = fetch, clock = Date.now, timeout = 6000 } = {}) {
    let snapshot = null;
    let pending = null;
    let retryAt = 0;
    let failed = false;
    try {
      const raw = storage?.getItem(STORAGE_KEY);
      const saved = raw && raw.length < MAX_SNAPSHOT ? JSON.parse(raw) : null;
      if (positiveInt(saved?.fetchedAt) && saved.fetchedAt <= clock()) {
        snapshot = { fetchedAt: saved.fetchedAt, models: normalizeSnapshot(saved.payload) };
      }
    } catch {
      // Invalid or inaccessible cache leaves the bundled entries available.
    }

    function current() {
      if (!snapshot) return { status: "bundled", fetchedAt: null, models: [], failed };
      const fresh = !failed && clock() - snapshot.fetchedAt < TTL_MS;
      return { ...snapshot, status: fresh ? "fresh" : "stale", failed };
    }

    async function update() {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        const response = await fetcher(URL, {
          credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
          signal: controller.signal, headers: { Accept: "application/json" }
        });
        if (!response.ok) throw new Error("Could not fetch catalogue");
        const raw = await response.text();
        if (raw.length >= MAX_SNAPSHOT) throw new Error("Catalogue exceeded size limit");
        const payload = JSON.parse(raw);
        const models = normalizeSnapshot(payload);
        const fetchedAt = clock();
        snapshot = { fetchedAt, models };
        failed = false;
        try {
          storage?.setItem(STORAGE_KEY, JSON.stringify({ fetchedAt, payload }));
        } catch {
          // The snapshot remains usable in this tab if storage is full or disabled.
        }
      } catch {
        failed = true;
        retryAt = clock() + 60000;
      } finally {
        clearTimeout(timer);
      }
      return current();
    }

    function refresh(force = false) {
      if (pending) return pending;
      if (!force && (current().status === "fresh" || clock() < retryAt)) return Promise.resolve(current());
      pending = update().finally(() => { pending = null; });
      return pending;
    }

    return { current, refresh };
  }

  function priceState(entry, status) {
    return entry && status === "fresh" ? entry.priceState : "unknown";
  }

  function mergeModels(registry, entries, retained = []) {
    const found = new Map(entries.map(entry => ["openrouter:" + entry.model, entry]));
    const keep = new Set(retained);
    for (let i = registry.length - 1; i >= 0; i--) {
      const model = registry[i];
      if (model.provider !== "openrouter" || model.custom) continue;
      const entry = found.get(model.id);
      if (entry) {
        model.catalogue = entry;
        if (model.discovered) model.label = entry.label;
      } else if (model.discovered && !keep.has(model.id)) {
        registry.splice(i, 1);
      } else {
        delete model.catalogue;
      }
      found.delete(model.id);
    }
    for (const id of keep) {
      const model = typeof id === "string" && id.startsWith("openrouter:") ? id.slice(11) : "";
      if (publicId(model) && !found.has(id) && !registry.some(entry => entry.id === id)) {
        found.set(id, { model, label: model });
      }
    }
    for (const [id, entry] of found) {
      if (registry.some(model => model.id === id)) continue;
      registry.push({
        id, provider: "openrouter", model: entry.model, label: entry.label, isCloud: true,
        slots: ["primary", "cloud"], discovered: true, exactModel: true, rates: null,
        catalogue: entry.availability ? entry : undefined
      });
    }
  }

  function browseModels(registry, { slot, filter, status, query, sort, unlocked, providerName,
    metadata = model => model.catalogue }) {
    const terms = query.toLowerCase().trim().split(/\s+/);
    const models = registry.filter(model => {
      if (!model.slots?.includes(slot)) return false;
      const entry = metadata(model);
      const state = priceState(entry, status);
      const cloud = model.isCloud;
      if (filter === "connected" && !unlocked(model.provider)) return false;
      if (filter === "cloud" && !cloud) return false;
      if (filter === "local" && cloud) return false;
      if (filter === "openrouter" && model.provider !== "openrouter") return false;
      if (filter === "image" && !entry?.input.includes("image")) return false;
      if (filter === "free" && state !== "free") return false;
      if (filter === "zero-tokens" && !["free", "zero-tokens"].includes(state)) return false;
      const name = (model.label + " " + providerName(model.provider) + " " + model.model).toLowerCase();
      return terms.every(term => name.includes(term));
    });
    const byName = (a, b) => a.label.localeCompare(b.label);
    const context = model => metadata(model)?.contextTokens ?? 0;
    const input = model => {
      const entry = metadata(model);
      const state = priceState(entry, status);
      return state === "free" || state === "paid" ? entry.prices.prompt ?? Infinity : Infinity;
    };
    if (sort === "name") models.sort(byName);
    if (sort === "context") models.sort((a, b) => context(b) - context(a) || byName(a, b));
    if (sort === "price") models.sort((a, b) => input(a) - input(b) || byName(a, b));
    if (sort === "default") {
      const order = ["ollama", "groq", "gemini", "openrouter", "anthropic", "openai"];
      models.sort((a, b) => Number(a.discovered === true) - Number(b.discovered === true) ||
        order.indexOf(a.provider) - order.indexOf(b.provider));
    }
    return models;
  }

  let importedBenchmarks = Object.freeze([]);
  function importBenchmarks(text) {
    const schema = typeof module === "object" && module.exports
      ? require("./benchmark-data.js") : HaloBenchmarkData;
    importedBenchmarks = schema.parseDataset(text);
    return importedBenchmarks.length;
  }
  function benchmarkMetadata({ modelId, modelVersion } = {}) {
    return importedBenchmarks.filter(row => (!modelId || row.modelId === modelId) &&
      (!modelVersion || row.modelVersion === modelVersion));
  }

  return { importBenchmarks, benchmarkMetadata, TTL_MS, createCatalogue, normalizeSnapshot, priceState, mergeModels, browseModels, validModelId };
})();

if (typeof module === "object" && module.exports) module.exports = HaloCatalogue;
