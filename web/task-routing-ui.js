/* Workbench integration; globals belong to the existing app.js catalog and form. */
function readTaskStorage(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; }
}
function storeTaskSettings() {
  try { localStorage.setItem(POOL_KEY, JSON.stringify(routingPool)); } catch { /* optional storage */ }
}
function restoreCustomTaskModels() {
  const saved = readTaskStorage(CUSTOM_MODELS_KEY, []);
  if (!Array.isArray(saved)) return;
  for (const item of saved.slice(0,30)) {
    if (item && Object.hasOwn(PROVIDERS,item.provider) && item.provider !== "ollama"
        && HaloCatalogue.validModelId(item.provider,item.model)) addTaskModel(item.provider,item.model,false);
  }
}
function addTaskModel(provider,model,persist=true) {
  const id=provider+":"+model;
  const existing = MODELS.findIndex(m=>m.id===id);
  const custom = {id,provider,model,label:model,
    group:"Custom API models",sub:"Custom model identifier; availability depends on your provider account.",
    tag:"Custom",isCloud:true,rates:null,slots:["primary","cloud"],custom:true,exactModel:true};
  if (existing < 0) MODELS.push(custom);
  else if (MODELS[existing].discovered) MODELS[existing] = custom;
  if(persist) {
    try { localStorage.setItem(CUSTOM_MODELS_KEY,JSON.stringify(MODELS.filter(m=>m.custom).map(m=>({provider:m.provider,model:m.model})))); }
    catch { /* optional storage */ }
  }
  return id;
}
const DEFAULT_LOCAL_CONTEXT = 4096;
const MAX_LOCAL_CONTEXT = 32768;
function modelRunLimits(model, cfg) {
  const whole = (value,min,max) => {
    const n = Number(value);
    return Number.isSafeInteger(n) && n>=min && n<=max ? n : null;
  };
  const local=model.provider==="ollama" && !model.isCloud;
  const catalogue = !local && typeof modelCatalogue !== "undefined" && modelCatalogue.current().status==="fresh"
    ? catalogueMetadata(model) : null;
  const automaticContext=local ? DEFAULT_LOCAL_CONTEXT : whole(catalogue?.contextTokens,512,2000000);
  const manualContext=whole(cfg.context,local?1024:512,local?MAX_LOCAL_CONTEXT:2000000);
  const publishedOutput=whole(catalogue?.maxOutputTokens,32,2000000);
  const manualOutput=whole(cfg.reply,32,4096);
  return {
    contextTokens:manualContext!==null ? Math.min(manualContext, !local && automaticContext!==null ? automaticContext : Infinity) : automaticContext,
    maxOutputTokens:manualOutput!==null ? Math.min(manualOutput,publishedOutput ?? Infinity) : publishedOutput,
  };
}
function taskModels(policy=form.elements.policy.value, pinnedId=selectedSlots.primary) {
  return MODELS.filter(m => {
    if(policy==="local")return m.id===pinnedId;
    if(policy==="strong")return m.id===selectedSlots.cloud;
    return routingPool[m.id]?.enabled ?? [selectedSlots.primary,selectedSlots.cloud].includes(m.id);
  }).map(m => {
    const cfg=routingPool[m.id]||{};
    const rate = (key,fallback) => cfg[key] === "" ? null : cfg[key] === undefined ? fallback : Number(cfg[key]);
    const input=rate("input",m.rates?.in ?? null), output=rate("output",m.rates?.out ?? null);
    const model=m.provider==="ollama" && m.model==="auto" ? runtimeInfo.local_model || "auto" : m.model;
    const verifiedVersion = m.provider === 'ollama' && runtimeInfo.runtime === 'local'
      ? HaloRoutingPreferences.ollamaVersion(runtimeInfo.local_model_versions?.[model]) : null;
    return {...m,model,verifiedVersion,learningIdentity:verifiedVersion?"ollama:"+model:null,exactModel:true,connected:isModelReady(m),
      directProviderChoice:cfg.direct===true,
      adapterEfforts:HaloRoutingPreferences.adapterEfforts(m.provider, model),
      rates:input!==null && output!==null ? {in:input,out:output} : null,
      freeConfirmed:cfg.free===true,...modelRunLimits(m,cfg)};
  });
}
function taskCloudActive(policy) {
  return taskModels(policy).some(m=>m.connected && m.isCloud);
}
function renderRoutingPool() {
  const root=document.querySelector("#routing-pool");
  if(!root)return;
  root.replaceChildren();
  for(const model of MODELS) {
    if (model.discovered && !Object.hasOwn(routingPool, model.id) &&
        !Object.values(selectedSlots).includes(model.id)) continue;
    const cfg=routingPool[model.id]||{};
    const row=element("details","pool-model");
    const head=element("summary");
    const label=element("label","pool-toggle");
    const enabled=element("input");
    enabled.type="checkbox";
    const ready = isModelReady(model);
    enabled.disabled = !ready;
    enabled.checked = ready && (cfg.enabled ?? Object.values(selectedSlots).includes(model.id));
    enabled.addEventListener("click",e=>e.stopPropagation());
    enabled.addEventListener("change",()=>{
      routingPool[model.id]={...(routingPool[model.id]||{}),enabled:enabled.checked};storeTaskSettings();renderConfiguredTriggers();syncForm();
    });
    label.addEventListener("click",e=>e.stopPropagation());
    label.append(enabled,element("span","",model.label));
    head.append(label, element("span", "field-note", ready ? "Ready" :
      model.provider === "ollama" ? "Not installed" : "Connect provider"));
    row.append(head);
    const fields=element("div","pool-fields");
    fields.append(element("p","field-note",model.provider+" · "+model.model));
    const inputs = [
      ["context", "Context window (tokens)", model.isCloud ? 512 : 1024, model.isCloud ? 2000000 : MAX_LOCAL_CONTEXT, 1, undefined],
      ["reply", "Maximum reply (tokens)", 32, 4096, 1, undefined],
    ];
    if (model.isCloud) inputs.push(["input","Input $ / 1M",0,100000,.001,model.rates?.in],
      ["output","Output $ / 1M",0,100000,.001,model.rates?.out]);
    for(const [key,title,min,max,step,base] of inputs) {
      const wrapper=element("label","pool-field",title);
      const input=element("input");input.type="number";input.min=min;input.max=max;input.step=step;
      input.placeholder=["context","reply"].includes(key)?"Automatic":"Unknown";
      input.value=cfg[key] ?? base ?? "";
      input.addEventListener("change",()=>{
        if(!input.checkValidity()){input.reportValidity();return;}
        routingPool[model.id]={...(routingPool[model.id]||{}),[key]:input.value};storeTaskSettings();
      });
      wrapper.append(input);fields.append(wrapper);
    }
    if(model.isCloud) {
      const free=element("label","pool-toggle");
      const check=element("input");check.type="checkbox";check.checked=cfg.free===true;
      check.addEventListener("change",()=>{
        routingPool[model.id]={...(routingPool[model.id]||{}),free:check.checked};storeTaskSettings();
      });
      free.append(check,element("span","","My account provides this model free (quota still applies)"));
      fields.append(free);
    } else fields.append(element("p","field-note","Runs on your device. Larger context settings may need more memory and run more slowly."));
    row.append(fields);root.append(row);
  }
}
// Name + full manifest only. These display labels never grant routing eligibility.
const reviewedCommunityModels = new Map([
  ["dolphin-phi:2.7b-v2.6", {
    label: "Dolphin Phi 2.6", publisher: "Eric Hartford / Cognitive Computations",
    release: "c5761fc772409945787240af89a5cce01dd39dc52f1b7b80d080a1163e8dbe10",
    rebuild: "aa1ef4a59a831c9b224ffc7d2312a3b3abb18d8f54ac095178e342522e3a6b7b",
  }],
  ["huihui_ai/qwen3-abliterated:1.7b-v2", {
    label: "Huihui Qwen3 1.7B v2", publisher: "Huihui AI",
    release: "6bd3771e56ee9b63548fed8e19b7a763fdcffaeae3fac9c219531b1382f5afaa",
    rebuild: "c64712d59dbcb93f0028ab52f89db62b420e5b80fb17dfe3ee31cc7bcf3c301b",
  }],
]);

function installLocalTaskModels(names) {
  if(!Array.isArray(names))return;
  for (let index = MODELS.length - 1; index >= 0; index--) {
    if (MODELS[index].provider === "ollama" && MODELS[index].model !== "auto") MODELS.splice(index, 1);
  }
  for(const model of names.slice(0,40)) {
    if(!/^[a-zA-Z0-9._:/-]{1,120}$/.test(model))continue;
    const review = runtimeInfo.desktop && runtimeInfo.runtime === "local" && reviewedCommunityModels.get(model);
    const digest = runtimeInfo.local_model_versions?.[model];
    const released = review && digest === "sha256:" + review.release;
    const rebuilt = review && digest === "sha256:" + review.rebuild;
    const community = released || rebuilt || false;
    const sub = community ? `${review.publisher} · ${rebuilt ? "Matched local rebuild" : "Matched publisher release"} · ${model}`
      : "Installed Ollama model on this computer.";
    if(!MODELS.some(m=>m.id==="ollama:"+model))MODELS.push({
      id:"ollama:"+model,provider:"ollama",model,label:community ? review.label : model,sub,
      tag:community ? "Community" : "Local",community,isCloud:false,rates:null,slots:["primary","cloud"]
    });
  }
}
async function refreshInstalledTaskModels() {
  const response = await fetch("/api/models", { cache: "no-store", signal: AbortSignal.timeout(6500) });
  if (!response.ok) throw new Error("Couldn’t refresh installed models.");
  const data = await response.json();
  runtimeInfo.local_model = data.local_model || "";
  runtimeInfo.local_models = data.local_models || [];
  runtimeInfo.local_model_versions = data.local_model_versions || {};
  installLocalTaskModels(runtimeInfo.local_models);
  renderRoutingPool();
  renderSlotControls();
  syncForm();
  return runtimeInfo.local_models;
}
function renderTaskDetails(run, target) {
  const section=element("section","task-progress");
  section.append(element("h3","","Task steps"));
  const list=element("ol","task-plan");
  for(const step of run.plan||[]) {
    const output=run.partial_results?.find(r=>r.id===step.id);
    const item=element("li");
    item.append(element("strong","",step.title),element("span","field-note",
      output?.assessed?"Model assessed":output?"Draft · awaiting assessment":run.status==="running"?"Pending":"Incomplete"),
      element("p","",step.instruction));
    item.append(element("p","field-note","Estimated effort: "+(step.effort||"unknown")+" · planning estimate"));
    if(step.depends_on?.length)item.append(element("p","field-note","Uses: "+step.depends_on.join(", ")));
    list.append(item);
  }
  section.append(list);
  if(run.error)section.append(element("p","step-error",run.error));
  if(run.status==="partial")for(const partial of run.partial_results||[]) {
    const details=element("details");
    details.append(element("summary","","Partial output · "+partial.title+(partial.assessed?" (model assessed)":" (unassessed)")),element("pre","",partial.answer));section.append(details);
  }
  section.append(element("p","field-note","Effort estimates are planning hints. Tokens and latency are measured after each call; no exact computation or factual correctness is inferred."));
  target.append(section);
}
function initTaskControls() {
  document.querySelector("#settings-open").addEventListener("click",renderRoutingPool);
  document.querySelector("#add-custom-model").addEventListener("click",()=>{
    const provider=document.querySelector("#custom-provider").value, model=document.querySelector("#custom-model").value.trim();
    const status=document.querySelector("#custom-model-status");
    if(!HaloCatalogue.validModelId(provider,model)){status.textContent="Enter a valid API model identifier.";return;}
    if (!isProviderUnlocked(provider)) {
      status.textContent = "Connect the provider first.";
      return;
    }
    const id=addTaskModel(provider,model);
    routingPool[id]={...(routingPool[id]||{}),enabled:true};storeTaskSettings();renderSlotControls();syncForm();
    status.textContent="Added. Connect the provider and set prices or confirm your account's free tier.";
  });
  document.querySelector("#refresh-models").addEventListener("click",async()=>{
    if(runtimeInfo.runtime!=="local"){showNotice("Installed models are available in HALO Desktop or the local server.");return;}
    try {
      const models = await refreshInstalledTaskModels();
      showNotice(models.length ? "Installed model list refreshed." : "No installed Ollama models found. Start Ollama and install a model.");
    }catch(err){showNotice(err.message);}
  });
}


/* Attachment and analysis state stay in this tab. No run history, model learning, or server record. */
const documentLimits = HaloDocumentHarness.documentCollectionLimits;
let workbenchDocument = null;
let workbenchDocumentsLoading = false;
let pdfSourceAvailable = false;
const pdfFileLimit = 4 * 1024 * 1024;
const pdfGroupLimit = 12 * 1024 * 1024;
const isSourcePDF = file => /\.pdf$/i.test(file.name);
let workbenchDocumentVersion = 0;
const documentUI = id => window.document.getElementById(id);

const imageAttachmentTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
const imageAttachmentLimit = 2 * 1024 * 1024;
let workbenchImageAttachment = null;
let workbenchImagePreviewUrl = null;

function getWorkbenchImageAttachment() {
  return workbenchImageAttachment;
}

function setWorkbenchAttachmentStatus(message = "") {
  documentUI("attachment-status").textContent = message;
}

function clearWorkbenchImageAttachment() {
  const preview = documentUI("attached-image-thumbnail");
  preview.removeAttribute("src");
  if (workbenchImageAttachment) form.elements.goal.required = true;
  if (workbenchImagePreviewUrl) URL.revokeObjectURL(workbenchImagePreviewUrl);
  workbenchImageAttachment = null;
  workbenchImagePreviewUrl = null;
  documentUI("attached-image-preview").hidden = true;
  setWorkbenchAttachmentStatus();
}

function attachWorkbenchImage(file) {
  if (!imageAttachmentTypes.has(file.type)) return setWorkbenchAttachmentStatus("Choose a PNG, JPEG or WebP image.");
  if (!file.size || file.size > imageAttachmentLimit) return setWorkbenchAttachmentStatus("Choose a nonempty image up to 2 MB.");
  clearWorkbenchDocument();
  const preview = documentUI("attached-image-thumbnail");
  const url = URL.createObjectURL(file);
  workbenchImageAttachment = { file };
  form.elements.goal.required = false;
  workbenchImagePreviewUrl = url;
  preview.onerror = () => {
    if (workbenchImagePreviewUrl !== url) return;
    clearWorkbenchImageAttachment();
    setWorkbenchAttachmentStatus("That image couldn’t be opened. Choose another one.");
  };
  preview.src = url;
  if (runtimeInfo.pi_agent) setWorkbenchAttachmentStatus("Start your prompt with /agent to use local vision and tools.");
  documentUI("attached-image-name").textContent = file.name || "Pasted image";
  documentUI("attached-image-preview").hidden = false;
  documentUI("composer-tools").open = false;
}

function clearWorkbenchDocument() {
  clearWorkbenchImageAttachment();
  workbenchDocumentVersion++;
  workbenchDocumentsLoading = false;
  workbenchDocument = null;
  documentUI("attach-document-file").value = "";
  documentUI("document-options").hidden = true;
  documentUI("document-result").hidden = true;
  documentUI("document-result").replaceChildren();
  documentUI("document-send-consent").checked = false;
  form.elements.goal.required = true;
  form.elements.goal.setCustomValidity("");
}

function documentModels() {
  return [...new Map(["local", "strong", "adaptive"].flatMap(policy => taskModels(policy))
    .filter(model => model.connected && !["auto", "openrouter/free", "openrouter/auto"].includes(model.model)
      && !(model.provider === "ollama" && /[:/-]cloud(?:$|[:/-])/i.test(model.model)))
    .map(model => [model.id, model])).values()];
}

function updateDocumentMode() {
  const files = workbenchDocument?.documents || [];
  documentUI("document-agent-option").hidden = !runtimeInfo.pi_agent;
  const agentMode = runtimeInfo.pi_agent && documentUI("document-agent-mode").checked;
  const sourceOnly = files.length > 1 || files.some(file => Array.isArray(file.pages));
  documentUI("document-analysis-mode").disabled = sourceOnly;
  const editAvailable = runtimeInfo.pi_document_preview === true && files.length === 1 && !sourceOnly
    && new TextEncoder().encode(files[0].contents || "").length <= 2000;
  documentUI("document-edit-option").hidden = !editAvailable;
  documentUI("document-edit-mode").disabled = !editAvailable;
  if (!agentMode && (sourceOnly || (!editAvailable && documentUI("document-edit-mode").checked))) documentUI("document-source-mode").checked = true;
  const source = documentUI("document-source-mode").checked;
  const editing = documentUI("document-edit-mode").checked;
  documentUI("document-model-options").hidden = source || editing || agentMode;
  documentUI("document-mode-note").textContent = agentMode
    ? "Let local models read and search up to 12,000 bytes of attached text and calculate. Uses your chat model choice. No history or cloud."
    : sourceOnly
    ? "Find quotes in the attached files. PDFs and collections support local quote lookup. No file leaves this tab."
    : editing ? (runtimeInfo.pi_document_cloud ? "Use the model you pick in chat." : "Pick a supported local Ollama model in chat.")
      + " Preview the changes, then download a copy."
    : source
    ? "Find relevant quotes and line references without sending the file to a model. No web or earlier chat context."
    : "Sends one document request to the selected model only, without fallback. The analysis is not saved in HALO history.";
  form.elements.goal.required = !source;
  form.elements.goal.setCustomValidity("");
  const select = documentUI("document-model");
  const current = select.value;
  const models = documentModels();
  select.replaceChildren(element("option", "", "Choose a connected model"));
  select.options[0].value = "";
  for (const entry of models) {
    const option = element("option", "", entry.label + " · " + (PROVIDERS[entry.provider]?.name || entry.provider));
    option.value = entry.id;
    option.disabled = strictZeroCostControl.checked && !allowsStrictModel(entry);
    select.append(option);
  }
  if (models.some(model => model.id === current)) select.value = current;
  updateDocumentConsent();
}

function updateDocumentConsent() {
  const id = documentUI("document-model").value;
  const model = documentModels().find(entry => entry.id === id);
  const wrapper = documentUI("document-cloud-confirm");
  wrapper.hidden = !model?.isCloud;
  documentUI("document-send-consent").checked = false;
  if (model?.isCloud) wrapper.querySelector("span").textContent =
    `I agree to send the attachment and my request through HALO to ${PROVIDERS[model.provider]?.name || model.provider} for this analysis.`;
}

function initWorkbenchDocuments() {
  const input = documentUI("attach-document-file");
  if (typeof Worker === "function") void fetch("/vendor/halo-pdf/ready.json", { cache: "no-store" })
    .then(response => response.ok ? response.json() : null)
    .then(staged => {
      if (staged?.version !== "6.5.438") return;
      pdfSourceAvailable = true;
      input.accept += ",.pdf,application/pdf";
    }).catch(() => { /* Source builds without staged PDF assets keep the existing picker. */ });
  documentUI("remove-attached-image").addEventListener("click", () => {
    clearWorkbenchImageAttachment();
    form.elements.goal.focus();
  });
  form.elements.goal.addEventListener("paste", event => {
    const data = event.clipboardData;
    if (event.defaultPrevented || busy || pendingPromptEdit || !data) return;
    const item = [...data.items].find(entry => entry.kind === "file" && entry.type.startsWith("image/"));
    const image = item?.getAsFile();
    if (!image) return;
    event.preventDefault();
    attachWorkbenchImage(image);
  });
  documentUI("attach-document").addEventListener("click", () => {
    if (pendingPromptEdit) {
      showNotice("Send or cancel the edited message before attaching a document.");
      return;
    }
    if (!busy) {
      input.value = "";
      input.click();
    }
  });
  input.addEventListener("change", async () => {
    const selected = Array.from(input.files || []);
    if (!selected.length || busy) return;
    if (pendingPromptEdit) {
      input.value = "";
      showNotice("Send or cancel the edited message before attaching a document.");
      return;
    }
    const imageFiles = selected.filter(file => file.type.startsWith("image/"));
    if (imageFiles.length) {
      if (imageFiles.length !== 1 || selected.length !== 1) {
        showNotice("Attach one image at a time, separately from your documents.");
        return;
      }
      const file = imageFiles[0];
      attachWorkbenchImage(file);
      if (getWorkbenchImageAttachment()?.file === file) form.elements.goal.focus();
      return;
    }
    clearWorkbenchDocument();
    const version = workbenchDocumentVersion;
    workbenchDocumentsLoading = true;
    try {
      if (selected.length > documentLimits.files) throw new Error("Choose up to six attachments.");
      if (!pdfSourceAvailable && selected.some(isSourcePDF))
        throw new Error("PDFs and Word files aren’t supported in this build. Choose .txt or .md.");
      const rawText = selected.filter(file => !isSourcePDF(file));
      const pdfs = selected.filter(isSourcePDF);
      if (selected.some(file => !file.size || /[\p{Cc}\p{Cf}]/u.test(file.name) || file.name.length > 255)
          || rawText.some(file => !/\.(?:txt|md)$/i.test(file.name) || file.size > documentLimits.fileBytes))
        throw new Error("Choose nonempty .txt or .md files up to 24 KB each" +
          (pdfSourceAvailable ? ", or searchable PDFs." : "."));
      if (rawText.reduce((sum, file) => sum + file.size, 0) > documentLimits.totalBytes)
        throw new Error("Choose text attachments with a combined size of 96 KB or less.");
      if (pdfs.some(file => file.size > pdfFileLimit) || pdfs.reduce((sum, file) => sum + file.size, 0) > pdfGroupLimit)
        throw new Error("Choose PDFs up to 4 MB each and 12 MB combined.");
      const documents = [];
      let total = 0;
      const encoder = new TextEncoder();
      const deadline = performance.now() + 10000;
      let reader;
      if (pdfs.length) {
        showNotice("Reading attachments locally…");
        try { reader = await import("/pdf-source.mjs"); }
        catch { throw new Error("The local PDF reader is unavailable. No file was sent."); }
      }
      for (const file of selected) {
        if (version !== workbenchDocumentVersion) return;
        if (isSourcePDF(file)) {
          const pages = await reader.readPDFSource(file, deadline);
          documents.push({ name: file.name, pages });
          total += pages.reduce((size, page) => size + encoder.encode(page.contents).byteLength, 0);
        } else {
          let contents;
          try { contents = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); }
          catch { throw new Error("Every text file must be readable UTF-8."); }
          if (!contents.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(contents))
            throw new Error("Choose readable plain-text or Markdown files.");
          documents.push({ name: file.name, contents });
          total += encoder.encode(contents).byteLength;
        }
        if (total > documentLimits.totalBytes) throw new Error("Choose a collection with no more than 96 KB of extracted text.");
      }
      if (version !== workbenchDocumentVersion) return;
      workbenchDocument = { ...documents[0], documents };
      const names = documentUI("attached-document-name");
      names.textContent = selected.length === 1 ? selected[0].name : selected.length + " attached files";
      names.title = documents.map(item => item.name).join("\n");
      documentUI("document-source-mode").checked = true;
      documentUI("document-model").replaceChildren();
      documentUI("document-options").hidden = false;
      documentUI("composer-tools").open = false;
      updateDocumentMode();
      documentUI("document-source-mode").focus();
      showNotice();
    } catch (error) {
      if (version === workbenchDocumentVersion) showNotice(error.message);
    } finally {
      if (version === workbenchDocumentVersion) workbenchDocumentsLoading = false;
    }
  });
  documentUI("remove-document").addEventListener("click", () => {
    clearWorkbenchDocument();
    form.elements.goal.focus();
  });
  for (const id of ["document-source-mode", "document-analysis-mode", "document-edit-mode", "document-agent-mode"])
    documentUI(id).addEventListener("change", updateDocumentMode);
  documentUI("document-model").addEventListener("change", updateDocumentConsent);
}

async function runWorkbenchDocument() {
  const attachment = workbenchDocument;
  if (!attachment) return;
  const version = workbenchDocumentVersion;
  const goal = form.elements.goal.value.trim();
  const region = documentUI("document-result");
  const files = attachment.documents || [{ name: attachment.name, contents: attachment.contents }];
  const source = files.length > 1 || files.some(file => Array.isArray(file.pages))
    || documentUI("document-source-mode").checked;
  showNotice();
  if (!source && documentUI("document-edit-mode").checked) return runPiDocumentEdit(attachment, version, goal, region);
  if (source) {
    const result = HaloDocumentHarness.extractDocumentCollectionNotes({ query: goal, documents: files });
    region.replaceChildren(element("h3", "", "Source mode · document notes"));
    if (result.state !== "completed") {
      const message = result.state === "invalid-input" ? "Choose valid attachments before using Source mode."
        : files.length === 1 ? "Insufficient evidence. The document has no line containing all the requested terms."
        : "Insufficient evidence. None of the attached files has a line containing all the requested terms.";
      region.append(element("p", "", message));
    } else {
      region.append(element("p", "field-note", "Verbatim excerpts, not inferred answers."));
      const duplicates = new Set(files.filter((file, index) => files.findIndex(item => item.name === file.name) !== index)
        .map(file => file.name));
      for (const { name, source, page, line, quote, clipped } of result.excerpts) {
        const label = duplicates.has(name) ? `${name} (file ${source})` : name;
        region.append(element("cite", "", `${label} · ${page === undefined ? "" : `page ${page} · `}line ${line}${clipped ? " (excerpt)" : ""}`),
          element("blockquote", "", quote));
      }
    }
    region.hidden = false;
    region.scrollIntoView({ block: "nearest" });
    return;
  }

  const entry = documentModels().find(model => model.id === documentUI("document-model").value);
  const strict = strictZeroCostControl.checked;
  if (!entry || (strict && !allowsStrictModel(entry))) {
    showNotice("Select a connected model allowed by your current settings. No document was sent.");
    return;
  }
  const prefs = routingPrefs.get();
  const blocked = HaloRoutingPreferences.routeBlock(entry, prefs, 0);
  if (blocked) { showNotice(blocked); return; }
  if (entry.isCloud && !documentUI("document-send-consent").checked) {
    documentUI("document-send-consent").focus();
    showNotice("Confirm sending the document to the selected cloud provider first.");
    return;
  }
  documentUI("document-send-consent").checked = false;
  busy = true;
  runButton.disabled = true;
  runButton.setAttribute("aria-busy", "true");
  region.replaceChildren(element("h3", "", "Analyzing document"), element("p", "", "Using " + entry.label + " only."));
  region.hidden = false;
  try {
    const cost = documentUI("cost-limit");
    const analysis = await HaloTasks.analyzeDocument({
      entry, goal, document: attachment.contents, budget: form.elements.budget.valueAsNumber,
      costLimit: cost.value === "" ? null : cost.valueAsNumber,
      call: (model, prompt, limit, localContext) => callModelStage(model, prompt, "solve",
        { localContext }, limit, strict, false, prefs.effort, undefined, true),
    });
    if (version !== workbenchDocumentVersion) return;
    const analysisBody = element("div", "assistant-content");
    region.replaceChildren(element("h3", "", "Document analysis"),
      element("p", "field-note", "This analysis may be incomplete or incorrect."),
      analysisBody);
    renderAssistantMarkdown(analysisBody, analysis);
  } catch (error) {
    if (version !== workbenchDocumentVersion) return;
    region.replaceChildren(element("h3", "", "Document analysis stopped"),
      element("p", "", error.message || "The selected model couldn’t complete this request. No fallback was used."));
  } finally {
    busy = false;
    runButton.disabled = false;
    runButton.removeAttribute("aria-busy");
    renderChatSidebar();
  }
  if (version === workbenchDocumentVersion) region.scrollIntoView({ block: "nearest" });
}

async function runPiDocumentEdit(attachment, version, goal, region) {
  const entry = configuredComposerModels().find(model => model.id === composerPinnedId);
  if (!entry || !["ollama","gemini"].includes(entry.provider)) {
    showNotice(runtimeInfo.pi_document_cloud
      ? "Pick a supported local model or Gemini 3.5 Flash-Lite in the chat model menu."
      : "Pick a supported local Ollama model in the chat model menu.");
    return;
  }
  const model = resolvedModelName(entry);
  const strict = strictZeroCostControl.checked;
  const prefs = routingPrefs.get();
  const body = { provider:entry.provider, model, name:attachment.name, text:attachment.contents,
    request:goal, strict_zero_cost:strict, local_only:prefs.privacy==="local-only" };
  if (!goal || !runtimeInfo.pi_document_preview || !attachment.contents) return;
  if (entry.provider === "gemini") {
    if (runtimeInfo.pi_document_cloud !== true) {
      showNotice("Document editing on Windows uses a supported local Ollama model. Pick one in the chat model menu.");
      return;
    }
    const key = getStoredKey("gemini");
    // This opt-in preview does not send metered requests under any asserted budget.
    if (model!=="gemini-3.5-flash-lite" || !key || strict || body.local_only ||
        documentUI("cost-limit").value !== "" || form.elements.budget.valueAsNumber < 12000 ||
        HaloRoutingPreferences.routeBlock(entry,prefs,0)) {
      showNotice("For a cloud edit, connect Gemini 3.5 Flash-Lite and allow cloud use. The preview needs a 12,000-token allowance and cannot enforce a fixed price limit.");
      return;
    }
    if (!window.confirm("Send only this attachment and your edit request to Google Gemini? This may incur provider charges.")) return;
    body.api_key=key;
    body.consent=true;
  }
  busy=true;
  runButton.disabled=true;
  runButton.setAttribute("aria-busy","true");
  updateChatModeControls();
  region.replaceChildren(element("h3","","Editing document"));
  region.hidden=false;
  try {
    const response=await fetch("/api/pi-document-edit", {method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify(body),signal:AbortSignal.timeout(145000)});
    const reply=await response.json();
    if (version!==workbenchDocumentVersion) return;
    if (!response.ok || typeof reply.text!=="string" || !reply.text.trim()) {
      region.replaceChildren(element("h3","","No edit produced"),
        element("p","",reply?.error || "The selected model did not return a document edit."));
      return;
    }
    const original=element("details","");
    original.append(element("summary","","Original text"),element("pre","pi-edit-text",attachment.contents));
    const save=element("button","button button-secondary","Download edited copy");
    save.type="button";
    save.addEventListener("click",()=>{
      const url=URL.createObjectURL(new Blob([reply.text],{type:"text/plain;charset=utf-8"}));
      const link=document.createElement("a");
      link.href=url;
      link.download=attachment.name.replace(/(\.(?:md|txt))$/i,"-edited$1");
      document.body.append(link); link.click(); link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),2000);
    });
    region.replaceChildren(element("h3","","Edited document preview"),
      element("p","field-note",(reply.method==="guided-local" ? "Guided edit by your local model. " : "") +
        "Check the draft before downloading. The original is unchanged."),
      original,element("pre","pi-edit-text",reply.text),save);
    region.scrollIntoView({block:"nearest"});
  } catch {
    if (version===workbenchDocumentVersion) region.replaceChildren(element("p","","The edit stopped. The original is unchanged."));
  } finally {
    busy=false;
    runButton.disabled=false;
    runButton.removeAttribute("aria-busy");
    updateChatModeControls();
    renderChatSidebar();
  }
}
