(() => {
  const root = document.documentElement;
  const storageKey = "halo-theme";
  const themeColor = document.querySelector('meta[name="theme-color"]');

  // Browser pages never call the native-only endpoint; the launcher marks its own documents.
  const desktop = root.hasAttribute("data-halo-desktop");
  const forcedColors = window.matchMedia("(forced-colors: active)");
  let captionQueue = Promise.resolve();
  function syncCaption() {
    if (!desktop) return;
    const theme = forcedColors.matches ? "light" : root.dataset.theme;
    captionQueue = captionQueue.then(() => fetch("/api/desktop-appearance", {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(2500),
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ theme }),
    })).catch(() => { /* Unsupported Windows keeps the system title bar. */ });
  }

  function apply(theme, persist = false) {
    const selected = theme === "dark" ? "dark" : "light";
    root.dataset.theme = selected;
    if (persist) {
      try { localStorage.setItem(storageKey, selected); } catch { /* Theme still applies for this page. */ }
    }
    if (themeColor) themeColor.content = getComputedStyle(root).getPropertyValue("--paper").trim() || themeColor.content;
    document.querySelectorAll("[data-theme-toggle]").forEach((button) => {
      const next = selected === "dark" ? "light" : "dark";
      const label = `Switch to ${next} theme`;
      button.setAttribute("aria-pressed", String(selected === "dark"));
      button.setAttribute("aria-label", label);
      button.title = label;
      const icon = button.querySelector(".theme-toggle-icon");
      if (icon) icon.textContent = selected === "dark" ? "☼" : "☾";
    });
    syncCaption();
  }

  apply(root.dataset.theme);
  if (desktop) forcedColors.addEventListener("change", syncCaption);
  document.querySelectorAll("[data-theme-toggle]").forEach((button) => {
    button.addEventListener("click", () => {
      apply(root.dataset.theme === "dark" ? "light" : "dark", true);
    });
  });
})();
