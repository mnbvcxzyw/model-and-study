function extractText(value) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((item) => {
      if (typeof item === "string") return item;
      return item?.text || item?.content || "";
    })
    .join("");
}

export function findEventBoundary(buffer) {
  const match = /\r?\n\r?\n/.exec(buffer);
  return match
    ? { index: match.index, length: match[0].length }
    : { index: -1, length: 0 };
}

export function parseSseFrame(frame) {
  const trimmedFrame = String(frame || "").trim();
  if (!trimmedFrame) return {};

  const data = trimmedFrame
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n")
    .trim();

  // Compatible gateways do not always honor stream=true. Accept a regular
  // JSON response as a final chunk instead of silently dropping it.
  const rawData =
    data ||
    (trimmedFrame.startsWith("{") || trimmedFrame.startsWith("[")
      ? trimmedFrame
      : "");
  if (!rawData) return {};
  if (rawData === "[DONE]") return { done: true };

  try {
    const payload = JSON.parse(rawData);
    if (payload?.error) {
      return {
        error: payload.error.message || payload.error.code || "模型流式响应异常",
      };
    }

    const choice = payload?.choices?.[0];
    const delta = choice?.delta || {};
    const content =
      extractText(delta.content) ||
      extractText(choice?.message?.content) ||
      extractText(delta.text);
    const reasoningContent =
      extractText(delta.reasoning_content) ||
      extractText(choice?.message?.reasoning_content) ||
      extractText(delta.reasoning);

    return {
      content,
      reasoningContent,
      usage: payload?.usage || null,
      finishReason: choice?.finish_reason || null,
      done: payload?.done === true,
    };
  } catch {
    return {};
  }
}
