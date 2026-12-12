import { findEventBoundary, parseSseFrame } from "./sse.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const state = {
  config: null,
  view: "text",
  textMessages: [],
  visionHistory: [],
  omniHistory: [],
  visionFile: null,
  visionUpload: null,
  visionPreviewUrl: null,
  omniAttachments: [],
  customVoices: loadCustomVoices(),
  selectedVoiceId: "xiaoyan",
  ttsObjectUrl: null,
  busy: {
    text: false,
    vision: false,
    omni: false,
    asr: false,
    tts: false,
    preview: false,
  },
};

const recorderState = {
  recorder: null,
  stream: null,
  chunks: [],
  startedAt: 0,
  timer: null,
};

const viewTitles = {
  text: "文本对话",
  voice: "语音工坊",
  vision: "视觉理解",
  omni: "全模态体验",
};

const outputBindings = {
  temperature: "temperatureValue",
  topP: "topPValue",
  visionTemperature: "visionTemperatureValue",
  omniTemperature: "omniTemperatureValue",
  ttsSpeed: "speedValue",
  ttsPitch: "pitchValue",
  ttsVolume: "volumeValue",
};

const numberFormat = new Intl.NumberFormat("zh-CN");

document.addEventListener("DOMContentLoaded", init);

async function init() {
  bindNavigation();
  bindDialogs();
  bindTextWorkspace();
  bindVisionWorkspace();
  bindOmniWorkspace();
  bindVoiceWorkspace();
  bindRangeControls();
  restoreDebugParameters();
  updateCounters();
  await refreshConfig();
}

function bindNavigation() {
  $$("[data-view]").forEach((button) => {
    button.addEventListener("click", () => switchView(button.dataset.view));
  });
}

function switchView(view) {
  if (!viewTitles[view]) return;
  state.view = view;
  $$("[data-view]").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.view === view);
  });
  $$("[data-view-panel]").forEach((panel) => {
    const active = panel.dataset.viewPanel === view;
    panel.hidden = !active;
    panel.classList.toggle("is-active", active);
  });
  $("#breadcrumbTitle").textContent = viewTitles[view];
}

async function refreshConfig() {
  try {
    const response = await fetch("/api/config", { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    state.config = await response.json();
    populateModels();
    renderProviderStatus();
    renderVoices();
    updateVoiceCount();
  } catch (error) {
    console.error(error);
    toast("无法读取服务配置，请确认本地服务已启动", "error");
    $("#globalStatusTitle").textContent = "服务连接失败";
  }
}

function populateModels() {
  const bindings = [
    ["textModelSelect", state.config?.models?.text || []],
    ["visionModelSelect", state.config?.models?.vision || []],
    ["omniModelSelect", state.config?.models?.omni || []],
  ];
  for (const [id, models] of bindings) {
    const select = $(`#${id}`);
    select.replaceChildren();
    if (models.length === 0) {
      const option = new Option("未启用模型", "");
      select.add(option);
      select.disabled = true;
      continue;
    }
    select.disabled = false;
    for (const model of models) {
      const label = model.recommended ? `${model.label} · 推荐` : model.label;
      select.add(new Option(label, model.id));
    }
    select.value = models[0].id;
  }
}

function renderProviderStatus() {
  const providers = state.config?.providers;
  if (!providers) return;
  const configuredCount = Object.values(providers).filter((provider) => provider.configured).length;
  const dot = $("#globalStatusDot");
  dot.classList.toggle("is-live", configuredCount === 3);
  dot.classList.toggle("is-mixed", configuredCount > 0 && configuredCount < 3);

  const title =
    configuredCount === 3
      ? "3 项云端服务已连接"
      : configuredCount === 0
        ? "演示模式运行中"
        : `${configuredCount} / 3 项服务已连接`;
  $("#globalStatusTitle").textContent = title;

  setModeBadge(
    $("#textModeBadge"),
    providers.dashscope.configured ? "模型已连接" : "演示模式",
    providers.dashscope.configured ? "live" : "warning",
  );
  setModeBadge(
    $("#voiceModeBadge"),
    providers.xfyun.configured ? "讯飞已连接" : "讯飞未配置",
    providers.xfyun.configured ? "live" : "warning",
  );

  const visualReady = providers.dashscope.configured && providers.oss.configured;
  setModeBadge(
    $("#visionModeBadge"),
    visualReady ? "视觉链路已连接" : providers.dashscope.configured ? "缺少 OSS" : "演示模式",
    visualReady ? "live" : "warning",
  );
  setModeBadge(
    $("#omniModeBadge"),
    visualReady ? "全模态已连接" : providers.dashscope.configured ? "缺少 OSS" : "演示模式",
    visualReady ? "live" : "warning",
  );

  $("#providerList").replaceChildren(
    providerRow("QWEN", "百炼模型服务", "文本 / 视觉 / 全模态", providers.dashscope),
    providerRow("XF", "讯飞开放平台", "实时 ASR 与多音色 TTS", providers.xfyun),
    providerRow("OSS", "阿里云对象存储", "私有文件与短时签名访问", providers.oss),
  );
}

function setModeBadge(element, text, variant) {
  element.textContent = text;
  element.classList.toggle("is-live", variant === "live");
  element.classList.toggle("is-warning", variant === "warning");
}

function providerRow(icon, title, description, provider) {
  const row = document.createElement("div");
  row.className = "provider-row";
  const iconElement = document.createElement("span");
  iconElement.className = "provider-row-icon";
  iconElement.textContent = icon;
  const copy = document.createElement("div");
  const strong = document.createElement("strong");
  strong.textContent = title;
  const p = document.createElement("p");
  p.textContent =
    !provider.configured && provider.missing?.length
      ? `缺少：${provider.missing.join("、")}`
      : description;
  copy.append(strong, p);
  const status = document.createElement("span");
  status.className = `provider-state${provider.configured ? " ready" : ""}`;
  status.textContent = provider.configured ? "已配置" : "未配置";
  row.append(iconElement, copy, status);
  return row;
}

function bindDialogs() {
  $("#providerCard").addEventListener("click", () => showDialog("providerDialog"));
  $("#openGuideButton").addEventListener("click", () => showDialog("guideDialog"));
  $("#refreshStatusButton").addEventListener("click", async () => {
    await refreshConfig();
    toast("连接状态已刷新");
  });
  $("#recheckProviders").addEventListener("click", async () => {
    await refreshConfig();
    toast("已重新检查云端服务");
  });
  $$("[data-close-dialog]").forEach((button) => {
    button.addEventListener("click", () => closeDialog(button.dataset.closeDialog));
  });
  $$("dialog").forEach((dialog) => {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  });
}

function showDialog(id) {
  const dialog = $(`#${id}`);
  if (dialog && !dialog.open) dialog.showModal();
}

function closeDialog(id) {
  const dialog = $(`#${id}`);
  if (dialog?.open) dialog.close();
}

function bindTextWorkspace() {
  const prompt = $("#textPrompt");
  $("#sendTextButton").addEventListener("click", sendTextMessage);
  prompt.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendTextMessage();
    }
  });
  prompt.addEventListener("input", autoGrowTextarea);

  $("#textMessages").addEventListener("click", (event) => {
    const suggestion = event.target.closest("[data-prompt]");
    if (!suggestion) return;
    prompt.value = suggestion.dataset.prompt;
    autoGrowTextarea.call(prompt);
    prompt.focus();
  });

  $("#clearTextChat").addEventListener("click", () => {
    state.textMessages = [];
    renderTextWelcome();
    toast("文本会话已清空");
  });

  $$("[data-save-params], [data-apply-params]").forEach((button) => {
    button.addEventListener("click", () => {
      saveDebugParameters();
      toast(button.hasAttribute("data-save-params") ? "参数配置已保存" : "参数已应用");
    });
  });

  $$("[data-reset-params]").forEach((button) => {
    button.addEventListener("click", () => {
      const panel = button.closest("[data-parameter-panel]");
      resetPanelParameters(panel);
    });
  });
}

function renderTextWelcome() {
  const container = $("#textMessages");
  container.replaceChildren();
  const article = document.createElement("article");
  article.className = "message assistant-message welcome-message";
  const avatar = document.createElement("div");
  avatar.className = "assistant-avatar";
  avatar.textContent = "AI";
  const body = document.createElement("div");
  body.className = "message-body";
  body.append(
    messageMeta("模型助手", "随时开始"),
    makeRichContent(
      "你好，我会按照右侧的系统提示词和生成参数与你对话。\n\n试试一个复杂问题，观察参数变化对回答风格和长度的影响。",
    ),
  );
  const row = document.createElement("div");
  row.className = "suggestion-row";
  const suggestions = [
    [
      "整理产品方案",
      "请把以下业务需求整理成结构清晰的产品方案：面向企业知识库的智能问答，需要支持权限隔离、引用溯源和本地文件上传。",
    ],
    [
      "解释调试参数",
      "用通俗语言解释大模型的 Temperature 和 Top P 分别控制什么，并给出推荐配置。",
    ],
    ["生成发布文案", "请写一段 150 字左右的模型体验平台发布文案，语气专业、克制。"],
  ];
  for (const [label, dataPrompt] of suggestions) {
    const button = document.createElement("button");
    button.className = "suggestion";
    button.type = "button";
    button.dataset.prompt = dataPrompt;
    button.textContent = label;
    row.append(button);
  }
  body.append(row);
  article.append(avatar, body);
  container.append(article);
}

async function sendTextMessage() {
  if (state.busy.text) return;
  const prompt = $("#textPrompt");
  const content = prompt.value.trim();
  if (!content) {
    toast("请先输入消息", "warning");
    prompt.focus();
    return;
  }
  const model = $("#textModelSelect").value;
  if (!model) {
    toast("服务端尚未启用文本模型", "error");
    return;
  }

  $(".welcome-message", $("#textMessages"))?.remove();
  const userMessage = { role: "user", content };
  appendBasicMessage($("#textMessages"), userMessage, model);
  state.textMessages.push(userMessage);
  prompt.value = "";
  autoGrowTextarea.call(prompt);
  setBusy("text", true);

  const assistant = appendStreamingMessage($("#textMessages"), model);
  let answer = "";
  try {
    answer = await streamChat({
      model,
      purpose: "text",
      systemPrompt: $("#systemPrompt").value,
      parameters: {
        temperature: Number($("#temperature").value),
        topP: Number($("#topP").value),
        maxTokens: Number($("#maxTokens").value),
      },
      messages: state.textMessages,
      onDelta(delta) {
        answer += delta;
        updateStreamingMessage(assistant, answer);
      },
    });
    if (!answer.trim()) {
      throw new Error("模型未返回可显示文本，请重试或提高最大输出长度");
    }
    finalizeStreamingMessage(assistant, answer, model);
    state.textMessages.push({ role: "assistant", content: answer });
  } catch (error) {
    renderStreamError(assistant, error);
    toast(error.message, "error");
  } finally {
    setBusy("text", false);
  }
}

function bindRangeControls() {
  $$(".range").forEach((range) => {
    updateRangeAppearance(range);
    range.addEventListener("input", () => {
      updateRangeAppearance(range);
      const outputId = outputBindings[range.id];
      if (outputId) {
        const value = Number(range.value);
        $(`#${outputId}`).textContent =
          range.id === "temperature" || range.id === "visionTemperature" || range.id === "omniTemperature"
            ? value.toFixed(range.step === "0.1" ? 2 : 1)
            : String(Math.round(value));
      }
    });
  });
}

function updateRangeAppearance(range) {
  const min = Number(range.min || 0);
  const max = Number(range.max || 100);
  const percent = ((Number(range.value) - min) / Math.max(1, max - min)) * 100;
  range.style.setProperty("--range-progress", `${percent}%`);
  range.style.background =
    `linear-gradient(to right, var(--accent) 0%, var(--accent) ${percent}%, ` +
    `#e3e8e5 ${percent}%, #e3e8e5 100%)`;
}

function bindVisionWorkspace() {
  const input = $("#visionFileInput");
  const dropzone = $("#visionDropzone");
  input.addEventListener("change", () => {
    const [file] = input.files;
    if (file) setVisionFile(file);
  });
  dropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    dropzone.classList.add("is-dragging");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("is-dragging"));
  dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    dropzone.classList.remove("is-dragging");
    const [file] = [...(event.dataTransfer?.files || [])];
    if (file) setVisionFile(file);
  });
  $("#removeVisionImage").addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    clearVisionFile();
  });
  $("#analyzeVisionButton").addEventListener("click", analyzeVision);
  $$("[data-vision-prompt]").forEach((button) => {
    button.addEventListener("click", () => {
      $("#visionPrompt").value = button.dataset.visionPrompt;
    });
  });
}

function setVisionFile(file) {
  if (!file.type.startsWith("image/")) {
    toast("请选择 JPG、PNG、WEBP 或 GIF 图片", "error");
    return;
  }
  if (file.size > maxUploadBytes()) {
    toast(`图片不能超过 ${maxUploadMegabytes()} MB`, "error");
    return;
  }
  clearVisionFile(false);
  state.visionFile = file;
  state.visionUpload = null;
  state.visionHistory = [];
  state.visionPreviewUrl = URL.createObjectURL(file);
  $("#visionPreview").src = state.visionPreviewUrl;
  $("#visionPreview").hidden = false;
  $("#visionDropzoneEmpty").hidden = true;
  $("#removeVisionImage").hidden = false;
  resetVisionResult();
}

function clearVisionFile(showToast = true) {
  if (state.visionPreviewUrl) URL.revokeObjectURL(state.visionPreviewUrl);
  state.visionPreviewUrl = null;
  state.visionFile = null;
  state.visionUpload = null;
  state.visionHistory = [];
  $("#visionFileInput").value = "";
  $("#visionPreview").removeAttribute("src");
  $("#visionPreview").hidden = true;
  $("#visionDropzoneEmpty").hidden = false;
  $("#removeVisionImage").hidden = true;
  resetVisionResult();
  if (showToast) toast("图片已移除");
}

function resetVisionResult() {
  const result = $("#visionResult");
  result.replaceChildren();
  const empty = document.createElement("div");
  empty.className = "result-empty";
  const label = document.createElement("span");
  label.textContent = "分析结果";
  const copy = document.createElement("p");
  copy.textContent = "上传图片并提问后，模型回复会显示在这里。";
  empty.append(label, copy);
  result.append(empty);
}

async function analyzeVision() {
  if (state.busy.vision) return;
  if (!state.visionFile) {
    toast("请先上传一张图片", "warning");
    return;
  }
  const prompt = $("#visionPrompt").value.trim();
  if (!prompt) {
    toast("请输入希望模型分析的问题", "warning");
    return;
  }
  const model = $("#visionModelSelect").value;
  if (!model) {
    toast("服务端尚未启用视觉模型", "error");
    return;
  }
  const providers = state.config?.providers;
  if (state.visionFile && !providers?.oss.configured && providers?.dashscope.configured) {
    toast("真实视觉调用需要先配置 OSS", "error");
    showDialog("providerDialog");
    return;
  }

  setBusy("vision", true);
  const result = renderResultLoading("正在读取图像并生成分析");
  try {
    if (providers?.oss.configured && !state.visionUpload) {
      showUploadOverlay(true, "正在上传到私有 OSS");
      state.visionUpload = await uploadFile(state.visionFile, (percent) => {
        setUploadProgress(percent);
        $("#visionUploadText").textContent = `正在上传到 OSS · ${percent}%`;
      });
      showUploadOverlay(false);
    }

    const content = [{ type: "text", text: prompt }];
    if (state.visionUpload?.url) {
      content.push({ type: "image_url", image_url: { url: state.visionUpload.url } });
    }
    const messages = [...state.visionHistory, { role: "user", content }];
    let answer = "";
    let renderFrame = null;
    answer = await streamChat({
      model,
      purpose: "vision",
      systemPrompt: $("#visionSystemPrompt").value,
      parameters: {
        temperature: Number($("#visionTemperature").value),
        maxTokens: Number($("#visionMaxTokens").value),
      },
      messages,
      onDelta(delta) {
        answer += delta;
        if (renderFrame === null) {
          renderFrame = requestAnimationFrame(() => {
            renderFrame = null;
            renderVisionResultStreaming(answer);
          });
        }
      },
    });
    if (renderFrame !== null) cancelAnimationFrame(renderFrame);
    if (!answer.trim()) {
      throw new Error("模型未返回可显示文本，请重试或提高最大输出长度");
    }
    renderVisionResultText(answer, false);
    state.visionHistory.push({ role: "user", content }, { role: "assistant", content: answer });
  } catch (error) {
    renderVisionError(error);
    toast(error.message, "error");
  } finally {
    showUploadOverlay(false);
    setBusy("vision", false);
    result?.classList.remove("is-loading");
  }
}

function showUploadOverlay(show, text = "正在上传到私有 OSS") {
  $("#visionUploadOverlay").hidden = !show;
  $("#visionUploadText").textContent = text;
  if (show) setUploadProgress(0);
}

function setUploadProgress(percent) {
  $("#visionUploadProgress").style.width = `${Math.max(0, Math.min(100, percent))}%`;
}

function renderResultLoading(text) {
  const container = $("#visionResult");
  container.replaceChildren();
  const result = document.createElement("div");
  result.className = "result-content is-loading";
  const head = document.createElement("div");
  head.className = "result-content-head";
  const strong = document.createElement("strong");
  strong.textContent = text;
  const spinner = document.createElement("span");
  spinner.className = "spinner";
  head.append(strong, spinner);
  const content = document.createElement("div");
  content.className = "message-content typing-cursor";
  result.append(head, content);
  container.append(result);
  return result;
}

function renderVisionResultText(text, streaming) {
  const container = $("#visionResult");
  let result = $(".result-content", container);
  if (!result) result = renderResultLoading("视觉分析");
  const head = $(".result-content-head", result);
  if (head) {
    head.replaceChildren();
    const strong = document.createElement("strong");
    strong.textContent = streaming ? "模型正在分析" : "分析完成";
    head.append(strong);
  }
  const content = $(".message-content", result);
  content.classList.toggle("typing-cursor", streaming);
  if (streaming) {
    content.textContent = text || "模型正在分析…";
  } else {
    renderRichTextSafely(content, text);
  }
}

function renderVisionResultStreaming(text) {
  const container = $("#visionResult");
  let result = $(".result-content", container);
  if (!result) result = renderResultLoading("视觉分析");
  const head = $(".result-content-head", result);
  if (head) {
    head.replaceChildren();
    const strong = document.createElement("strong");
    strong.textContent = `模型正在分析 · ${text.length} 字`;
    head.append(strong);
  }
  const content = $(".message-content", result);
  content.classList.add("typing-cursor");
  content.textContent = text || "模型正在分析…";
}

function renderVisionError(error) {
  const container = $("#visionResult");
  container.replaceChildren();
  const result = document.createElement("div");
  result.className = "result-content";
  const head = document.createElement("div");
  head.className = "result-content-head";
  const strong = document.createElement("strong");
  strong.textContent = "分析失败";
  head.append(strong);
  const content = document.createElement("div");
  content.className = "message-content";
  content.textContent = error.message;
  result.append(head, content);
  container.append(result);
}

function bindOmniWorkspace() {
  const fileBindings = [
    ["#omniImageInput", "image"],
    ["#omniAudioInput", "audio"],
    ["#omniVideoInput", "video"],
  ];
  for (const [selector, kind] of fileBindings) {
    $(selector).addEventListener("change", (event) => {
      const file = event.target.files[0];
      if (file) addOmniFile(file, kind);
      event.target.value = "";
    });
  }
  $("#sendOmniButton").addEventListener("click", sendOmniMessage);
  $("#omniPrompt").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendOmniMessage();
    }
  });
  $("#omniPrompt").addEventListener("input", autoGrowTextarea);
  $("#clearOmniInputs").addEventListener("click", clearOmniWorkspace);
  $("#omniAttachments").addEventListener("click", (event) => {
    const remove = event.target.closest("[data-remove-attachment]");
    if (!remove) return;
    const attachment = state.omniAttachments.find((item) => item.id === remove.dataset.removeAttachment);
    if (attachment?.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
    state.omniAttachments = state.omniAttachments.filter((item) => item.id !== remove.dataset.removeAttachment);
    renderOmniAttachments();
  });
}

function addOmniFile(file, kind) {
  const expectedPrefix = `${kind}/`;
  if (!file.type.startsWith(expectedPrefix)) {
    toast(`请选择有效的${kind === "image" ? "图片" : kind === "audio" ? "音频" : "视频"}文件`, "error");
    return;
  }
  if (file.size > maxUploadBytes()) {
    toast(`文件不能超过 ${maxUploadMegabytes()} MB`, "error");
    return;
  }
  if (state.omniAttachments.length >= 5) {
    toast("每轮最多添加 5 个文件", "warning");
    return;
  }
  state.omniAttachments.push({
    id: crypto.randomUUID(),
    file,
    kind,
    status: "selected",
    upload: null,
    previewUrl: kind === "image" ? URL.createObjectURL(file) : null,
  });
  renderOmniAttachments();
}

function renderOmniAttachments() {
  const strip = $("#omniAttachments");
  $$(".attachment-chip", strip).forEach((chip) => chip.remove());
  for (const attachment of state.omniAttachments) {
    const chip = document.createElement("div");
    chip.className = `attachment-chip${attachment.status === "uploading" ? " is-uploading" : ""}`;
    const type = document.createElement("span");
    type.className = "attachment-type";
    type.textContent =
      attachment.status === "uploading"
        ? "%"
        : attachment.kind === "image"
          ? "IMG"
          : attachment.kind === "audio"
            ? "AUD"
            : "VID";
    const name = document.createElement("span");
    name.textContent = attachment.file.name;
    name.title = attachment.file.name;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.dataset.removeAttachment = attachment.id;
    remove.setAttribute("aria-label", `移除 ${attachment.file.name}`);
    remove.innerHTML =
      '<svg viewBox="0 0 14 14" fill="none"><path d="m4 4 6 6M10 4l-6 6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
    remove.disabled = state.busy.omni;
    chip.append(type, name, remove);
    strip.insertBefore(chip, $(".add-attachment", strip));
  }
}

function clearOmniWorkspace() {
  if (state.busy.omni) return;
  for (const attachment of state.omniAttachments) {
    if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
  }
  state.omniAttachments = [];
  state.omniHistory = [];
  $("#omniPrompt").value = "";
  autoGrowTextarea.call($("#omniPrompt"));
  renderOmniAttachments();
  resetOmniMessages();
  toast("多模态输入和会话已清空");
}

function resetOmniMessages() {
  const container = $("#omniMessages");
  container.replaceChildren();
  const article = document.createElement("article");
  article.className = "message assistant-message welcome-message";
  const avatar = document.createElement("div");
  avatar.className = "assistant-avatar omni-avatar";
  avatar.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="1.6"/><path d="M12 4v3M12 17v3M4 12h3M17 12h3M6.3 6.3l2.1 2.1M15.6 15.6l2.1 2.1M17.7 6.3l-2.1 2.1M8.4 15.6l-2.1 2.1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  const body = document.createElement("div");
  body.className = "message-body";
  body.append(
    messageMeta("全模态助手", "准备就绪"),
    makeRichContent("添加文件并描述你的任务，我会结合不同模态的信息给出回答。"),
  );
  article.append(avatar, body);
  container.append(article);
}

async function sendOmniMessage() {
  if (state.busy.omni) return;
  const prompt = $("#omniPrompt").value.trim();
  if (!prompt && state.omniAttachments.length === 0) {
    toast("请输入问题或添加至少一个文件", "warning");
    return;
  }
  const model = $("#omniModelSelect").value;
  if (!model) {
    toast("服务端尚未启用全模态模型", "error");
    return;
  }
  const providers = state.config?.providers;
  if (state.omniAttachments.length && !providers?.oss.configured && providers?.dashscope.configured) {
    toast("上传本地文件前需要先配置 OSS", "error");
    showDialog("providerDialog");
    return;
  }

  setBusy("omni", true);
  try {
    if (providers?.oss.configured) {
      await uploadOmniAttachments();
    }
    const content = [];
    if (prompt) content.push({ type: "text", text: prompt });
    for (const attachment of state.omniAttachments) {
      if (!attachment.upload) continue;
      if (attachment.kind === "image") {
        content.push({ type: "image_url", image_url: { url: attachment.upload.url } });
      } else if (attachment.kind === "audio") {
        content.push({
          type: "input_audio",
          input_audio: {
            data: attachment.upload.url,
            format: audioFormat(attachment.file),
          },
        });
      } else {
        content.push({ type: "video_url", video_url: { url: attachment.upload.url } });
      }
    }

    $(".welcome-message", $("#omniMessages"))?.remove();
    appendOmniUserMessage(prompt, state.omniAttachments);
    const userTurn = { role: "user", content };
    const messages = [...state.omniHistory, userTurn];
    const assistant = appendStreamingMessage($("#omniMessages"), model, true);
    let answer = "";
    answer = await streamChat({
      model,
      purpose: "omni",
      systemPrompt: $("#omniSystemPrompt").value,
      parameters: {
        temperature: Number($("#omniTemperature").value),
        maxTokens: Number($("#omniMaxTokens").value),
      },
      messages,
      onDelta(delta) {
        answer += delta;
        updateStreamingMessage(assistant, answer);
      },
    });
    if (!answer.trim()) {
      throw new Error("模型未返回可显示文本，请重试或提高最大输出长度");
    }
    finalizeStreamingMessage(assistant, answer, model);
    state.omniHistory.push(userTurn, { role: "assistant", content: answer });
    state.omniAttachments = [];
    renderOmniAttachments();
    $("#omniPrompt").value = "";
    autoGrowTextarea.call($("#omniPrompt"));

    if ($("#omniSpeakReply").checked && answer) {
      if (state.config?.providers?.xfyun.configured) {
        const audioUrl = await synthesizeToObjectUrl(answer.slice(0, 1200));
        await playAudioUrl(audioUrl);
        toast("已使用当前音色朗读回复");
      } else {
        toast("回复完成；配置讯飞语音后可自动朗读", "warning");
      }
    }
  } catch (error) {
    if (error.message) toast(error.message, "error");
  } finally {
    setBusy("omni", false);
  }
}

async function uploadOmniAttachments() {
  for (const attachment of state.omniAttachments) {
    if (attachment.upload) continue;
    attachment.status = "uploading";
    renderOmniAttachments();
    try {
      attachment.upload = await uploadFile(attachment.file);
      attachment.status = "uploaded";
    } catch (error) {
      attachment.status = "error";
      throw error;
    } finally {
      renderOmniAttachments();
    }
  }
}

function appendOmniUserMessage(text, attachments) {
  const article = document.createElement("article");
  article.className = "message user-message";
  const body = document.createElement("div");
  body.className = "message-body";
  const meta = messageMeta("你", formatTime());
  const content = document.createElement("div");
  content.className = "message-content";
  if (text) {
    const p = document.createElement("p");
    p.textContent = text;
    content.append(p);
  }
  if (attachments.length) {
    const fileLine = document.createElement("p");
    fileLine.className = "muted-copy";
    fileLine.textContent = `已附加：${attachments.map((item) => item.file.name).join("、")}`;
    content.append(fileLine);
  }
  body.append(meta, content);
  article.append(body);
  $("#omniMessages").append(article);
  scrollToBottom($("#omniMessages"));
}

function bindVoiceWorkspace() {
  $("#voiceSearch").addEventListener("input", renderVoices);
  $("#ttsText").addEventListener("input", updateCounters);
  $("#recordButton").addEventListener("click", toggleRecording);
  $("#asrFileInput").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("audio/")) {
      toast("请选择有效的音频文件", "error");
      return;
    }
    await transcribeAudioBlob(file);
  });
  $("#copyTranscriptButton").addEventListener("click", async () => {
    const text = $("#transcriptText").value.trim();
    if (!text) return toast("当前没有可复制的内容", "warning");
    await navigator.clipboard.writeText(text);
    toast("识别文本已复制");
  });
  $("#transcriptText").addEventListener("input", updateTranscriptMeta);
  $("#synthesizeButton").addEventListener("click", synthesizePageAudio);
  $("#playTtsButton").addEventListener("click", toggleTtsPlayback);
  $("#downloadTtsButton").addEventListener("click", downloadTtsAudio);
  $("#ttsAudio").addEventListener("timeupdate", updateAudioProgress);
  $("#ttsAudio").addEventListener("loadedmetadata", updateAudioMetadata);
  $("#ttsAudio").addEventListener("ended", resetPlayButton);

  $("#voiceList").addEventListener("click", (event) => {
    const play = event.target.closest("[data-preview-voice]");
    if (play) {
      event.stopPropagation();
      previewVoice(play.dataset.previewVoice);
      return;
    }
    const item = event.target.closest("[data-voice-id]");
    if (!item) return;
    state.selectedVoiceId = item.dataset.voiceId;
    renderVoices();
    toast(`已选择「${item.dataset.voiceName}」`);
  });

  $("#openVoiceImport").addEventListener("click", () => showDialog("voiceImportDialog"));
  $("#voicePackInput").addEventListener("change", importVoicePack);
  $("#voiceImportForm").addEventListener("submit", importSingleVoice);
}

function allVoices() {
  return [...(state.config?.voices || []), ...state.customVoices];
}

function renderVoices() {
  const container = $("#voiceList");
  const query = $("#voiceSearch").value.trim().toLowerCase();
  const voices = allVoices().filter((voice) => {
    return [voice.name, voice.language, voice.style, voice.id]
      .join(" ")
      .toLowerCase()
      .includes(query);
  });
  container.replaceChildren();
  if (!voices.length) {
    const empty = document.createElement("div");
    empty.className = "voice-empty";
    empty.textContent = query ? "没有匹配的音色" : "音色库正在加载";
    container.append(empty);
    return;
  }
  if (!voices.some((voice) => voice.id === state.selectedVoiceId)) {
    state.selectedVoiceId = voices[0].id;
  }
  for (const voice of voices) {
    const selected = voice.id === state.selectedVoiceId;
    const button = document.createElement("button");
    button.type = "button";
    button.className = `voice-item${selected ? " is-selected" : ""}`;
    button.dataset.voiceId = voice.id;
    button.dataset.voiceName = voice.name;
    button.dataset.color = voice.color || "slate";
    button.setAttribute("aria-pressed", String(selected));

    const avatar = document.createElement("span");
    avatar.className = "voice-avatar";
    avatar.textContent = voice.name.slice(0, 1);
    const copy = document.createElement("span");
    copy.className = "voice-copy";
    const name = document.createElement("strong");
    name.textContent = voice.name;
    const language = document.createElement("small");
    language.textContent = `${voice.gender || "音色"} · ${voice.language || "普通话"}`;
    const style = document.createElement("span");
    style.textContent = voice.style || voice.description || "通用风格";
    copy.append(name, language, style);
    const check = document.createElement("span");
    check.className = "voice-check";
    check.textContent = "✓";
    const play = document.createElement("span");
    play.className = "voice-play";
    play.dataset.previewVoice = voice.id;
    play.setAttribute("role", "button");
    play.setAttribute("title", "试听音色");
    play.innerHTML =
      '<svg viewBox="0 0 12 12" fill="none"><path d="m4 2.5 5 3.5-5 3.5v-7Z" fill="currentColor"/></svg>';
    button.append(avatar, copy, check, play);
    container.append(button);
  }
}

function updateVoiceCount() {
  $("#voiceCount").textContent = `${allVoices().length} 个可用音色`;
}

async function previewVoice(voiceId) {
  if (state.busy.preview) return;
  const voice = allVoices().find((item) => item.id === voiceId);
  if (!voice) return;
  if (!state.config?.providers?.xfyun.configured) {
    previewWithBrowser(voice);
    toast("当前为浏览器试听；配置讯飞后将使用真实云端音色", "warning");
    return;
  }
  state.busy.preview = true;
  toast(`正在生成「${voice.name}」试听`);
  try {
    const url = await synthesizeToObjectUrl(`你好，我是${voice.name}。很高兴为你提供语音服务。`, voiceId);
    await playAudioUrl(url);
  } catch (error) {
    toast(error.message, "error");
  } finally {
    state.busy.preview = false;
  }
}

function previewWithBrowser(voice) {
  if (!("speechSynthesis" in window)) {
    toast("当前浏览器不支持本地语音试听", "error");
    return;
  }
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(
    `你好，我是${voice.name}。当前使用浏览器本地音色进行演示试听。`,
  );
  utterance.lang = voice.language?.includes("粤语") ? "zh-HK" : "zh-CN";
  utterance.rate = 0.92;
  window.speechSynthesis.speak(utterance);
}

function importSingleVoice(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const voice = {
    id: String(data.get("voiceId") || "").trim(),
    name: String(data.get("voiceName") || "").trim(),
    language: String(data.get("voiceLanguage") || "普通话"),
    gender: "音色",
    style: String(data.get("voiceStyle") || "已授权 · 自定义"),
    description: "从讯飞控制台导入的授权音色",
    color: "mint",
    custom: true,
  };
  if (!voice.id || !voice.name) return;
  const added = addCustomVoices([voice]);
  form.reset();
  closeDialog("voiceImportDialog");
  if (added) toast(`已添加音色「${voice.name}」`);
}

async function importVoicePack(event) {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const list = Array.isArray(parsed) ? parsed : parsed.voices;
    if (!Array.isArray(list)) throw new Error("JSON 中未找到 voices 数组");
    const normalized = list
      .map((item) => ({
        id: String(item.id || item.vcn || "").trim(),
        name: String(item.name || item.label || "").trim(),
        language: String(item.language || "普通话"),
        gender: String(item.gender || "音色"),
        style: String(item.style || "自定义 · 授权音色"),
        description: String(item.description || "从音色包导入"),
        color: "mint",
        custom: true,
      }))
      .filter((item) => item.id && item.name);
    if (!normalized.length) throw new Error("音色包中没有有效音色");
    addCustomVoices(normalized);
    closeDialog("voiceImportDialog");
    toast(`已从音色包导入 ${normalized.length} 个音色`);
  } catch (error) {
    toast(`音色包解析失败：${error.message}`, "error");
  }
}

function addCustomVoices(voices) {
  const existing = new Set(allVoices().map((voice) => voice.id));
  const additions = voices.filter((voice) => !existing.has(voice.id));
  state.customVoices.push(...additions);
  saveCustomVoices();
  renderVoices();
  updateVoiceCount();
  return additions.length > 0;
}

function loadCustomVoices() {
  try {
    const saved = JSON.parse(localStorage.getItem("model-experience-custom-voices") || "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

function saveCustomVoices() {
  localStorage.setItem("model-experience-custom-voices", JSON.stringify(state.customVoices));
}

async function toggleRecording() {
  if (state.busy.asr) return;
  if (recorderState.recorder?.state === "recording") {
    stopRecording();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    toast("当前浏览器不支持麦克风录音，请上传音频文件", "error");
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : "";
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    recorderState.stream = stream;
    recorderState.recorder = recorder;
    recorderState.chunks = [];
    recorderState.startedAt = Date.now();
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size) recorderState.chunks.push(event.data);
    });
    recorder.addEventListener("stop", async () => {
      clearInterval(recorderState.timer);
      const blob = new Blob(recorderState.chunks, { type: recorder.mimeType || "audio/webm" });
      stopMediaStream();
      setRecordingUi(false);
      await transcribeAudioBlob(blob);
    });
    recorder.start(250);
    setRecordingUi(true);
    recorderState.timer = setInterval(() => {
      const seconds = Math.min(60, Math.floor((Date.now() - recorderState.startedAt) / 1000));
      $("#recordSubtitle").textContent = `正在录音 · ${seconds} 秒 / 60 秒`;
      if (seconds >= 60) stopRecording();
    }, 250);
  } catch (error) {
    toast(
      error.name === "NotAllowedError" ? "麦克风权限被拒绝" : "无法启动麦克风录音",
      "error",
    );
  }
}

function stopRecording() {
  if (recorderState.recorder?.state === "recording") recorderState.recorder.stop();
}

function stopMediaStream() {
  recorderState.stream?.getTracks().forEach((track) => track.stop());
  recorderState.stream = null;
  recorderState.recorder = null;
}

function setRecordingUi(recording) {
  $("#recordButton").classList.toggle("is-recording", recording);
  $("#recordButton").setAttribute("aria-label", recording ? "停止录音" : "开始录音");
  $("#recordTitle").textContent = recording ? "正在聆听" : "点击开始录音";
  $("#recordSubtitle").textContent = recording ? "正在录音 · 0 秒 / 60 秒" : "最长 60 秒，或从本地上传音频";
  $("#waveform").classList.toggle("is-recording", recording);
}

async function transcribeAudioBlob(blob) {
  if (state.busy.asr) return;
  if (!state.config?.providers?.xfyun.configured) {
    toast("语音识别需要先配置讯飞 IAT 服务", "error");
    showDialog("providerDialog");
    return;
  }
  state.busy.asr = true;
  $("#transcriptStatus").textContent = "正在转换 16 kHz PCM 并识别";
  try {
    const pcm = await audioBlobToPcm16(blob);
    const response = await fetch("/api/asr", {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: pcm,
    });
    const data = await parseApiResponse(response);
    $("#transcriptText").value = data.text || "";
    $("#transcriptStatus").textContent = data.text ? "识别完成" : "没有识别到清晰语音";
    updateTranscriptMeta();
    if (data.text) toast("语音识别完成");
  } catch (error) {
    $("#transcriptStatus").textContent = "识别失败";
    toast(error.message, "error");
  } finally {
    state.busy.asr = false;
  }
}

async function audioBlobToPcm16(blob) {
  const arrayBuffer = await blob.arrayBuffer();
  const audioContext = new AudioContext();
  let decoded;
  try {
    decoded = await audioContext.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    await audioContext.close().catch(() => {});
  }
  const duration = Math.min(decoded.duration, 60);
  if (duration < 0.1) throw new Error("音频过短，无法识别");
  const targetSampleRate = 16000;
  const targetLength = Math.max(1, Math.ceil(duration * targetSampleRate));
  const offline = new OfflineAudioContext(1, targetLength, targetSampleRate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start(0, 0, duration);
  const rendered = await offline.startRendering();
  const floatData = rendered.getChannelData(0);
  const pcm = new Int16Array(floatData.length);
  for (let index = 0; index < floatData.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, floatData[index]));
    pcm[index] = sample < 0 ? sample * 32768 : sample * 32767;
  }
  return pcm.buffer;
}

function updateTranscriptMeta() {
  const text = $("#transcriptText").value;
  $("#transcriptChars").textContent = `${text.length} 字`;
}

async function synthesizePageAudio() {
  if (state.busy.tts) return;
  const text = $("#ttsText").value.trim();
  if (!text) {
    toast("请先输入需要合成的文本", "warning");
    return;
  }
  if (!state.config?.providers?.xfyun.configured) {
    if (!("speechSynthesis" in window)) {
      toast("语音合成需要先配置讯飞 TTS 服务", "error");
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "zh-CN";
    utterance.rate = Math.max(0.5, Number($("#ttsSpeed").value) / 50);
    window.speechSynthesis.speak(utterance);
    $("#audioDuration").textContent = "浏览器本地演示";
    toast("当前使用浏览器本地语音；配置讯飞可生成并下载 MP3", "warning");
    return;
  }

  state.busy.tts = true;
  setButtonLoading($("#synthesizeButton"), true, "正在合成");
  try {
    const url = await synthesizeToObjectUrl(text);
    if (state.ttsObjectUrl) URL.revokeObjectURL(state.ttsObjectUrl);
    state.ttsObjectUrl = url;
    const audio = $("#ttsAudio");
    audio.src = url;
    audio.load();
    $("#playTtsButton").disabled = false;
    $("#downloadTtsButton").disabled = false;
    toast("语音合成完成");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    state.busy.tts = false;
    setButtonLoading($("#synthesizeButton"), false, "生成语音");
  }
}

async function synthesizeToObjectUrl(text, voiceId = state.selectedVoiceId) {
  const response = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text,
      voice: voiceId,
      speed: Number($("#ttsSpeed").value),
      pitch: Number($("#ttsPitch").value),
      volume: Number($("#ttsVolume").value),
    }),
  });
  if (!response.ok) {
    const data = await parseApiResponse(response);
    throw new Error(data.error?.message || "语音合成失败");
  }
  const blob = await response.blob();
  return URL.createObjectURL(blob);
}

function toggleTtsPlayback() {
  const audio = $("#ttsAudio");
  if (!audio.src) return;
  if (audio.paused) {
    audio.play().catch((error) => toast(error.message, "error"));
  } else {
    audio.pause();
  }
}

async function playAudioUrl(url) {
  const audio = $("#ttsAudio");
  if (state.ttsObjectUrl && state.ttsObjectUrl !== url) URL.revokeObjectURL(state.ttsObjectUrl);
  state.ttsObjectUrl = url;
  audio.src = url;
  audio.load();
  $("#playTtsButton").disabled = false;
  $("#downloadTtsButton").disabled = false;
  await audio.play();
}

function downloadTtsAudio() {
  const audio = $("#ttsAudio");
  if (!audio.src) return;
  const link = document.createElement("a");
  link.href = audio.src;
  link.download = `模型体验-${selectedVoiceName()}-${Date.now()}.mp3`;
  document.body.append(link);
  link.click();
  link.remove();
}

function updateAudioProgress() {
  const audio = $("#ttsAudio");
  const percent = audio.duration ? (audio.currentTime / audio.duration) * 100 : 0;
  $("#audioProgress").style.width = `${Math.min(100, percent)}%`;
}

function updateAudioMetadata() {
  const audio = $("#ttsAudio");
  $("#audioDuration").textContent = formatDuration(audio.duration);
}

function resetPlayButton() {
  $("#audioProgress").style.width = "0%";
}

function selectedVoiceName() {
  return allVoices().find((voice) => voice.id === state.selectedVoiceId)?.name || "默认音色";
}

function updateCounters() {
  $("#systemPromptCount").textContent = `${$("#systemPrompt").value.length} / 4000`;
  $("#ttsCharCount").textContent = `${$("#ttsText").value.length} / 4000`;
  updateTranscriptMeta();
}

function saveDebugParameters() {
  const value = {
    systemPrompt: $("#systemPrompt").value,
    temperature: $("#temperature").value,
    topP: $("#topP").value,
    maxTokens: $("#maxTokens").value,
  };
  localStorage.setItem("model-experience-debug-params", JSON.stringify(value));
}

function restoreDebugParameters() {
  try {
    const value = JSON.parse(localStorage.getItem("model-experience-debug-params") || "null");
    if (!value) return;
    if (typeof value.systemPrompt === "string") $("#systemPrompt").value = value.systemPrompt;
    if (value.temperature) $("#temperature").value = value.temperature;
    if (value.topP) $("#topP").value = value.topP;
    if (value.maxTokens) $("#maxTokens").value = value.maxTokens;
    $$(".range").forEach(updateRangeAppearance);
    $("#temperatureValue").textContent = Number($("#temperature").value).toFixed(2);
    $("#topPValue").textContent = Number($("#topP").value).toFixed(2);
  } catch {
    // Ignore malformed local preferences.
  }
}

function resetPanelParameters(panel) {
  const isText = panel.closest("#view-text");
  const isVision = panel.closest("#view-vision");
  const isOmni = panel.closest("#view-omni");
  if (isText) {
    $("#systemPrompt").value =
      "你是一位严谨、清晰的企业级 AI 助手。回答应结构化，优先给出结论，并在不确定时明确说明。";
    $("#temperature").value = "0.7";
    $("#topP").value = "0.8";
    $("#maxTokens").value = "4096";
    $("#temperatureValue").textContent = "0.70";
    $("#topPValue").textContent = "0.80";
  } else if (isVision) {
    $("#visionSystemPrompt").value =
      "你是一名专业的视觉分析助手。请客观描述画面，区分事实与推测；提取文字时保持原有结构，不要遗漏小字。";
    $("#visionTemperature").value = "0.3";
    $("#visionMaxTokens").value = "2048";
    $("#visionTemperatureValue").textContent = "0.30";
  } else if (isOmni) {
    $("#omniSystemPrompt").value =
      "你是一名善于整合图文音视频信息的全模态助手。回答时说明信息来自哪一个输入，并主动指出不确定之处。";
    $("#omniTemperature").value = "0.6";
    $("#omniMaxTokens").value = "2048";
    $("#omniTemperatureValue").textContent = "0.60";
  }
  $$(".range", panel).forEach(updateRangeAppearance);
  updateCounters();
  toast("已恢复本面板的默认参数");
}

async function streamChat(payload, callbacks = {}) {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const data = await parseApiResponse(response);
    throw new Error(data.error?.message || `模型请求失败（HTTP ${response.status}）`);
  }
  if (response.headers.get("x-demo-mode") === "true") {
    toast("当前为演示回复；配置百炼密钥后会调用真实模型", "warning");
  }
  if (!response.body) throw new Error("浏览器不支持流式响应");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  let aggregate = "";
  let reasoningAggregate = "";
  let finishReason = null;

  const processFrame = (frame) => {
    const result = parseSseFrame(frame);
    if (result.done) return true;
    if (result.error) throw new Error(result.error);
    if (result.content) {
      aggregate += result.content;
      callbacks.onDelta?.(result.content);
    }
    if (result.reasoningContent) {
      reasoningAggregate += result.reasoningContent;
      callbacks.onReasoning?.(result.reasoningContent);
    }
    if (result.finishReason) finishReason = result.finishReason;
    if (result.usage) callbacks.onUsage?.(result.usage);
    return false;
  };

  while (!finished) {
    const { value, done } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      if (buffer.trim()) processFrame(buffer);
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    let boundary = findEventBoundary(buffer);
    while (boundary.index >= 0) {
      const frame = buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary.length);
      if (processFrame(frame)) finished = true;
      if (finished) break;
      boundary = findEventBoundary(buffer);
    }
  }
  if (!aggregate.trim() && reasoningAggregate.trim()) {
    return (
      `模型在生成最终答案前结束了输出${
        finishReason === "length" ? "（已达到最大输出长度）" : ""
      }。以下是已生成的推理内容：\n\n${reasoningAggregate.trim()}`
    );
  }
  return aggregate;
}

function appendBasicMessage(container, message, model) {
  const article = document.createElement("article");
  article.className = "message user-message";
  const body = document.createElement("div");
  body.className = "message-body";
  body.append(messageMeta("你", formatTime()), makeRichContent(message.content));
  article.append(body);
  container.append(article);
  scrollToBottom(container);
  return article;
}

function appendStreamingMessage(container, model, omni = false) {
  const article = document.createElement("article");
  article.className = "message assistant-message";
  const avatar = document.createElement("div");
  avatar.className = `assistant-avatar${omni ? " omni-avatar" : ""}`;
  if (omni) {
    avatar.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="1.6"/><path d="M12 4v3M12 17v3M4 12h3M17 12h3M6.3 6.3l2.1 2.1M15.6 15.6l2.1 2.1M17.7 6.3l-2.1 2.1M8.4 15.6l-2.1 2.1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  } else {
    avatar.textContent = "AI";
  }
  const body = document.createElement("div");
  body.className = "message-body";
  const meta = messageMeta("模型助手", `${model} · 正在生成`);
  const content = document.createElement("div");
  content.className = "message-content typing-cursor";
  body.append(meta, content);
  article.append(avatar, body);
  container.append(article);
  scrollToBottom(container);
  return { article, content, meta };
}

function updateStreamingMessage(target, text) {
  target.content.textContent = text || "正在思考…";
  scrollToBottom(target.article.parentElement);
}

function finalizeStreamingMessage(target, text, model) {
  target.content.classList.remove("typing-cursor");
  renderRichTextSafely(target.content, text);
  target.meta.replaceChildren();
  const name = document.createElement("strong");
  name.textContent = "模型助手";
  const meta = document.createElement("span");
  meta.textContent = `${model} · ${formatTime()}`;
  target.meta.append(name, meta);
  scrollToBottom(target.article.parentElement);
}

function renderStreamError(target, error) {
  target.content.classList.remove("typing-cursor");
  target.content.classList.add("error-copy");
  target.content.textContent = error.message || "请求失败，请稍后重试";
  const meta = target.meta.querySelector("span");
  if (meta) meta.textContent = "请求失败";
}

function messageMeta(name, detail) {
  const meta = document.createElement("div");
  meta.className = "message-meta";
  const strong = document.createElement("strong");
  strong.textContent = name;
  const span = document.createElement("span");
  span.textContent = detail;
  meta.append(strong, span);
  return meta;
}

function makeRichContent(text) {
  const content = document.createElement("div");
  content.className = "message-content";
  renderRichTextSafely(content, String(text));
  return content;
}

function renderRichTextSafely(container, rawText) {
  const text = String(rawText || "").trim() || "模型返回了空内容，请重试。";
  try {
    renderRichText(container, text);
  } catch (error) {
    console.error("Unable to format model output", error);
    container.replaceChildren();
    const paragraph = document.createElement("p");
    paragraph.textContent = text;
    container.append(paragraph);
  }
}

function renderRichText(container, rawText) {
  container.replaceChildren();
  const text = String(rawText || "");
  const fencePattern = /```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g;
  let cursor = 0;
  let match;
  while ((match = fencePattern.exec(text))) {
    if (match.index > cursor) renderPlainMarkdown(container, text.slice(cursor, match.index));
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    if (match[1]) code.dataset.language = match[1];
    code.textContent = match[2].replace(/\n$/, "");
    pre.append(code);
    container.append(pre);
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) renderPlainMarkdown(container, text.slice(cursor));
}

function renderPlainMarkdown(container, rawText) {
  const lines = rawText.split(/\r?\n/);
  let list = null;
  let paragraph = null;

  const flushParagraph = () => {
    paragraph = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      list = null;
      continue;
    }
    if (/^#{1,3}\s+/.test(trimmed)) {
      flushParagraph();
      list = null;
      const heading = document.createElement("h3");
      appendInlineText(heading, trimmed.replace(/^#{1,3}\s+/, ""));
      container.append(heading);
      continue;
    }
    const bullet = trimmed.match(/^[-*•]\s+(.+)/);
    const ordered = trimmed.match(/^\d+[.)]\s+(.+)/);
    if (bullet || ordered) {
      flushParagraph();
      const type = ordered ? "ol" : "ul";
      if (!list || list.tagName.toLowerCase() !== type) {
        list = document.createElement(type);
        container.append(list);
      }
      const item = document.createElement("li");
      appendInlineText(item, (bullet || ordered)[1]);
      list.append(item);
      continue;
    }
    list = null;
    if (paragraph) {
      paragraph.append(document.createElement("br"));
      appendInlineText(paragraph, trimmed);
    } else {
      paragraph = document.createElement("p");
      appendInlineText(paragraph, trimmed);
      container.append(paragraph);
    }
  }
}

function appendInlineText(parent, text) {
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let cursor = 0;
  let match;
  while ((match = pattern.exec(text))) {
    if (match.index > cursor) parent.append(document.createTextNode(text.slice(cursor, match.index)));
    if (match[0].startsWith("**")) {
      const strong = document.createElement("strong");
      strong.textContent = match[0].slice(2, -2);
      parent.append(strong);
    } else {
      const code = document.createElement("code");
      code.textContent = match[0].slice(1, -1);
      parent.append(code);
    }
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parent.append(document.createTextNode(text.slice(cursor)));
}

function setBusy(kind, busy) {
  state.busy[kind] = busy;
  const buttonMap = {
    text: ["#sendTextButton", "发送中", "发送"],
    vision: ["#analyzeVisionButton", "分析中", "开始分析"],
    omni: ["#sendOmniButton", "发送中", "发送"],
  };
  const [selector, loadingText, normalText] = buttonMap[kind] || [];
  if (selector) setButtonLoading($(selector), busy, busy ? loadingText : normalText);
  if (kind === "omni") renderOmniAttachments();
}

function setButtonLoading(button, loading, text) {
  button.disabled = loading;
  button.classList.toggle("is-loading", loading);
  const span = $("span", button);
  if (span) span.textContent = text;
}

function autoGrowTextarea(event) {
  const textarea = event?.currentTarget || this;
  if (!(textarea instanceof HTMLTextAreaElement)) return;
  textarea.style.height = "auto";
  textarea.style.height = `${Math.min(170, textarea.scrollHeight)}px`;
}

function scrollToBottom(container) {
  queueMicrotask(() => {
    container.scrollTop = container.scrollHeight;
  });
}

async function uploadFile(file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/oss/upload");
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name || "upload.bin"));
    xhr.responseType = "json";
    xhr.upload.addEventListener("progress", (event) => {
      if (!event.lengthComputable) return;
      onProgress?.(Math.round((event.loaded / event.total) * 100));
    });
    xhr.addEventListener("load", () => {
      const response = xhr.response || {};
      if (xhr.status >= 200 && xhr.status < 300 && response.url) {
        onProgress?.(100);
        resolve(response);
      } else {
        reject(new Error(response.error?.message || `OSS 上传失败（HTTP ${xhr.status}）`));
      }
    });
    xhr.addEventListener("error", () => reject(new Error("OSS 上传网络异常")));
    xhr.addEventListener("timeout", () => reject(new Error("OSS 上传超时")));
    xhr.timeout = 120_000;
    xhr.send(file);
  });
}

async function parseApiResponse(response) {
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    try {
      return await response.json();
    } catch {
      return {};
    }
  }
  const text = await response.text();
  return { error: { message: text.slice(0, 300) } };
}

function maxUploadBytes() {
  return (state.config?.limits?.ossUploadMb || 50) * 1024 * 1024;
}

function maxUploadMegabytes() {
  return state.config?.limits?.ossUploadMb || 50;
}

function audioFormat(file) {
  const extension = file.name.split(".").pop()?.toLowerCase();
  if (["mp3", "wav", "m4a", "aac", "webm"].includes(extension)) return extension;
  const type = file.type.split("/").pop();
  return type === "mpeg" ? "mp3" : type || "wav";
}

function formatTime(date = new Date()) {
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return "尚未生成";
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

function toast(message, type = "success") {
  const region = $("#toastRegion");
  const element = document.createElement("div");
  element.className = `toast${type === "error" ? " is-error" : type === "warning" ? " is-warning" : ""}`;
  element.textContent = message;
  region.append(element);
  const remove = () => {
    element.classList.add("is-leaving");
    setTimeout(() => element.remove(), 170);
  };
  const timer = setTimeout(remove, type === "error" ? 5200 : 3400);
  element.addEventListener("click", () => {
    clearTimeout(timer);
    remove();
  });
}
