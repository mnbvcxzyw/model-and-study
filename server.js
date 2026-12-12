import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { config, providerStatus, publicConfig } from "./lib/config.js";
import { HttpError, isAbortError, readJson, readRaw, sendJson } from "./lib/http.js";
import { uploadObjectStream } from "./lib/oss.js";
import { builtInVoices } from "./lib/voices.js";
import { synthesizeSpeech, transcribePcm } from "./lib/xfyun.js";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=(self)",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
    "media-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; " +
    "base-uri 'self'; frame-ancestors 'none'",
};

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function serveStatic(request, response, pathname) {
  const relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const target = path.resolve(config.publicDir, relativePath);
  const publicRoot = `${path.resolve(config.publicDir)}${path.sep}`;

  if (target !== path.resolve(config.publicDir, "index.html") && !target.startsWith(publicRoot)) {
    throw new HttpError(404, "NOT_FOUND", "页面不存在");
  }

  let filePath = target;
  try {
    const stat = await fs.promises.stat(filePath);
    if (stat.isDirectory()) filePath = path.join(filePath, "index.html");
    await fs.promises.access(filePath, fs.constants.R_OK);
  } catch {
    throw new HttpError(404, "NOT_FOUND", "页面不存在");
  }

  const extension = path.extname(filePath).toLowerCase();
  const headers = {
    ...SECURITY_HEADERS,
    "Content-Type": MIME_TYPES[extension] || "application/octet-stream",
    "Cache-Control":
      extension === ".html" || extension === ".js" || extension === ".css"
        ? "no-cache, no-store, must-revalidate"
        : "public, max-age=3600, must-revalidate",
  };
  response.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(response);
}

function validateChatPayload(payload) {
  if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
    throw new HttpError(400, "INVALID_MESSAGES", "至少需要一条消息");
  }
  if (payload.messages.length > 80) {
    throw new HttpError(413, "TOO_MANY_MESSAGES", "当前会话消息过多，请清空上下文");
  }
  if (!payload.model || typeof payload.model !== "string") {
    throw new HttpError(400, "MODEL_REQUIRED", "请选择模型");
  }

  const allowedModels = new Set(
    Object.values(config.dashscope.models)
      .flat()
      .map((model) => model.id),
  );
  if (!allowedModels.has(payload.model)) {
    throw new HttpError(400, "MODEL_NOT_ALLOWED", "该模型未在服务端模型清单中启用");
  }
}

function applyCorsHeaders(request, response) {
  const origin = request.headers.origin;
  if (!origin || !config.corsOrigins.includes(origin)) return false;
  response.setHeader("Access-Control-Allow-Origin", origin);
  response.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type,X-File-Name");
  response.setHeader("Access-Control-Max-Age", "600");
  response.setHeader("Vary", "Origin");
  return true;
}

function normalizeGenerationBody(payload) {
  const messages = [];
  if (payload.systemPrompt?.trim()) {
    messages.push({ role: "system", content: payload.systemPrompt.trim() });
  }
  messages.push(...payload.messages);

  const body = {
    model: payload.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    enable_thinking: payload.parameters?.enableThinking === true,
  };

  const temperature = Number(payload.parameters?.temperature);
  const topP = Number(payload.parameters?.topP);
  const maxTokens = Number.parseInt(payload.parameters?.maxTokens, 10);

  if (Number.isFinite(temperature)) {
    body.temperature = Math.min(2, Math.max(0, temperature));
  }
  if (Number.isFinite(topP)) {
    body.top_p = Math.min(1, Math.max(0, topP));
  }
  if (Number.isFinite(maxTokens)) {
    body.max_tokens = Math.min(8192, Math.max(1, maxTokens));
  }
  return body;
}

function sseChunk(content, extra = {}) {
  return `data: ${JSON.stringify({
    choices: [{ delta: { content } }],
    ...extra,
  })}\n\n`;
}

async function sendDemoStream(response, payload) {
  response.writeHead(200, {
    ...SECURITY_HEADERS,
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Demo-Mode": "true",
  });

  const purpose = payload.purpose || "text";
  const latest = [...payload.messages].reverse().find((message) => message.role === "user");
  const textContent = Array.isArray(latest?.content)
    ? latest.content.find((item) => item.type === "text")?.text || ""
    : latest?.content || "";
  const demos = {
    text:
      `当前处于演示模式，尚未配置 DASHSCOPE_API_KEY。\n\n` +
      `我已收到你的问题：“${String(textContent).slice(0, 120)}”。` +
      "配置百炼密钥后，这里会以流式方式返回所选模型的真实结果，" +
      "并应用左侧的系统提示词、Temperature、Top P 等调试参数。",
    vision:
      "当前处于演示模式，尚未配置百炼视觉模型和 OSS。真实模式下，图片会先上传到私有 OSS，" +
      "服务端生成短期签名 URL，再交给 Qwen-VL 分析画面、文字、布局和细节。",
    omni:
      "当前处于演示模式，尚未配置全模态模型。接入后可同时理解提示词、图片、音频和视频，" +
      "并通过讯飞 TTS 将回复朗读出来。文件不会直接塞进浏览器请求，而是经 OSS 临时签名访问。",
  };
  const demoText = demos[purpose] || demos.text;
  const pieces = demoText.match(/.{1,12}/g) || [demoText];

  for (const piece of pieces) {
    if (response.destroyed) return;
    response.write(sseChunk(piece));
    await wait(40);
  }
  response.write("data: [DONE]\n\n");
  response.end();
}

async function proxyChat(request, response) {
  const payload = await readJson(request, 2 * 1024 * 1024);
  validateChatPayload(payload);

  if (!config.dashscope.apiKey) {
    await sendDemoStream(response, payload);
    return;
  }

  const body = normalizeGenerationBody(payload);
  const startedAt = Date.now();
  const controller = new AbortController();
  const abort = () => controller.abort();
  request.on("aborted", abort);
  response.on("close", abort);

  let upstream;
  try {
    const timeoutSignal = AbortSignal.timeout(180_000);
    upstream = await fetch(`${config.dashscope.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.dashscope.apiKey}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.any([controller.signal, timeoutSignal]),
    });
  } catch (error) {
    if (controller.signal.aborted) return;
    if (isAbortError(error)) {
      throw new HttpError(504, "DASHSCOPE_TIMEOUT", "百炼模型响应超时，请稍后重试");
    }
    throw new HttpError(502, "DASHSCOPE_UNREACHABLE", "无法连接百炼模型服务");
  }

  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => "");
    throw new HttpError(
      upstream.status === 401 ? 401 : 502,
      "DASHSCOPE_REQUEST_FAILED",
      upstream.status === 401
        ? "百炼 API Key 无效或已过期"
        : `百炼模型调用失败（HTTP ${upstream.status}）`,
      detail.slice(0, 1000),
    );
  }

  response.writeHead(200, {
    ...SECURITY_HEADERS,
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  response.flushHeaders();

  let bytesSent = 0;
  const reader = upstream.body.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytesSent += value.byteLength;
      if (!response.write(Buffer.from(value))) {
        await new Promise((resolve, reject) => {
          response.once("drain", resolve);
          response.once("error", reject);
        });
      }
    }
    response.end();
    console.log(
      `[chat] ${payload.model} ${response.statusCode} ${bytesSent} bytes ${Date.now() - startedAt}ms`,
    );
  } catch (error) {
    if (!isAbortError(error) && !response.destroyed) {
      console.warn("[chat] upstream stream interrupted:", error.message);
    }
    if (!response.destroyed) response.end();
  } finally {
    request.off("aborted", abort);
    response.off("close", abort);
  }
}

async function handleApi(request, response, pathname) {
  if (request.method === "GET" && pathname === "/api/config") {
    sendJson(response, 200, publicConfig(builtInVoices), SECURITY_HEADERS);
    return;
  }

  if (request.method === "GET" && pathname === "/api/health") {
    sendJson(
      response,
      200,
      { ok: true, time: new Date().toISOString(), providers: providerStatus() },
      SECURITY_HEADERS,
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/chat") {
    await proxyChat(request, response);
    return;
  }

  if (request.method === "POST" && pathname === "/api/tts") {
    if (!providerStatus().xfyun.configured) {
      throw new HttpError(
        503,
        "XFYUN_NOT_CONFIGURED",
        "请先在 .env 中配置讯飞 IFLYTEK_APP_ID、IFLYTEK_API_KEY 和 IFLYTEK_API_SECRET",
      );
    }
    const payload = await readJson(request, 64 * 1024);
    const audio = await synthesizeSpeech(payload);
    response.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": "audio/mpeg",
      "Content-Length": audio.length,
      "Cache-Control": "no-store",
    });
    response.end(audio);
    return;
  }

  if (request.method === "POST" && pathname === "/api/asr") {
    if (!providerStatus().xfyun.configured) {
      throw new HttpError(
        503,
        "XFYUN_NOT_CONFIGURED",
        "请先在 .env 中配置讯飞 IFLYTEK_APP_ID、IFLYTEK_API_KEY 和 IFLYTEK_API_SECRET",
      );
    }
    const pcm = await readRaw(request, config.limits.asrAudioBytes);
    const text = await transcribePcm(pcm);
    sendJson(response, 200, { text }, SECURITY_HEADERS);
    return;
  }

  if (request.method === "POST" && pathname === "/api/oss/upload") {
    if (!providerStatus().oss.configured) {
      throw new HttpError(
        503,
        "OSS_NOT_CONFIGURED",
        "请先在 .env 中配置 OSS 访问密钥、Bucket 和 Endpoint",
      );
    }
    const contentLength = Number.parseInt(request.headers["content-length"], 10);
    if (!Number.isFinite(contentLength) || contentLength <= 0) {
      throw new HttpError(411, "CONTENT_LENGTH_REQUIRED", "上传请求缺少 Content-Length");
    }
    const contentType = String(
      request.headers["content-type"] || "application/octet-stream",
    ).split(";")[0];
    let fileName = "upload";
    try {
      fileName = decodeURIComponent(String(request.headers["x-file-name"] || "upload"));
    } catch {
      fileName = "upload";
    }

    const uploaded = await uploadObjectStream({
      stream: request,
      contentLength,
      contentType,
      fileName,
    });
    sendJson(response, 200, uploaded, SECURITY_HEADERS);
    return;
  }

  throw new HttpError(404, "API_NOT_FOUND", "接口不存在");
}

export function createServer() {
  return http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
      if (url.pathname.startsWith("/api/")) {
        const corsAllowed = applyCorsHeaders(request, response);
        if (request.method === "OPTIONS") {
          if (!corsAllowed) {
            throw new HttpError(403, "ORIGIN_NOT_ALLOWED", "该跨域来源未在 CORS_ORIGINS 中启用");
          }
          response.writeHead(204, SECURITY_HEADERS);
          response.end();
          return;
        }
        await handleApi(request, response, url.pathname);
      } else if (request.method === "GET" || request.method === "HEAD") {
        await serveStatic(request, response, decodeURIComponent(url.pathname));
      } else {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "请求方法不支持");
      }
    } catch (error) {
      if (response.writableEnded || response.destroyed) return;
      if (error instanceof HttpError) {
        sendJson(
          response,
          error.status,
          {
            error: {
              code: error.code,
              message: error.message,
              details: error.details,
            },
          },
          SECURITY_HEADERS,
        );
        return;
      }
      console.error("[server]", error);
      sendJson(
        response,
        500,
        { error: { code: "INTERNAL_ERROR", message: "服务端发生异常，请查看终端日志" } },
        SECURITY_HEADERS,
      );
    }
  });
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const server = createServer();
  server.listen(config.port, "0.0.0.0", () => {
    console.log(`Model Experience Studio: http://localhost:${config.port}`);
    const providers = providerStatus();
    console.log(
      `Providers: DashScope=${providers.dashscope.configured ? "ready" : "demo"}, ` +
        `iFlytek=${providers.xfyun.configured ? "ready" : "off"}, ` +
        `OSS=${providers.oss.configured ? "ready" : "off"}`,
    );
  });
}
