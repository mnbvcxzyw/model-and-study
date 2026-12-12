import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const separator = line.indexOf("=");
    if (separator < 1) continue;

    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (process.env[key] !== undefined) continue;

    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    process.env[key] = value.replace(/\\n/g, "\n");
  }
}

loadEnvFile(path.join(ROOT_DIR, ".env"));

function envString(name, fallback = "") {
  return String(process.env[name] || fallback).trim();
}

function envInteger(name, fallback) {
  const value = Number.parseInt(process.env[name] || "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function envList(name, fallback) {
  const raw = envString(name);
  if (!raw) return fallback;
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

const textModelIds = envList("DASHSCOPE_TEXT_MODELS", [
  "qwen-plus",
  "qwen3.7-plus",
  "qwen3.8-max",
  "qwen3.6-plus",
  "qwen-flash",
  "qwen-long",
]);

const visionModelIds = envList("DASHSCOPE_VISION_MODELS", [
  "qwen3-vl-plus",
  "qwen3.5-ocr",
  "qwen-vl-ocr",
]);

const omniModelIds = envList("DASHSCOPE_OMNI_MODELS", [
  "qwen3-omni-flash",
  "qwen3.8-omni-flash",
  "qwen3.5-omni-plus",
]);

const defaultTextModel = envString("DEFAULT_TEXT_MODEL", textModelIds[0] || "qwen-plus");
const orderedTextModelIds = [
  defaultTextModel,
  ...textModelIds.filter((id) => id !== defaultTextModel),
];

function toModelOptions(ids, defaultId = ids[0]) {
  return ids.map((id) => ({
    id,
    label: id,
    recommended: id === defaultId,
  }));
}

export const config = Object.freeze({
  rootDir: ROOT_DIR,
  publicDir: path.join(ROOT_DIR, "public"),
  port: envInteger("PORT", 3000),
  corsOrigins: Object.freeze(envList("CORS_ORIGINS", [])),
  dashscope: Object.freeze({
    apiKey: envString("DASHSCOPE_API_KEY"),
    baseUrl: envString(
      "DASHSCOPE_BASE_URL",
      "https://dashscope.aliyuncs.com/compatible-mode/v1",
    ).replace(/\/+$/, ""),
    models: Object.freeze({
      text: toModelOptions(orderedTextModelIds, defaultTextModel),
      vision: toModelOptions(visionModelIds),
      omni: toModelOptions(omniModelIds),
    }),
  }),
  xfyun: Object.freeze({
    appId: envString("IFLYTEK_APP_ID", envString("XFYUN_APP_ID")),
    apiKey: envString("IFLYTEK_API_KEY", envString("XFYUN_API_KEY")),
    apiSecret: envString("IFLYTEK_API_SECRET", envString("XFYUN_API_SECRET")),
    iatUrl: envString(
      "IFLYTEK_ASR_URL",
      envString("XFYUN_IAT_URL", "wss://iat-api.xfyun.cn/v2/iat"),
    ),
    ttsUrl: envString(
      "IFLYTEK_TTS_URL",
      envString("XFYUN_TTS_URL", "wss://tts-api.xfyun.cn/v2/tts"),
    ),
  }),
  oss: Object.freeze({
    accessKeyId: envString("OSS_ACCESS_KEY_ID"),
    accessKeySecret: envString("OSS_ACCESS_KEY_SECRET"),
    bucket: envString("OSS_BUCKET"),
    endpoint: envString("OSS_ENDPOINT", "oss-cn-beijing.aliyuncs.com"),
    publicBaseUrl: envString("OSS_PUBLIC_BASE_URL").replace(/\/+$/, ""),
    prefix: envString("OSS_PREFIX", "model-experience").replace(/^\/+|\/+$/g, ""),
    signedUrlTtl: envInteger(
      "OSS_SIGNED_URL_EXPIRES",
      envInteger("OSS_SIGNED_URL_TTL", 3600),
    ),
  }),
  limits: Object.freeze({
    ossUploadBytes:
      envInteger("MAX_OSS_UPLOAD_BYTES", 0) ||
      envInteger("MAX_UPLOAD_MB", 50) * 1024 * 1024,
    asrAudioBytes: envInteger("MAX_ASR_AUDIO_BYTES", 8 * 1024 * 1024),
  }),
});

export function providerStatus() {
  const dashscopeMissing = [];
  if (!config.dashscope.apiKey) dashscopeMissing.push("DASHSCOPE_API_KEY");
  if (!config.dashscope.baseUrl) dashscopeMissing.push("DASHSCOPE_BASE_URL");
  if (
    config.dashscope.models.text.length === 0 &&
    config.dashscope.models.vision.length === 0 &&
    config.dashscope.models.omni.length === 0
  ) {
    dashscopeMissing.push("DASHSCOPE_*_MODELS");
  }

  const xfyunMissing = [];
  if (!config.xfyun.appId) xfyunMissing.push("IFLYTEK_APP_ID");
  if (!config.xfyun.apiKey) xfyunMissing.push("IFLYTEK_API_KEY");
  if (!config.xfyun.apiSecret) xfyunMissing.push("IFLYTEK_API_SECRET");
  if (!config.xfyun.iatUrl) xfyunMissing.push("IFLYTEK_ASR_URL");
  if (!config.xfyun.ttsUrl) xfyunMissing.push("IFLYTEK_TTS_URL");

  const ossMissing = [];
  if (!config.oss.accessKeyId) ossMissing.push("OSS_ACCESS_KEY_ID");
  if (!config.oss.accessKeySecret) ossMissing.push("OSS_ACCESS_KEY_SECRET");
  if (!config.oss.bucket) ossMissing.push("OSS_BUCKET");
  if (!config.oss.endpoint) ossMissing.push("OSS_ENDPOINT");

  return {
    dashscope: {
      configured: dashscopeMissing.length === 0,
      label: "百炼模型",
      missing: dashscopeMissing,
    },
    xfyun: {
      configured: xfyunMissing.length === 0,
      label: "讯飞语音",
      missing: xfyunMissing,
    },
    oss: {
      configured: ossMissing.length === 0,
      label: "阿里云 OSS",
      missing: ossMissing,
    },
  };
}

export function publicConfig(voices) {
  return {
    providers: providerStatus(),
    models: config.dashscope.models,
    voices,
    limits: {
      ossUploadMb: Math.floor(config.limits.ossUploadBytes / 1024 / 1024),
      asrSeconds: 60,
    },
  };
}
