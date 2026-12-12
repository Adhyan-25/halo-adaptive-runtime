(function () {
  "use strict";
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const loader = document.querySelector("#halo-loading");
  const navigationType = performance.getEntriesByType("navigation")[0]?.type;
  const showLoader = navigationType === "reload";
  if (loader && !showLoader) loader.remove();
  if (loader && showLoader) document.documentElement.classList.add("show-halo-loading");
  function addParticles(parent, count, className) {
    const field = document.createElement("span");
    field.className = className;
    field.setAttribute("aria-hidden", "true");
    for (let index = 0; index < count; index++) {
      const spark = document.createElement("i");
      const emitted = className === "halo-emissions";
      spark.style.cssText = `--x:${emitted ? 18 + (index * 37 % 64) : (index * 37 + 11) % 100}%;--y:${18 + index * 17 % 42}%;--s:${.6 + index % 4 * .4}px;--fall:${65 + index % 5 * 17}px;--d:${emitted ? 2.8 + index % 4 * .6 : 6 + index % 6}s;--delay:-${index * 1.37}s;--drift:${(index % 2 ? 1 : -1) * (12 + index % 5 * 9)}px`;
      field.append(spark);
    }
    parent.append(field);
  }
  function addPageParticles() {
    addParticles(document.body, 38, "halo-atmosphere");
    for (const mark of document.querySelectorAll(".welcome-mark, .desktop-glyph, .hero-halo-mark")) {
      mark.replaceChildren();
      addParticles(mark, 12, "halo-emissions");
    }
  }

  if (!reducedMotion.matches) {
    if (showLoader && loader) {
      // Keep the splash self-contained; defer hidden page particles until it exits.
      addParticles(loader, 32, "halo-atmosphere halo-atmosphere-loading");
      const loadingMark = loader.querySelector(".halo-loading-mark");
      if (loadingMark && !loadingMark.classList.contains("gold-orbit")) {
        loadingMark.replaceChildren();
        addParticles(loadingMark, 16, "halo-emissions");
      }
    } else {
      addPageParticles();
    }
  }
  if (!loader || !showLoader) return;
  const startedAt = performance.now();
  const phoneHome = document.body.classList.contains("home-page") && window.matchMedia("(max-width: 760px)").matches;
  // The phone artwork takes .65s to settle; leave it on screen for another second.
  const minimumVisibleMs = phoneHome ? 1800 : (reducedMotion.matches ? 3200 : 4000);
  let readyRequested = false;
  let finished = false;
  let revealTimer;
  let failsafeTimer;
  function finish() {
    if (finished) return;
    finished = true;
    window.clearTimeout(revealTimer);
    window.clearTimeout(failsafeTimer);
    loader.classList.add("is-ready");
    // Remove the hidden particle field after the fade to stop its animations.
    window.setTimeout(() => {
      loader.remove();
      document.dispatchEvent(new Event("halo:loader-hidden"));
      if (!reducedMotion.matches) addPageParticles();
    }, phoneHome ? (reducedMotion.matches ? 0 : 230) : 650);
  }
  function ready() {
    if (readyRequested || finished) return;
    readyRequested = true;
    const remaining = Math.max(0, minimumVisibleMs - (performance.now() - startedAt));
    revealTimer = window.setTimeout(finish, remaining);
  }
  // Don’t hold phone content behind a nonessential splash in reduced-motion mode.
  if (phoneHome && reducedMotion.matches) {
    finish();
    return;
  }
  if (document.querySelector("#task-form")) {
    if (window.haloReady) ready();
    else window.addEventListener("halo:ready", ready, { once: true });
  } else if (document.readyState === "complete") ready();
  else window.addEventListener("load", ready, { once: true });
  failsafeTimer = window.setTimeout(finish, phoneHome ? 2000 : 12000);
})();
