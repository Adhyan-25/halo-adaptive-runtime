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
