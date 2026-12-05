# 颜搭AI

颜搭AI 是一个面向发型、穿搭、国风形象和电子衣橱的网页工具。用户可以填写场景、预算、风格偏好和参考图片，生成可复制的提示词、方案板和购物搜索线索。

## 在线预览

GitHub Pages 部署后访问：

https://huanpeng69-cmyk.github.io/style-prompt-ui/

## 项目截图

### 桌面端工作台

![桌面端工作台](output/playwright/desktop-wardrobe.png)

### 移动端首页

![移动端首页](output/playwright/mobile-home.png)

### 移动端衣橱

![移动端衣橱](output/playwright/mobile-wardrobe.png)

### 推广视频预览

![推广视频预览](promo-video/qc-contact.jpg)

视频成片：

[yandai-ai-douyin-xhs-natural-voice.mp4](promo-video/yandai-ai-douyin-xhs-natural-voice.mp4)

## 功能

- 发型、穿搭、国风 COS 和电子衣橱方案生成
- 场景、季节、预算、肤色、身材和风格偏好输入
- 图片参考、衣橱单品和方案板展示
- 提示词复制、JSON 导出和购物搜索入口
- 天气查询与场景建议

## 本地运行

```bash
npm run dev
```

默认地址：

```text
http://127.0.0.1:8787
```

## 环境变量

复制 `.env.local.example` 为 `.env.local`，填入自己的接口配置。项目兼容 `IMG_*` 与旧 `WISART_*` 变量；若两者同时存在，`WISART_*` 优先：

```dotenv
IMG_BASE_URL=https://openwego.com/v1
IMG_API_KEY=your_api_key_here
IMG_MODEL=open-image-v2
IMG_IMAGE_SIZE=1024x1024
IMG_RESPONSE_FORMAT=b64_json
```

前端会显示后端实际加载的服务地址、模型、尺寸和密钥状态，不会显示密钥。不要把真实 API Key 提交到仓库。GitHub Pages 只能托管前端静态页面；需要服务端代理生成图片时，请运行 `server.mjs` 或部署自己的后端。

## 换衣镜（原「电子衣橱」页）

「衣橱」页面已整体改造成「换衣镜」：不再需要先把衣服上传入库、再挑单品搭配，
而是直接在本页上传素材、生成上身效果图。

### 输入要求

| 项目 | 规则 |
| --- | --- |
| 本人照片 | 1 张，正面全身或半身，单人、无遮挡 |
| 衣服照片 | 1–8 张，平铺、挂拍或电商模特图均可 |
| 图片格式 | JPG / PNG / WEBP |
| 单张大小 | ≤ 10MB |

### 输出

- 生成后可在结果区切换多张候选图、放大查看并下载；图片以服务端代理返回的内联 `data:image/...` 显示。
- 换衣镜保留人物图背景与光影，不做二次抠图替换。

### 接口（异步任务）

生图耗时较长，公网入口（网关 / CDN）通常会因等待过久掐断连接。
因此接口改成**提交即返回 + 轮询取结果**，不再长时间占用单条 HTTP 连接。

**第一步：提交任务**　`POST /api/wardrobe/dress`（`multipart/form-data`）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `person` | file | 本人照片，必填 |
| `clothes` | file | 衣服照片，必填，可重复 1–8 次 |
| `prompt` | text | 可选，补充换装要求 |

返回 `202`：

```json
{ "job_id": "dress-xxx", "status": "pending", "poll": "/api/wardrobe/dress?id=dress-xxx" }
```

**第二步：轮询结果**　`GET /api/wardrobe/dress?id=<job_id>`

```json
{ "job_id": "dress-xxx", "status": "running", "stage": "provider:polling" }
```

`status` 取值：`pending` 排队中 / `running` 生成中 / `done` 已完成 / `error` 失败。
任务完成后响应带 `result`；失败带 `error.message`。

**图片内联**：服务商可能返回第三方图片直链；浏览器直连若被 CDN/WAF 拦截，会出现「生成成功但页面不显示图」。
因此服务端会尝试下载图片，以 `data:image/...;base64,...` 形式放进 `data[].b64_data_url`
一并返回（原直链保留在 `data[].remote_url` 备查）。前端优先使用内联图片，
同样的处理也应用在文生图接口 `/api/images/generate` 上。下载失败时保留原始 URL 供前端回退。

任务保存在内存中，30 分钟过期；服务重启后未取回的任务会失效，需重新提交。
前端每 2.5 秒轮询一次，最长等待 10 分钟。

**兼容**：若后端直接返回成图（旧行为），前端会自动识别并跳过轮询。

### 能力边界（重要）

换装能否成功，取决于所选服务商是否支持「带参考图」的出图能力。服务端会按两种协议自动尝试：

1. `POST /v1/images/generations` + `image` 参考图字段（当前可用路径）；
2. `POST /v1/images/edits`（标准 OpenAI 图生图，以人物图为底图编辑）。

当前 `.env.local` 已切换到 `open-image-v2`，模型列表接口已验证可返回该模型。换装仍需服务商支持参考图输入；
上线前请用「测试连接」和一次换衣镜任务确认其兼容 `images/generations` 的图片输入字段。
若服务商不支持参考图或返回 `404/502`，换衣镜会提示上游错误，不影响纯文生图页面。
建议：

- 优先选支持参考图（`image` 入参）或 `images/edits` 的模型与接口地址；
- 若追求更强的保脸效果，可配置专用的虚拟试衣（Virtual Try-On）服务，
  把 `generateDressResult` 中的上游调用替换成它。

纯文生图页面（发型 / 穿搭 / 国风COS）不受影响，可正常使用。

## 致谢

感谢 [linux.do](https://linux.do/) 的佬友们提供的思路、反馈与帮助。 🎉
