import crypto from "node:crypto";
import { Readable } from "node:stream";
import { config } from "./config.js";
import { HttpError } from "./http.js";

function hmacSha1(value, secret) {
  return crypto.createHmac("sha1", secret).update(value, "utf8").digest("base64");
}

function normalizeEndpoint(endpoint) {
  return endpoint
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
}

function bucketOrigin() {
  const endpoint = normalizeEndpoint(config.oss.endpoint);
  return `https://${config.oss.bucket}.${endpoint}`;
}

function encodeObjectPath(objectKey) {
  return objectKey
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

function safeExtension(fileName, contentType) {
  const match = String(fileName || "").match(/\.([a-zA-Z0-9]{1,8})$/);
  if (match) return `.${match[1].toLowerCase()}`;

  const byMime = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "audio/mpeg": ".mp3",
    "audio/wav": ".wav",
    "audio/webm": ".webm",
    "audio/ogg": ".ogg",
    "audio/mp4": ".m4a",
    "video/mp4": ".mp4",
    "video/webm": ".webm",
    "video/quicktime": ".mov",
  };
  return byMime[contentType] || ".bin";
}

export function createObjectKey(fileName, contentType, date = new Date()) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const extension = safeExtension(fileName, contentType);
  return `${config.oss.prefix}/${year}/${month}/${day}/${crypto.randomUUID()}${extension}`;
}

export function createSignedDownloadUrl(objectKey, ttl = config.oss.signedUrlTtl) {
  const expires = Math.floor(Date.now() / 1000) + Math.max(60, Number(ttl) || 3600);
  const resource = `/${config.oss.bucket}/${objectKey}`;
  const signature = hmacSha1(`GET\n\n\n${expires}\n${resource}`, config.oss.accessKeySecret);
  const base = config.oss.publicBaseUrl || bucketOrigin();
  const url = new URL(`${base}/${encodeObjectPath(objectKey)}`);
  url.searchParams.set("OSSAccessKeyId", config.oss.accessKeyId);
  url.searchParams.set("Expires", String(expires));
  url.searchParams.set("Signature", signature);
  return { url: url.toString(), expiresAt: new Date(expires * 1000).toISOString() };
}

function createAuthorization(method, contentType, objectKey) {
  const date = new Date().toUTCString();
  const resource = `/${config.oss.bucket}/${objectKey}`;
  const stringToSign = `${method}\n\n${contentType}\n${date}\n${resource}`;
  const signature = hmacSha1(stringToSign, config.oss.accessKeySecret);
  return {
    date,
    authorization: `OSS ${config.oss.accessKeyId}:${signature}`,
  };
}

export async function uploadObjectStream({
  stream,
  contentLength,
  contentType = "application/octet-stream",
  fileName,
}) {
  if (!contentLength || contentLength <= 0) {
    throw new HttpError(400, "EMPTY_UPLOAD", "上传文件为空");
  }
  if (contentLength > config.limits.ossUploadBytes) {
    throw new HttpError(
      413,
      "UPLOAD_TOO_LARGE",
      `文件不能超过 ${Math.floor(config.limits.ossUploadBytes / 1024 / 1024)} MB`,
    );
  }

  const objectKey = createObjectKey(fileName, contentType);
  const { date, authorization } = createAuthorization("PUT", contentType, objectKey);
  const target = `${bucketOrigin()}/${encodeObjectPath(objectKey)}`;

  const uploadResponse = await fetch(target, {
    method: "PUT",
    headers: {
      Authorization: authorization,
      Date: date,
      "Content-Type": contentType,
      "Content-Length": String(contentLength),
    },
    body: Readable.toWeb(stream),
    duplex: "half",
    signal: AbortSignal.timeout(120_000),
  });

  if (!uploadResponse.ok) {
    const detail = await uploadResponse.text().catch(() => "");
    throw new HttpError(
      502,
      "OSS_UPLOAD_FAILED",
      "OSS 上传失败，请检查 Bucket、地域和访问密钥权限",
      detail.slice(0, 500),
    );
  }

  const signed = createSignedDownloadUrl(objectKey);
  return {
    objectKey,
    fileName: fileName || objectKey.split("/").at(-1),
    contentType,
    size: contentLength,
    ...signed,
  };
}

export async function deleteObject(objectKey) {
  const resource = `/${config.oss.bucket}/${objectKey}`;
  const date = new Date().toUTCString();
  const stringToSign = `DELETE\n\n\n${date}\n${resource}`;
  const signature = hmacSha1(stringToSign, config.oss.accessKeySecret);
  const response = await fetch(`${bucketOrigin()}/${encodeObjectPath(objectKey)}`, {
    method: "DELETE",
    headers: {
      Authorization: `OSS ${config.oss.accessKeyId}:${signature}`,
      Date: date,
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok && response.status !== 404) {
    throw new HttpError(
      502,
      "OSS_DELETE_FAILED",
      "OSS 测试对象清理失败",
      (await response.text().catch(() => "")).slice(0, 300),
    );
  }
}
