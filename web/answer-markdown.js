"use strict";

const answerMarkdown = (() => {
  const md = window.markdownit?.({ html: false, maxNesting: 24 });
  if (!md) return null;
  // Answers are untrusted. Don't navigate to local app routes or fetch answer-supplied media.
  md.validateLink = url => /^https?:\/\//i.test(url);
  md.renderer.rules.image = (tokens, i) => md.utils.escapeHtml(tokens[i].content);
  md.renderer.rules.link_open = (tokens, i, options, _env, renderer) => {
    tokens[i].attrSet("target", "_blank");
    tokens[i].attrSet("rel", "noopener noreferrer");
    return renderer.renderToken(tokens, i, options);
  };
  md.renderer.rules.table_open = () => '<div class="assistant-table assistant-overflow"><table>';
  md.renderer.rules.table_close = () => "</table></div>";
  const fence = md.renderer.rules.fence;
  md.renderer.rules.fence = (...args) =>
    fence(...args).replace("<pre>", '<pre class="assistant-code assistant-overflow">');
  const codeBlock = md.renderer.rules.code_block;
  md.renderer.rules.code_block = (...args) =>
    codeBlock(...args).replace("<pre>", '<pre class="assistant-code assistant-overflow">');

  const maxFormula = 8192;
  function closingDelimiter(source, close, start, end) {
    for (let i = start; i < end; i++) {
      if (source.startsWith(close, i)) return i;
      if (source[i] === "\\") i++;
    }
    return -1;
  }

  md.inline.ruler.before("escape", "answer_math_inline", (state, silent) => {
    const { src, pos, posMax } = state;
    const bracket = src.startsWith("\\(", pos);
    const dollar = !bracket && src[pos] === "$" && src[pos + 1] !== "$" && src[pos - 1] !== "$";
    if (!bracket && !dollar) return false;
    const open = bracket ? "\\(" : "$";
    const close = bracket ? "\\)" : "$";
    const start = pos + open.length;
    if (dollar && (!src[start] || /\s/.test(src[start]))) return false;
    const end = closingDelimiter(src, close, start, Math.min(posMax, start + maxFormula));
    if (end <= start || (dollar && (/\s/.test(src[end - 1]) || /[\d$]/.test(src[end + 1] || "")))) return false;
    const expression = src.slice(start, end);
    if (expression.includes("\n")) return false;
    if (!silent) {
      const token = state.push("answer_math_inline", "", 0);
      token.content = expression;
      token.markup = src.slice(pos, end + close.length);
    }
    state.pos = end + close.length;
    return true;
  });

  md.block.ruler.before("fence", "answer_math_block", (state, startLine, endLine, silent) => {
    const from = state.bMarks[startLine] + state.tShift[startLine];
    if (state.sCount[startLine] - state.blkIndent >= 4) return false;
    const first = state.src.slice(from, state.eMarks[startLine]);
    const close = first.startsWith("$$") ? "$$" : first.startsWith("\\[") ? "\\]" : "";
    if (!close) return false;
    const parts = [];
    let line = startLine;
    let part = first.slice(2);
    let chars = 0;
    for (; line < endLine; line++) {
      if (line !== startLine) {
        if (state.sCount[line] < state.blkIndent) return false;
        part = state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]);
      }
      chars += part.length + 1;
      if (chars > maxFormula) return false;
      const end = closingDelimiter(part, close, 0, part.length);
      if (end >= 0) {
        if (part.slice(end + close.length).trim()) return false;
        if (silent) return true;
        parts.push(part.slice(0, end));
        const token = state.push("answer_math_block", "", 0);
        token.content = parts.join("\n").trim();
        token.markup = first.slice(0, 2) + parts.join("\n") + close;
        state.line = line + 1;
        return true;
      }
      parts.push(part);
    }
    return false;
  }, { alt: ["paragraph", "reference", "blockquote"] });

  // Keep escaped source readable until the local math renderer is available.
  function printMath(tokens, i, _options, env) {
    const token = tokens[i];
    const index = env.formulas.push(token.content) - 1;
    const content = md.utils.escapeHtml(token.markup);
    return token.type === "answer_math_block"
      ? `<div class="assistant-math assistant-overflow" data-formula="${index}">${content}</div>`
      : `<span class="assistant-inline-math" data-formula="${index}">${content}</span>`;
  }
  md.renderer.rules.answer_math_inline = printMath;
  md.renderer.rules.answer_math_block = printMath;
  return md;
})();

let mathRenderer;
function renderFormulas(fragment, formulas) {
  if (!formulas.length) return;
  const nodes = fragment.querySelectorAll("[data-formula]");
  mathRenderer ??= new Promise(resolve => {
    const script = document.createElement("script");
    script.src = "/vendor/katex-0.19.1.min.js";
    script.onload = () => resolve(window.katex);
    script.onerror = () => resolve(null);
    document.head.append(script);
  });
  mathRenderer.then(katex => {
    if (!katex) { mathRenderer = null; return; }
    for (const node of nodes) {
      try {
        const math = katex.renderToString(formulas[node.dataset.formula], {
          output: "mathml", displayMode: node.classList.contains("assistant-math"),
          trust: false, maxExpand: 200, maxSize: 12,
        });
        node.innerHTML = math;
      } catch { /* An invalid expression keeps its escaped source. */ }
    }
  });
}

function renderAssistantMarkdown(target, text) {
  const source = String(text);
  if (!answerMarkdown) {
    target.textContent = source;
    return;
  }
  // Only the parser/KaTeX output enters the template, never the raw answer.
  const template = document.createElement("template");
  try {
    const formulas = [];
    template.innerHTML = answerMarkdown.render(source, { formulas });
    renderFormulas(template.content, formulas);
  } catch {
    target.textContent = source;
    return;
  }
  for (const header of template.content.querySelectorAll("thead th")) header.scope = "col";
  for (const scroller of template.content.querySelectorAll(".assistant-overflow")) {
    scroller.tabIndex = 0;
    scroller.setAttribute("role", "region");
    scroller.setAttribute("aria-label",
      scroller.classList.contains("assistant-table") ? "Answer table" :
      scroller.classList.contains("assistant-math") ? "Displayed equation" : "Code block");
  }
  target.replaceChildren(template.content);
}

// Reveal only the accepted answer, not provider drafts or model reasoning.
// Keep rich structures intact and reuse the already-sanitized answer DOM.
function revealFinalAnswer(target, onFrame) {
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const length = target.textContent.length;
  if (motion.matches || document.hidden || length < 2 || length > 16_000) return;
  const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : null;
  const queue = [];
  let total = 0;
  function collect(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.data;
      if (!text.trim()) return;
      const parts = segmenter ? Array.from(segmenter.segment(text), entry => entry.segment) : Array.from(text);
      queue.push({ node, start: total, parts, text });
      total += parts.length;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.matches(".assistant-overflow, .assistant-inline-math, code, hr")) {
        queue.push({ node, start: total, visibility: node.style.visibility });
        total += 8;
      } else {
        for (const child of node.childNodes) collect(child);
      }
    }
  }
  for (const child of target.childNodes) collect(child);
  if (total < 2 || queue.length > 500) return;
  // Screen readers need not announce parts of words while the answer is revealed.
  target.setAttribute("aria-busy", "true");
  for (const item of queue) {
    if (item.parts) item.node.data = "";
    else item.node.style.visibility = "hidden";
  }
  const duration = Math.min(1550, Math.max(240, total * 22));
  let index = 0, started;
  function frame(now) {
    if (!target.isConnected) return;
    started ??= now;
    const finished = motion.matches || now - started >= duration;
    const budget = finished ? total : Math.max(1, Math.floor(total * Math.max(0, now - started) / duration));
    for (; index < queue.length; index++) {
      const item = queue[index];
      const show = budget - item.start;
      if (show <= 0) break;
      if (!item.parts) {
        item.node.style.visibility = item.visibility;
      } else if (show >= item.parts.length) {
        item.node.data = item.text;
      } else {
        item.node.data = item.parts.slice(0, show).join("");
        break;
      }
    }
    if (finished) target.removeAttribute("aria-busy");
    onFrame();
    if (!finished) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
