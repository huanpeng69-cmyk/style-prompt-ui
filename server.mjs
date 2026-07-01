import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
loadEnvFile(join(root, ".env.local"));

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || "0.0.0.0";
const upstreamBase = trimRight(process.env.WISART_BASE_URL || "https://wisart.kuaileshifu.com", "/");
const imageGeneratePath = process.env.WISART_IMAGE_GENERATE_PATH || "/v1/images/generations";
const imageEditPath = process.env.WISART_IMAGE_EDIT_PATH || "/v1/images/edits";
const fixedImageSize = process.env.WISART_IMAGE_SIZE || "1536x1024";

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml"
};

createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") {
      sendCors(res, 204);
      res.end();
      return;
    }

    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (url.pathname === "/favicon.ico" && req.method === "GET") {
      sendCors(res, 204, "image/x-icon");
      res.end();
      return;
    }
    if (url.pathname === "/api/images/generate" && req.method === "POST") {
      await handleImageGenerate(req, res);
      return;
    }
    if (url.pathname === "/api/models/test" && req.method === "POST") {
      await handleModelTest(req, res);
      return;
    }
    if (url.pathname === "/api/weather" && req.method === "GET") {
      await handleWeather(url, res);
      return;
    }

    await serveStatic(url.pathname, res);
  } catch (error) {
    sendJson(res, 500, { error: { message: error.message || "Server error" } });
  }
}).listen(port, host, () => {
  console.log(`颜搭AI running at http://127.0.0.1:${port}`);
  if (host === "0.0.0.0") console.log(`LAN/mobile test: http://<this-computer-ip>:${port}`);
});

async function handleImageGenerate(req, res) {
  const { fields, imageFile } = await parseIncomingForm(req);
  const apiKey = fields.api_key || process.env.WISART_API_KEY || process.env.OPENAI_API_KEY;
  if (!apiKey) {
    sendJson(res, 400, {
      error: {
        message: "缺少 API Key。请在页面 API Key 输入框填写，或设置 WISART_API_KEY 环境变量。"
      }
    });
    return;
  }

  const prompt = fields.prompt || "";
  if (!prompt.trim()) {
    sendJson(res, 400, { error: { message: "缺少 prompt。" } });
    return;
  }

  const hasReferenceImage = imageFile && imageFile.size > 0;
  const upstreamUrl = resolveImageEndpoint(fields.base_url || fields.endpoint || upstreamBase, hasReferenceImage);
  const upstreamResponse = await fetch(upstreamUrl, {
    method: "POST",
    headers: hasReferenceImage
      ? { Authorization: `Bearer ${apiKey}` }
      : {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
    body: hasReferenceImage
      ? await buildMultipartBody(fields, imageFile)
      : JSON.stringify(buildJsonBody(fields))
  });

  const contentType = upstreamResponse.headers.get("content-type") || "application/json; charset=utf-8";
  const body = await upstreamResponse.arrayBuffer();
  sendCors(res, upstreamResponse.status, contentType);
  res.end(Buffer.from(body));
}

async function handleModelTest(req, res) {
  const fields = await parseJsonBody(req);
  const apiKey = fields.api_key || process.env.WISART_API_KEY || process.env.OPENAI_API_KEY;
  if (!apiKey) {
    sendJson(res, 400, { error: { message: "缺少 API Key。" } });
    return;
  }

  const endpoint = buildOpenAIModelsUrl(fields.base_url || upstreamBase);
  const upstreamResponse = await fetch(endpoint, {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}` }
  });
  const contentType = upstreamResponse.headers.get("content-type") || "application/json; charset=utf-8";
  const text = await upstreamResponse.text();
  if (!upstreamResponse.ok) {
    sendCors(res, upstreamResponse.status, contentType);
    res.end(text);
    return;
  }

  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { raw: text };
  }
  sendJson(res, 200, { endpoint, ...payload });
}

async function handleWeather(url, res) {
  const city = (url.searchParams.get("city") || "").trim();
  if (!city) {
    sendJson(res, 400, { error: { message: "请先填写城市。" } });
    return;
  }

  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=zh&format=json`;
  const geoResponse = await fetch(geoUrl);
  const geo = await geoResponse.json();
  const place = geo?.results?.[0];
  if (!place) {
    sendJson(res, 404, { error: { message: "没有找到该城市天气。" } });
    return;
  }

  const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&timezone=auto`;
  const weatherResponse = await fetch(weatherUrl);
  const weather = await weatherResponse.json();
  const current = weather.current || {};
  const text = `${place.name}：${weatherCodeText(current.weather_code)}，气温 ${current.temperature_2m}°C，体感 ${current.apparent_temperature}°C，湿度 ${current.relative_humidity_2m}%，风速 ${current.wind_speed_10m} km/h。`;
  sendJson(res, 200, {
    place,
    current,
    text,
    temperature: `${current.temperature_2m}°C`
  });
}

async function parseIncomingForm(req) {
  const body = await readRequestBody(req);
  const contentType = req.headers["content-type"] || "";
  if (contentType.includes("multipart/form-data")) {
    const request = new Request("http://127.0.0.1/api/images/generate", {
      method: "POST",
      headers: { "content-type": contentType },
      body
    });
    const form = await request.formData();
    const fields = {};
    let imageFile = null;
    for (const [key, value] of form.entries()) {
      if (key === "image" && value && typeof value.arrayBuffer === "function") {
        imageFile = value;
      } else {
        fields[key] = String(value ?? "");
      }
    }
    return { fields, imageFile };
  }

  const fields = body.length ? JSON.parse(body.toString("utf8")) : {};
  return { fields, imageFile: null };
}

async function buildMultipartBody(fields, imageFile) {
  const form = new FormData();
  appendCommonFields(form, fields);
  const bytes = await imageFile.arrayBuffer();
  const blob = new Blob([bytes], { type: imageFile.type || "application/octet-stream" });
  form.append("image", blob, imageFile.name || "reference.png");
  return form;
}

function buildJsonBody(fields) {
  const body = {};
  appendCommonFields(body, fields);
  return body;
}

function appendCommonFields(target, fields) {
  appendField(target, "model", fields.model || "gpt-image-2");
  appendField(target, "prompt", fields.prompt || "");
  appendField(target, "size", fields.size || fixedImageSize);
  appendField(target, "n", Number(fields.n || 1));
  appendField(target, "response_format", fields.response_format || "b64_json");
}

function appendField(target, key, value) {
  if (value === undefined || value === null || value === "") return;
  if (target instanceof FormData) {
    target.append(key, String(value));
  } else {
    target[key] = value;
  }
}

async function serveStatic(pathname, res) {
  const cleanPath = pathname === "/" ? "/index.html" : decodeURIComponent(pathname);
  if (
    cleanPath.includes("/.") ||
    cleanPath.endsWith("server.mjs") ||
    cleanPath.endsWith(".env") ||
    cleanPath.includes(".env.")
  ) {
    sendJson(res, 404, { error: { message: "Not found" } });
    return;
  }
  const absolute = normalize(join(root, cleanPath));
  if (!absolute.startsWith(root)) {
    sendJson(res, 403, { error: { message: "Forbidden" } });
    return;
  }
  if (!existsSync(absolute)) {
    sendJson(res, 404, { error: { message: "Not found" } });
    return;
  }
  const ext = extname(absolute).toLowerCase();
  const file = await readFile(absolute);
  sendCors(res, 200, mimeTypes[ext] || "application/octet-stream");
  res.end(file);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function parseJsonBody(req) {
  const body = await readRequestBody(req);
  if (!body.length) return {};
  return JSON.parse(body.toString("utf8"));
}

function buildOpenAIModelsUrl(baseUrl) {
  const base = trimRight(String(baseUrl || upstreamBase).trim(), "/");
  if (/\/api\/images\/generate$/i.test(base)) return `${upstreamBase}/v1/models`;
  if (/\/models$/i.test(base)) return base;
  if (/\/images\/(generations|edits)$/i.test(base)) return base.replace(/\/images\/(generations|edits)$/i, "/models");
  if (/\/v\d+$/i.test(base)) return `${base}/models`;
  return `${base}/v1/models`;
}

function resolveImageEndpoint(baseUrl, hasReferenceImage) {
  const base = trimRight(String(baseUrl || upstreamBase).trim(), "/");
  if (/\/images\/(generations|edits)$/i.test(base)) {
    return hasReferenceImage
      ? base.replace(/\/images\/generations$/i, "/images/edits")
      : base.replace(/\/images\/edits$/i, "/images/generations");
  }
  if (/\/v\d+$/i.test(base)) return `${base}/images/${hasReferenceImage ? "edits" : "generations"}`;
  return `${base}${hasReferenceImage ? imageEditPath : imageGeneratePath}`;
}

function weatherCodeText(code) {
  const map = {
    0: "晴朗",
    1: "大部晴朗",
    2: "局部多云",
    3: "阴天",
    45: "有雾",
    48: "雾凇",
    51: "小毛毛雨",
    53: "毛毛雨",
    55: "较强毛毛雨",
    61: "小雨",
    63: "中雨",
    65: "大雨",
    71: "小雪",
    73: "中雪",
    75: "大雪",
    80: "阵雨",
    81: "中等阵雨",
    82: "强阵雨",
    95: "雷雨"
  };
  return map[code] || `天气代码 ${code}`;
}

function sendJson(res, status, payload) {
  sendCors(res, status, "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}

function sendCors(res, status, contentType = "application/json; charset=utf-8") {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
  });
}

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  const content = readFileSync(path, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (process.env[key]) continue;
    process.env[key] = rawValue.replace(/^["']|["']$/g, "");
  }
}

function trimRight(value, char) {
  let result = value;
  while (result.endsWith(char)) result = result.slice(0, -1);
  return result;
}
