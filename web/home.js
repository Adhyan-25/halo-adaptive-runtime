"use strict";

const workbench = document.querySelector("#home-workbench");
const form = document.querySelector("#home-draft");
const promptField = document.querySelector("#home-prompt");

// The static preview links to a different origin, which cannot read this tab's draft.
if (workbench.origin === location.origin) {
  form.hidden = false;
  promptField.addEventListener("input", () => {
    promptField.setCustomValidity(promptField.value.trim() ? "" : "Enter a prompt to continue.");
  });
  promptField.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    form.requestSubmit();
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    try {
      sessionStorage.setItem("halo-home-draft", promptField.value);
    } catch {
      document.querySelector("#draft-error").hidden = false;
      promptField.select();
      return;
    }
    location.assign(workbench.href);
  });
}

const routingDemo = document.querySelector("#routing-demo");
function openLinkedRoutingDemo() {
  if (location.hash !== "#routing-demo") return;
  routingDemo.open = true;
  routingDemo.scrollIntoView();
}
openLinkedRoutingDemo();
window.addEventListener("hashchange", openLinkedRoutingDemo);

const policy = document.querySelector("#sample-policy");
const steps = document.querySelector(".screen-log");
const output = document.querySelector(".screen-output");
document.querySelector(".demo-controls").hidden = false;
policy.addEventListener("change", () => {
  steps.hidden = true;
  output.textContent = "";
});
document.querySelector("#dispatch").addEventListener("click", () => {
  const localOnly = policy.value === "local";
  document.querySelector("#retry-result").textContent = localOnly
    ? "The local-only policy stops here."
    : "A connected cloud model fills in the missing steps.";
  output.textContent = localOnly
    ? "Local check failed. Cloud retry skipped."
    : "Task completed. Model assessment passed.";
  steps.hidden = false;
});

const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
const homeHeader = document.querySelector(".home-page > .halo-header");
// Move the original hero ring into the wordmark as the page scrolls.
const haloAnchor = document.querySelector(".home-halo-anchor");
const homeHalo = document.querySelector("#home-travelling-halo");
const haloDock = homeHeader?.querySelector(".halo-nav-brand");


if (haloAnchor && homeHalo && haloDock) {
  let layoutFrame = 0;
  let remeasure = true;
  let layout = null;
  const unit = value => Math.max(0, Math.min(1, value));
  const ease = value => value * value * (3 - 2 * value);
  const mix = (start, end, amount) => start + (end - start) * amount;

  function placeHalo() {
    layoutFrame = 0;
    if (remeasure) {
      const anchor = haloAnchor.getBoundingClientRect();
      const dock = haloDock.getBoundingClientRect();
      const crownHeight = parseFloat(getComputedStyle(haloDock, "::before").height) || 18;
      if (!anchor.width || !anchor.height || !dock.width) return;
      layout = {
        left: anchor.left, top: anchor.top + window.scrollY, width: anchor.width, height: anchor.height,
        dockX: dock.left + dock.width / 2, dockY: dock.top - homeHeader.getBoundingClientRect().top + 1,
        dockScale: Math.min(1, crownHeight / anchor.height),
      };
      homeHalo.style.width = anchor.width + "px";
      homeHalo.style.height = anchor.height + "px";
      remeasure = false;
    }
    if (!layout) return;
    const start = layout;
    const endAt = Math.max(110, start.top - start.dockY);
    const t = unit(window.scrollY / endAt);
    const progress = motion.matches ? (t >= .78 ? 1 : 0) : ease(t);
    const heroSettled = progress === 1;
    const position = heroSettled ? "navbar" : "hero";
    const scale = mix(1, start.dockScale, progress);
    const targetX = start.dockX - start.width * start.dockScale / 2;
    const x = mix(start.left, targetX, progress);
    const y = progress === 0 && motion.matches
      ? start.top - window.scrollY
      : mix(start.top, start.dockY, motion.matches ? progress : t);

    homeHalo.style.transform = `translate3d(${x}px,${y}px,0) scale(${scale})`;
    if (homeHalo.dataset.position !== position) {
      homeHalo.dataset.position = position;
      homeHalo.dataset.docked = String(position === "navbar");
      homeHalo.dispatchEvent(new Event("halo:dock-change"));
    }
  }

  function scheduleHalo() {
    if (!layoutFrame) layoutFrame = requestAnimationFrame(placeHalo);
  }
  function resizeHalo() {
    remeasure = true;
    scheduleHalo();
  }

  document.body.append(homeHalo);
  homeHalo.classList.add("home-halo-travel");
  homeHalo.setAttribute("aria-hidden", "true");
  placeHalo();
  addEventListener("scroll", scheduleHalo, { passive: true });
  addEventListener("resize", resizeHalo);
  motion.addEventListener("change", scheduleHalo);
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(resizeHalo);
    observer.observe(haloAnchor);
    observer.observe(haloDock);
    observer.observe(haloAnchor.parentElement);
    observer.observe(form);
  }
}
