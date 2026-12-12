# 环境变量配置说明

网站从项目根目录的 `.env` 读取配置。修改 `.env` 后必须重启 `node server.js`，浏览器刷新后才会显示新的连接状态。

## 1. 创建配置文件

```powershell
Copy-Item .env.example .env
notepad .env
```

每行使用 `变量名=值` 的格式，不要添加空格、引号或 `export`。例如：

```dotenv
DASHSCOPE_API_KEY=sk-xxxx
IFLYTEK_APP_ID=xxxxxxxx
OSS_BUCKET=model-experience-files
```

## 2. 百炼文本、视觉与全模态

| 变量 | 必需 | 说明 |
| --- | --- | --- |
| `DASHSCOPE_API_KEY` | 是 | 百炼或私有 MaaS 网关的 API Key |
| `DASHSCOPE_BASE_URL` | 是 | OpenAI-compatible 根地址，应包含 `/compatible-mode/v1`，末尾不要重复 `/chat/completions` |
| `DEFAULT_TEXT_MODEL` | 建议 | 文本页默认模型，例如 `qwen-plus` |
| `DASHSCOPE_TEXT_MODELS` | 建议 | 文本模型 ID，逗号分隔 |
| `DASHSCOPE_VISION_MODELS` | 视觉必需 | 视觉模型 ID，逗号分隔 |
| `DASHSCOPE_OMNI_MODELS` | 全模态必需 | 全模态模型 ID，逗号分隔 |

当前网关配置示例：

```dotenv
DASHSCOPE_BASE_URL=https://ws-xxxx.cn-beijing.maas.aliyuncs.com/compatible-mode/v1
DEFAULT_TEXT_MODEL=qwen-plus
DASHSCOPE_TEXT_MODELS=qwen-plus,qwen3.7-plus,qwen3.8-max,qwen3.6-plus,qwen-flash,qwen-long
DASHSCOPE_VISION_MODELS=qwen3-vl-plus,qwen3.5-ocr,qwen-vl-ocr
DASHSCOPE_OMNI_MODELS=qwen3-omni-flash,qwen3.8-omni-flash,qwen3.5-omni-plus
```

模型 ID 必须是当前网关实际提供的名称。可以先调用：

```powershell
node --input-type=module -e "import {config} from './lib/config.js'; const r=await fetch(config.dashscope.baseUrl+'/models',{headers:{Authorization:'Bearer '+config.dashscope.apiKey}}); console.log(r.status); console.log(await r.text())"
```

## 3. 讯飞 ASR 与 TTS

| 变量 | 必需 | 说明 |
| --- | --- | --- |
| `IFLYTEK_APP_ID` | 语音必需 | 讯飞控制台应用的 APP ID |
| `IFLYTEK_API_KEY` | 语音必需 | 应用的 API Key |
| `IFLYTEK_API_SECRET` | 语音必需 | 应用的 API Secret |
| `IFLYTEK_ASR_URL` | 语音识别必需 | 推荐 `wss://iat-api.xfyun.cn/v2/iat` |
| `IFLYTEK_TTS_URL` | 语音合成必需 | `wss://tts-api.xfyun.cn/v2/tts` |

同一个讯飞应用需要同时开通“语音听写（流式版）”和“在线语音合成”。音色 ID 还取决于账号实际开通或购买的发音人。

如果 ASR 返回 `10404 no category route found`，说明配置的区域地址不兼容听写协议，请改用标准 IAT 地址。

旧变量名 `XFYUN_APP_ID`、`XFYUN_API_KEY`、`XFYUN_API_SECRET`、`XFYUN_IAT_URL` 和 `XFYUN_TTS_URL` 仍然兼容；两套变量同时存在时优先使用 `IFLYTEK_*`。

## 4. 阿里云 OSS

| 变量 | 必需 | 说明 |
| --- | --- | --- |
| `OSS_ACCESS_KEY_ID` | 是 | 建议使用只授权指定 Bucket 的 RAM 用户 AccessKey ID |
| `OSS_ACCESS_KEY_SECRET` | 是 | RAM 用户 AccessKey Secret |
| `OSS_BUCKET` | 是 | Bucket 名称，不要包含 `https://` |
| `OSS_ENDPOINT` | 是 | 例如 `oss-cn-beijing.aliyuncs.com`，带不带 `https://` 均可 |
| `OSS_PREFIX` | 否 | 上传目录前缀，默认 `model-experience` |
| `OSS_SIGNED_URL_EXPIRES` | 否 | 模型访问文件的签名有效期，默认 900 秒 |
| `OSS_PUBLIC_BASE_URL` | 否 | 已绑定 CDN 或自定义域名时填写，否则留空 |

建议 Bucket 保持私有。当前应用需要 RAM 用户具备：

```text
oss:PutObject
oss:GetObject
oss:DeleteObject   # npm run smoke 清理测试对象时需要
```

文件由本地服务上传到 OSS，不依赖浏览器直接跨域访问 OSS，因此 OSS Bucket 不需要为 `localhost:3000` 单独配置 CORS。

## 5. 服务与上传限制

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 本地服务端口 |
| `MAX_UPLOAD_MB` | `50` | 视觉和全模态单文件上限，单位 MB |
| `MAX_ASR_AUDIO_BYTES` | `8388608` | ASR 原始 PCM 请求上限，单位 bytes |
| `CORS_ORIGINS` | 空 | 前后端分开部署时才需要；当前同源部署可以留空 |

## 6. 按功能选择的最少配置

只使用文本对话：

```text
DASHSCOPE_API_KEY
DASHSCOPE_BASE_URL
```

使用视觉或带文件的完整多模态：

```text
DASHSCOPE_API_KEY
DASHSCOPE_BASE_URL
OSS_ACCESS_KEY_ID
OSS_ACCESS_KEY_SECRET
OSS_BUCKET
OSS_ENDPOINT
```

使用 HTTP 文本、视觉和全模态但不需要语音：

```text
上述百炼配置
上述 OSS 配置
```

使用语音识别、语音合成或自动朗读：

```text
IFLYTEK_APP_ID
IFLYTEK_API_KEY
IFLYTEK_API_SECRET
IFLYTEK_ASR_URL
IFLYTEK_TTS_URL
```

## 7. 重启与检查

```powershell
node server.js
```

打开 <http://localhost:3000>，点击左下角“连接状态”查看各组是否已配置，以及缺失的具体变量名。也可以访问：

```text
GET http://localhost:3000/api/health
GET http://localhost:3000/api/config
```

最后运行真实云端冒烟测试：

```powershell
npm run smoke
```

`.env` 已加入 `.gitignore`。不要把真实 API Key、AccessKey Secret 或讯飞 Secret 写入前端、README、日志或提交记录。
