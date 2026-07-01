# 颜搭AI APK 打包说明

## 推荐架构

- APK 内只打包前端页面。
- 图片生成、模型测试、天气查询都走后端 `server.mjs`。
- API Key 放在后端 `.env.local` 或服务器环境变量里，不要写进 APK。

## 本地联调

```bash
npm start
```

电脑浏览器访问：

```text
http://127.0.0.1:8787
```

手机同 Wi-Fi 访问：

```text
http://电脑局域网IP:8787
```

## APK 内配置

打包后如果前端运行在 `capacitor://localhost`、`file://` 或其他 WebView 地址里，需要在页面左侧填写：

```text
后端服务地址 = https://你的后端域名
```

开发临时测试也可以填：

```text
http://电脑局域网IP:8787
```

正式发布建议使用 HTTPS 后端域名。
