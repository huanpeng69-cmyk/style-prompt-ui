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
