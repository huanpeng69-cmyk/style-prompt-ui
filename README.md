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

复制 `.env.local.example` 为 `.env.local`，填入自己的接口配置：

```bash
WISART_BASE_URL=https://wisart.kuaileshifu.com
WISART_API_KEY=your_api_key_here
```

不要把真实 API Key 提交到仓库。GitHub Pages 只能托管前端静态页面；需要服务端代理生成图片时，请运行 `server.mjs` 或部署自己的后端。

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

- 前端结果区渲染生成图，`b64_json` 返回，可直接保存为 PNG / JPG。
- 背景与光影沿用人物原图，不做二次抠图替换。

### 接口

`POST /api/wardrobe/dress`（`multipart/form-data`）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `person` | file | 本人照片，必填 |
| `clothes` | file | 衣服照片，必填，可重复 1–8 次 |
| `prompt` | text | 可选，补充换装要求 |

返回：上游结果 JSON（含 `data[].b64_json`），或 `{"error":{"message":"..."}}`。

### 能力边界（重要）

换装依赖图生图（图片编辑 / 虚拟试衣）能力。服务端已按两种协议自动尝试：

1. `POST /v1/images/generations` + `image` 参考图字段；
2. `POST /v1/images/edits`（标准 OpenAI 图生图）。

当前配置的 `xiadeng-image-1` 是纯文生图模型，两条链路分别返回 `502` 与 `404`，
因此该 Key 下无法完成真实换装，接口会直接返回可读的原因说明。

要让换衣镜真正可用，需要满足下面任一条：

- 换用支持 `images/edits`（或带 `image` 入参）的模型与接口地址；
- 或配置专用的虚拟试衣（Virtual Try-On）服务，并把 `handleWardrobeDress`
  的阶段 B 改为调用它。

纯文生图页面（发型 / 穿搭 / 国风COS）不受影响，可正常使用。
