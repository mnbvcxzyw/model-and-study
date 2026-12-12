import { Readable } from "node:stream";

export class HttpError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function sendJson(response, status, payload, headers = {}) {
  if (response.headersSent) return;
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(body);
}

export async function readJson(request, limit = 1024 * 1024) {
  const chunks = [];
  let total = 0;

  for await (const chunk of request) {
    total += chunk.length;
    if (total > limit) {
      throw new HttpError(413, "BODY_TOO_LARGE", "请求内容过大");
    }
    chunks.push(chunk);
  }

  if (chunks.length === 0) return {};

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "INVALID_JSON", "请求体不是有效的 JSON");
  }
}

export async function readRaw(request, limit) {
  const chunks = [];
  let total = 0;

  for await (const chunk of request) {
    total += chunk.length;
    if (total > limit) {
      throw new HttpError(413, "BODY_TOO_LARGE", "上传内容超过大小限制");
    }
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

export function isAbortError(error) {
  return error?.name === "AbortError" || error?.code === "ABORT_ERR";
}

export function pipeWebStream(webStream, response) {
  return new Promise((resolve, reject) => {
    const source = Readable.fromWeb(webStream);
    source.on("error", reject);
    response.on("error", reject);
    response.on("finish", resolve);
    response.on("close", resolve);
    source.pipe(response);
  });
}
