# 模型体验中心

完整的必需变量、可选变量、最小配置和权限要求见 [ENVIRONMENT.md](ENVIRONMENT.md)。

一个零依赖的 Node.js 模型体验工作台，统一接入文本、语音、视觉和全模态模型。

## 已接入能力

- 百炼 OpenAI-compatible 接口：流式文本对话、系统提示词、Temperature、Top P、最大输出长度。
- 百炼视觉与全模态模型：通过 OSS 短期签名 URL 读取本地图片。
- 讯飞 IAT：浏览器录音或本地音频转换为 16 kHz PCM 后识别。
- 讯飞 TTS：多音色合成、试听和 MP3 下载。
- 阿里云 OSS：服务端私有对象上传、短时签名读取，凭证不暴露给浏览器。

## 启动

```powershell
Copy-Item .env.example .env
node server.js
```

打开 <http://localhost:3000>。

主要环境变量：

```text
DASHSCOPE_API_KEY
DASHSCOPE_BASE_URL
DEFAULT_TEXT_MODEL
IFLYTEK_APP_ID
IFLYTEK_API_KEY
IFLYTEK_API_SECRET
IFLYTEK_ASR_URL
IFLYTEK_TTS_URL
OSS_ACCESS_KEY_ID
OSS_ACCESS_KEY_SECRET
OSS_BUCKET
OSS_ENDPOINT
OSS_SIGNED_URL_EXPIRES
MAX_UPLOAD_MB
```

`.env` 已被 `.gitignore` 排除。不要将真实凭据写入前端代码或提交到版本库。

## 讯飞 ASR 地址

默认使用讯飞标准流式听写地址：

```text
wss://iat-api.xfyun.cn/v2/iat
```

区域 MaaS 地址不一定兼容听写协议。如果握手成功但返回 `10404 no category route found`，应改用控制台中“语音听写（流式版）”对应的标准 WebSocket 地址。

## 检查

```powershell
npm run check
npm run smoke
```

`smoke` 需要本地服务已启动，会依次验证百炼文本、讯飞 TTS、讯飞 ASR、OSS 上传与签名读取、视觉模型和全模态模型。测试生成的 OSS 小图会在验证后自动删除。

## 接口

- `GET /api/config`：前端可见的模型、音色和服务状态。
- `GET /api/health`：服务健康状态。
- `POST /api/chat`：流式模型请求。
- `POST /api/asr`：原始 16 kHz PCM 语音识别。
- `POST /api/tts`：返回 MP3。
- `POST /api/oss/upload`：原始文件上传，返回短期签名 URL。
