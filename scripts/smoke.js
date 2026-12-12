import zlib from "node:zlib";
import { Readable } from "node:stream";
import { config, providerStatus } from "../lib/config.js";
import { deleteObject, uploadObjectStream } from "../lib/oss.js";
import { synthesizeSpeech } from "../lib/xfyun.js";

const baseUrl = process.env.SMOKE_BASE_URL || `http://localhost:${config.port}`;
const providers = providerStatus();

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, "ascii");
  const body = Buffer.concat([typeBuffer, data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

function createTestPng(width = 320, height = 160) {
  const signature = Buffer.from("89504e470d0a1a0a", "hex");
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * (width * 3 + 1);
    rows[rowOffset] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = rowOffset + 1 + x * 3;
      const stripe = Math.floor(x / 40) % 2 === 0;
      rows[offset] = stripe ? 28 : 222;
      rows[offset + 1] = stripe ? 94 : 231;
      rows[offset + 2] = stripe ? 78 : 207;
    }
  }
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function requestJson(path, payload) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`${path} HTTP ${response.status}: ${text.slice(0, 500)}`);
  }
  return response;
}

async function collectChat(payload) {
  const response = await requestJson("/api/chat", payload);
  const stream = await response.text();
  let answer = "";
  for (const line of stream.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    const chunk = JSON.parse(data);
    const delta = chunk.choices?.[0]?.delta?.content;
    if (typeof delta === "string") answer += delta;
  }
  assert(answer.trim(), "模型没有返回文本内容");
  return answer.trim();
}

async function run() {
  assert(providers.dashscope.configured, "DASHSCOPE_API_KEY 未配置");
  assert(providers.xfyun.configured, "讯飞语音凭证未配置");
  assert(providers.oss.configured, "OSS 凭证未配置");

  const text = await collectChat({
    model: config.dashscope.models.text[0].id,
    purpose: "text",
    systemPrompt: "这是连通性测试，请只回答一句话。",
    messages: [{ role: "user", content: "请回复：文本模型连接成功。" }],
    parameters: { temperature: 0.1, maxTokens: 64 },
  });
  console.log(`[PASS] 百炼文本：${text.slice(0, 80)}`);

  const ttsResponse = await requestJson("/api/tts", {
    text: "语音合成连接测试。",
    voice: "xiaoyan",
    speed: 50,
    pitch: 50,
    volume: 50,
  });
  const audio = await ttsResponse.arrayBuffer();
  assert(audio.byteLength > 100, "TTS 返回音频为空");
  console.log(`[PASS] 讯飞 TTS：${audio.byteLength} bytes`);

  const asrPcm = await synthesizeSpeech({
    text: "语音识别连接测试。",
    voice: "xiaoyan",
    format: "raw",
  });
  const asrResponse = await fetch(`${baseUrl}/api/asr`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: asrPcm,
    signal: AbortSignal.timeout(90_000),
  });
  const asrPayload = await asrResponse.json();
  assert(asrResponse.ok, `ASR HTTP ${asrResponse.status}: ${JSON.stringify(asrPayload)}`);
  assert(asrPayload.text, "ASR 没有返回识别文本");
  console.log(`[PASS] 讯飞 ASR：${asrPayload.text}`);

  const png = createTestPng();
  const uploaded = await uploadObjectStream({
    stream: Readable.from(png),
    contentLength: png.length,
    contentType: "image/png",
    fileName: "smoke-test.png",
  });
  try {
    const objectResponse = await fetch(uploaded.url, {
      signal: AbortSignal.timeout(30_000),
    });
    assert(objectResponse.ok, `OSS 签名读取失败 HTTP ${objectResponse.status}`);
    const downloaded = Buffer.from(await objectResponse.arrayBuffer());
    assert(downloaded.equals(png), "OSS 读取内容与上传内容不一致");
    console.log(`[PASS] OSS：上传、私有签名读取 ${png.length} bytes`);

    const vision = await collectChat({
      model: config.dashscope.models.vision[0].id,
      purpose: "vision",
      systemPrompt: "这是视觉模型连通性测试，请只回答一句中文。",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "请用一句中文描述这张图的主要颜色和图案。" },
            { type: "image_url", image_url: { url: uploaded.url } },
          ],
        },
      ],
      parameters: { temperature: 0.1, maxTokens: 80 },
    });
    console.log(`[PASS] 百炼视觉：${vision.slice(0, 100)}`);

    const omni = await collectChat({
      model: config.dashscope.models.omni[0].id,
      purpose: "omni",
      systemPrompt: "这是全模态模型连通性测试，请只回答一句中文。",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "结合图片，用一句中文说明图中的主要图案。" },
            { type: "image_url", image_url: { url: uploaded.url } },
          ],
        },
      ],
      parameters: { temperature: 0.1, maxTokens: 80 },
    });
    console.log(`[PASS] 百炼全模态：${omni.slice(0, 100)}`);
  } finally {
    await deleteObject(uploaded.objectKey);
    console.log("[PASS] OSS 测试对象已清理");
  }
}

run().catch((error) => {
  console.error(`[FAIL] ${error.message}`);
  process.exitCode = 1;
});
