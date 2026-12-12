import crypto from "node:crypto";
import { config } from "./config.js";
import { HttpError } from "./http.js";

function buildAuthUrl(apiUrl) {
  const url = new URL(apiUrl);
  const date = new Date().toUTCString();
  const signatureOrigin = [
    `host: ${url.host}`,
    `date: ${date}`,
    `GET ${url.pathname} HTTP/1.1`,
  ].join("\n");
  const signature = crypto
    .createHmac("sha256", config.xfyun.apiSecret)
    .update(signatureOrigin)
    .digest("base64");
  const authorizationOrigin =
    `api_key="${config.xfyun.apiKey}", algorithm="hmac-sha256", ` +
    `headers="host date request-line", signature="${signature}"`;
  const authorization = Buffer.from(authorizationOrigin, "utf8").toString("base64");

  url.searchParams.set("authorization", authorization);
  url.searchParams.set("date", date);
  url.searchParams.set("host", url.host);
  return url.toString();
}

function openSocket(apiUrl, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(buildAuthUrl(apiUrl));
    const timer = setTimeout(() => {
      socket.close();
      reject(new HttpError(504, "XFYUN_TIMEOUT", "讯飞服务连接超时"));
    }, timeoutMs);
    const cleanup = () => clearTimeout(timer);

    socket.addEventListener(
      "open",
      () => {
        cleanup();
        resolve(socket);
      },
      { once: true },
    );
    socket.addEventListener(
      "error",
      () => {
        cleanup();
        reject(new HttpError(502, "XFYUN_CONNECT_FAILED", "无法连接讯飞服务"));
      },
      { once: true },
    );
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseSocketMessage(event) {
  if (typeof event.data === "string") return JSON.parse(event.data);
  return JSON.parse(Buffer.from(event.data).toString("utf8"));
}

function applyIatResult(segments, result) {
  const text = (result.ws || [])
    .map((word) => word.cw?.[0]?.w || "")
    .join("");

  if (!text) return;
  if (result.pgs === "rpl" && Array.isArray(result.rg)) {
    const [start, end] = result.rg;
    segments.splice(start, Math.max(0, end - start), text);
    return;
  }
  if (result.pgs === "apd" || segments.length === 0) {
    segments.push(text);
    return;
  }
  segments.push(text);
}

export async function transcribePcm(pcmBuffer) {
  if (pcmBuffer.length === 0) {
    throw new HttpError(400, "EMPTY_AUDIO", "没有可识别的音频");
  }

  const socket = await openSocket(config.xfyun.iatUrl);
  const segments = [];

  return new Promise((resolve, reject) => {
    let settled = false;
    let firstFrame = true;
    const completion = new Promise((resolveComplete, rejectComplete) => {
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (error) rejectComplete(error);
        else resolveComplete(value);
      };
      const timeout = setTimeout(
        () => finish(new HttpError(504, "XFYUN_ASR_TIMEOUT", "语音识别超时")),
        75_000,
      );

      socket.addEventListener("message", (event) => {
        try {
          const data = parseSocketMessage(event);
          if (data.code !== 0) {
            finish(
              new HttpError(
                502,
                `XFYUN_ASR_${data.code || "ERROR"}`,
                data.message || "讯飞语音识别失败",
              ),
            );
            return;
          }

          const result = data.data?.result;
          if (result) applyIatResult(segments, result);

          if (data.data?.status === 2) {
            finish(null, segments.join("").trim());
          }
        } catch {
          finish(new HttpError(502, "XFYUN_BAD_RESPONSE", "讯飞语音返回格式异常"));
        }
      });

      socket.addEventListener("error", () => {
        finish(new HttpError(502, "XFYUN_ASR_ERROR", "讯飞语音识别连接中断"));
      });
      socket.addEventListener("close", () => {
        if (!settled) {
          finish(
            segments.length
              ? null
              : new HttpError(502, "XFYUN_ASR_CLOSED", "讯飞语音识别连接已关闭"),
            segments.join("").trim(),
          );
        }
      });
    });

    (async () => {
      const chunkSize = 12_800;
      for (let offset = 0; offset < pcmBuffer.length; offset += chunkSize) {
        if (settled) return;
        const chunk = pcmBuffer.subarray(offset, offset + chunkSize);
        socket.send(
          JSON.stringify({
            common: { app_id: config.xfyun.appId },
            business: {
              language: "zh_cn",
              domain: "iat",
              accent: "mandarin",
              vad_eos: 3000,
              dwa: "wpgs",
            },
            data: {
              status: firstFrame ? 0 : 1,
              format: "audio/L16;rate=16000",
              encoding: "raw",
              audio: chunk.toString("base64"),
            },
          }),
        );
        firstFrame = false;
        await wait(35);
      }

      if (!settled) {
        socket.send(
          JSON.stringify({
            common: { app_id: config.xfyun.appId },
            business: {
              language: "zh_cn",
              domain: "iat",
              accent: "mandarin",
              vad_eos: 3000,
              dwa: "wpgs",
            },
            data: {
              status: 2,
              format: "audio/L16;rate=16000",
              encoding: "raw",
              audio: "",
            },
          }),
        );
      }
    })().catch((error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
      socket.close();
    });

    completion.then(resolve, reject).finally(() => {
      if (socket.readyState === WebSocket.OPEN) socket.close();
    });
  });
}

export async function synthesizeSpeech({
  text,
  voice = "xiaoyan",
  speed = 50,
  pitch = 50,
  volume = 50,
  format = "mp3",
}) {
  const cleanText = String(text || "").trim();
  if (!cleanText) throw new HttpError(400, "EMPTY_TEXT", "请输入要合成的文本");
  if (cleanText.length > 4000) {
    throw new HttpError(413, "TEXT_TOO_LONG", "单次合成的文本不能超过 4000 字");
  }

  const socket = await openSocket(config.xfyun.ttsUrl);
  const audioChunks = [];

  return new Promise((resolve, reject) => {
    let settled = false;
    let timeout;

    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (socket.readyState === WebSocket.OPEN) socket.close();
      if (error) reject(error);
      else resolve(Buffer.concat(audioChunks));
    };

    timeout = setTimeout(
      () => finish(new HttpError(504, "XFYUN_TTS_TIMEOUT", "语音合成超时")),
      60_000,
    );

    socket.addEventListener("message", (event) => {
      try {
        const data = parseSocketMessage(event);
        if (data.code !== 0) {
          finish(
            new HttpError(
              502,
              `XFYUN_TTS_${data.code || "ERROR"}`,
              data.message || "讯飞语音合成失败",
            ),
          );
          return;
        }
        if (data.data?.audio) {
          audioChunks.push(Buffer.from(data.data.audio, "base64"));
        }
        if (data.data?.status === 2) finish();
      } catch {
        finish(new HttpError(502, "XFYUN_BAD_RESPONSE", "讯飞语音返回格式异常"));
      }
    });

    socket.addEventListener("error", () => {
      finish(new HttpError(502, "XFYUN_TTS_ERROR", "讯飞语音合成连接中断"));
    });
    socket.addEventListener("close", () => {
      if (!settled) {
        if (audioChunks.length) finish();
        else finish(new HttpError(502, "XFYUN_TTS_CLOSED", "讯飞语音合成连接已关闭"));
      }
    });

    socket.send(
      JSON.stringify({
        common: { app_id: config.xfyun.appId },
        business: {
          aue: format === "raw" ? "raw" : "lame",
          auf: "audio/L16;rate=16000",
          vcn: voice || "xiaoyan",
          speed: clampInteger(speed, 0, 100, 50),
          pitch: clampInteger(pitch, 0, 100, 50),
          volume: clampInteger(volume, 0, 100, 50),
          tte: "UTF8",
        },
        data: {
          status: 2,
          text: Buffer.from(cleanText, "utf8").toString("base64"),
        },
      }),
    );
  });
}

function clampInteger(value, min, max, fallback) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export const __testing = {
  buildAuthUrl,
  applyIatResult,
};
