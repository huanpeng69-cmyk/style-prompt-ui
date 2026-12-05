import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
loadEnvFile(join(root, ".env.local"));

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || "0.0.0.0";
const upstreamBase = trimRight(process.env.WISART_BASE_URL || process.env.IMG_BASE_URL || "https://wisart.kuaileshifu.com", "/");
const imageGeneratePath = process.env.WISART_IMAGE_GENERATE_PATH || process.env.IMG_IMAGE_GENERATE_PATH || "/v1/images/generations";
const imageEditPath = process.env.WISART_IMAGE_EDIT_PATH || process.env.IMG_IMAGE_EDIT_PATH || "/v1/images/edits";
const fixedImageSize = process.env.WISART_IMAGE_SIZE || process.env.IMG_IMAGE_SIZE || "1024x1024";
const defaultModel = process.env.WISART_MODEL || process.env.IMG_MODEL || "open-image-v2";
const preferredResponseFormat = process.env.WISART_RESPONSE_FORMAT || process.env.IMG_RESPONSE_FORMAT || "b64_json";
// 异步出图任务轮询（服务商若返回 task_id，则轮询该地址取图）
const tasksBase = process.env.WISART_TASKS_BASE || upstreamBase.replace(/\/v\d+$/, "");
const tasksPath = process.env.WISART_TASKS_PATH || "/api/image-tasks";
const DRESS_TASK_TIMEOUT_MS = 240 * 1000;
const DRESS_TASK_POLL_MS = 5000;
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
    if (url.pathname === "/api/config" && req.method === "GET") {
      handleConfig(res);
      return;
    }
    if (url.pathname === "/api/wardrobe/dress" && req.method === "POST") {
      await handleWardrobeDress(req, res);
      return;
    }
    if (url.pathname === "/api/wardrobe/dress" && req.method === "GET") {
      const jobId = (url.searchParams.get("id") || "").trim();
      if (!jobId) {
        sendJson(res, 400, { error: { message: "缺少任务号 id。" } });
        return;
      }
      handleDressJobStatus(res, jobId);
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
  const apiKey = fields.api_key || process.env.WISART_API_KEY || process.env.IMG_API_KEY || process.env.OPENAI_API_KEY;
  if (!apiKey) {
    sendJson(res, 400, {
      error: {
        message: "缺少 API Key。请在页面 API Key 输入框填写，或设置 WISART_API_KEY / IMG_API_KEY 环境变量。"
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

  // 若上游返回的是 JSON 且图片是第三方直链，先内联成 data URL 再回给浏览器，
  // 避免浏览器直连第三方域名被拦（403/1010）导致页面显示不出图。
  if (upstreamResponse.ok && contentType.includes("application/json")) {
    try {
      const payload = JSON.parse(Buffer.from(body).toString("utf8"));
      if (payloadHasImages(payload)) {
        await inlineRemoteImages(payload);
        sendCors(res, upstreamResponse.status, "application/json; charset=utf-8");
        res.end(JSON.stringify(payload));
        return;
      }
    } catch (error) {
      // 解析失败就按原样透传
    }
  }

  sendCors(res, upstreamResponse.status, contentType);
  res.end(Buffer.from(body));
}

async function handleModelTest(req, res) {
  const fields = await parseJsonBody(req);
  const apiKey = fields.api_key || process.env.WISART_API_KEY || process.env.IMG_API_KEY || process.env.OPENAI_API_KEY;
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

function handleConfig(res) {
  const configured = Boolean(process.env.WISART_BASE_URL || process.env.IMG_BASE_URL || process.env.WISART_API_KEY || process.env.IMG_API_KEY);
  sendJson(res, 200, {
    endpoint: upstreamBase,
    model: defaultModel,
    size: fixedImageSize,
    generate_path: imageGeneratePath,
    edit_path: imageEditPath,
    configured,
    has_api_key: Boolean(process.env.WISART_API_KEY || process.env.IMG_API_KEY || process.env.OPENAI_API_KEY),
    note: "接口配置由后端 .env.local 提供，前端不展示密钥。"
  });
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
  appendField(target, "model", fields.model || defaultModel);
  const prompt = buildPrompt(fields);
  appendField(target, "prompt", prompt);
  appendField(target, "size", fields.size || fixedImageSize);
  appendField(target, "n", Number(fields.n || 1));
  appendField(target, "response_format", preferredResponseFormat || fields.response_format || "b64_json");
}

function buildPrompt(fields) {
  const base = fields.prompt || "";
  const swap = fields.swap_plan || "";
  const swapMode = fields.swap_mode === "1" || fields.swap_mode === "true";
  if (!swapMode || !swap) return base;
  const instruction = [
    "【换装模式】请保留人物身份、五官、脸型、肤色、年龄感和自然身材比例不变，仅更换服装。",
    "换装指令：" + swap,
    "衣物必须真实穿在身上，褶皱、遮挡、袖长、腰线、鞋包位置和配饰关系都要合理，不要悬浮或贴图感明显。"
  ].join("\n");
  return base ? `${base}\n\n${instruction}` : instruction;
}

function appendField(target, key, value) {
  if (value === undefined || value === null || value === "") return;
  if (target instanceof FormData) {
    target.append(key, String(value));
  } else {
    target[key] = value;
  }
}

// ===== 换衣镜 · 增强路线：两阶段换装管线 =====
// 阶段 A：解析上传的「本人照片 person」+「多张衣服照片 clothes」（multipart/form-data）
// 阶段 B：把人物图作为基底、衣服图作为参考，交给上游 images/edits 合成真实上身效果
const MIRROR_MAX_PERSON_BYTES = 10 * 1024 * 1024;
const MIRROR_MAX_CLOTHES_BYTES = 10 * 1024 * 1024;
const MIRROR_MAX_CLOTHES_COUNT = 8;
const MIRROR_ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];

async function handleWardrobeDress(req, res) {
  if (!/multipart\/form-data/i.test(req.headers["content-type"] || "")) {
    sendJson(res, 400, { error: { message: "请使用 multipart/form-data 上传本人照片与衣服照片。" } });
    return;
  }

  const apiKey = process.env.WISART_API_KEY || process.env.IMG_API_KEY || process.env.OPENAI_API_KEY;
  if (!apiKey) {
    sendJson(res, 400, { error: { message: "后端未配置 WISART_API_KEY 或 IMG_API_KEY，请检查 .env.local。" } });
    return;
  }

  let personFile = null;
  const clothesFiles = [];
  let promptText = "";

  try {
    const inbound = new Request("http://127.0.0.1/api/wardrobe/dress", {
      method: "POST",
      headers: { "content-type": req.headers["content-type"] },
      body: await readRequestBody(req)
    });
    const form = await inbound.formData();
    for (const [key, value] of form.entries()) {
      if (key === "person" && value && typeof value.arrayBuffer === "function") {
        personFile = value;
      } else if (key === "clothes" && value && typeof value.arrayBuffer === "function") {
        clothesFiles.push(value);
      } else if (key === "prompt") {
        promptText = String(value || "");
      }
    }
  } catch (error) {
    sendJson(res, 400, { error: { message: "图片解析失败：" + (error.message || error) } });
    return;
  }

  if (!personFile) {
    sendJson(res, 400, { error: { message: "缺少本人照片（字段名 person）。" } });
    return;
  }
  if (!clothesFiles.length) {
    sendJson(res, 400, { error: { message: "请至少上传一张衣服照片（字段名 clothes）。" } });
    return;
  }

  const acceptedTypes = MIRROR_ALLOWED_TYPES;
  // ---- 阶段 A：素材校验 ----
  const personType = personFile.type || "application/octet-stream";
  if (!acceptedTypes.includes(personType)) {
    sendJson(res, 400, { error: { message: "本人照片格式不支持，仅支持 JPG / PNG / WEBP。" } });
    return;
  }
  const personBytes = await personFile.arrayBuffer();
  if (personBytes.byteLength > MIRROR_MAX_PERSON_BYTES) {
    sendJson(res, 400, { error: { message: "本人照片超过 10MB，请压缩后重试。" } });
    return;
  }

  const clothesParts = [];
  for (let index = 0; index < clothesFiles.length; index += 1) {
    if (clothesParts.length >= MIRROR_MAX_CLOTHES_COUNT) break;
    const file = clothesFiles[index];
    const type = file.type || "application/octet-stream";
    if (!acceptedTypes.includes(type)) {
      sendJson(res, 400, { error: { message: "第 " + (index + 1) + " 张衣服照片格式不支持，仅支持 JPG / PNG / WEBP：" + (file.name || "") } });
      return;
    }
    const bytes = await file.arrayBuffer();
    if (bytes.byteLength > MIRROR_MAX_CLOTHES_BYTES) {
      sendJson(res, 400, { error: { message: "第 " + (index + 1) + " 张衣服照片超过 10MB：" + (file.name || "") } });
      return;
    }
    clothesParts.push({ blob: new Blob([bytes], { type }), name: file.name || ("cloth-" + (index + 1) + ".png") });
  }

  const dressPrompt = buildDressPrompt(promptText, clothesParts.length);

  // 立刻建任务并返回任务号，不在本次 HTTP 请求里等待出图。
  // 原因：生图耗时十几秒到几分钟，公网入口(网关/CDN)等不了那么久会直接掐断连接。
  const jobId = createDressJob();
  runDressJob(jobId, {
    apiKey,
    personBytes,
    personType,
    personName: personFile.name,
    clothesParts,
    dressPrompt
  });

  sendJson(res, 202, {
    job_id: jobId,
    status: "pending",
    poll: "/api/wardrobe/dress?id=" + jobId
  });
}

// ===== 换装异步任务 =====
// 出图耗时较长，公网入口(网关/CDN)等不了会掐断连接，因此改为「提交拿 job_id + 轮询取结果」。
const dressJobs = new Map();
const DRESS_JOB_TTL_MS = 30 * 60 * 1000;

function pruneDressJobs() {
  const now = Date.now();
  for (const [id, job] of dressJobs) {
    if (now - job.createdAt > DRESS_JOB_TTL_MS) dressJobs.delete(id);
  }
}

function createDressJob() {
  pruneDressJobs();
  const id = "dress-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  dressJobs.set(id, {
    id,
    status: "pending",
    stage: "queued",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    result: null,
    error: null
  });
  return id;
}

function updateDressJob(id, patch) {
  const job = dressJobs.get(id);
  if (!job) return;
  Object.assign(job, patch, { updatedAt: Date.now() });
}

// 后台执行出图，不阻塞也 不 await
function runDressJob(id, ctx) {
  const report = (stage) => updateDressJob(id, { status: "running", stage });
  generateDressResult(ctx, report)
    .then((outcome) => {
      if (outcome.ok) {
        updateDressJob(id, { status: "done", stage: "completed", result: outcome.payload });
      } else {
        updateDressJob(id, { status: "error", stage: "failed", error: outcome.error });
      }
    })
    .catch((error) => {
      updateDressJob(id, { status: "error", stage: "failed", error: { message: error.message || String(error) } });
    });
}

// 查询任务状态：pending / running / done / error
function handleDressJobStatus(res, id) {
  const job = dressJobs.get(id);
  if (!job) {
    sendJson(res, 404, { error: { message: "任务不存在或已过期（超过 30 分钟），请重新提交。" } });
    return;
  }
  const base = { job_id: job.id, status: job.status, stage: job.stage };
  if (job.status === "done") {
    sendJson(res, 200, { ...base, result: job.result });
    return;
  }
  if (job.status === "error") {
    sendJson(res, 200, { ...base, error: job.error });
    return;
  }
  sendJson(res, 200, base);
}

// ===== 图片内联 =====
// 服务商返回的是第三方域名直链，浏览器直接加载可能被其 CDN/WAF 拦截（403/1010），
// 导致页面拿不到图。这里由后端把图下载下来转成 data: URL 一并返回，前端就不再依赖第三方域名。
const IMAGE_FETCH_TIMEOUT_MS = 60 * 1000;
const IMAGE_FETCH_RETRIES = 3;

async function fetchImageAsDataUrl(url) {
  for (let attempt = 1; attempt <= IMAGE_FETCH_RETRIES; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" }
      });
      if (!response.ok) {
        if (attempt < IMAGE_FETCH_RETRIES) {
          await new Promise((r) => setTimeout(r, 1500 * attempt));
          continue;
        }
        return null;
      }
      const buf = Buffer.from(await response.arrayBuffer());
      if (!buf.length) return null;
      const type = (response.headers.get("content-type") || "image/png").split(";")[0].trim() || "image/png";
      return "data:" + type + ";base64," + buf.toString("base64");
    } catch (error) {
      if (attempt < IMAGE_FETCH_RETRIES) {
        await new Promise((r) => setTimeout(r, 1500 * attempt));
        continue;
      }
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

// 把 payload 里 data[].url 的图片下载并内联为 b64，保留 remote_url 备查
async function inlineRemoteImages(payload) {
  const items = Array.isArray(payload?.data) ? payload.data : [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const url = item.url;
    if (!url || typeof url !== "string" || !/^https?:/i.test(url)) continue;
    if (item.b64_json || item.b64_data_url) continue;
    const dataUrl = await fetchImageAsDataUrl(url);
    if (!dataUrl) continue;
    const mime = (dataUrl.match(/^data:([^;]+);base64,/) || [])[1] || "image/png";
    item.remote_url = url;
    item.mime_type = mime;
    item.b64_data_url = dataUrl;
    // 只保留 data URL，避免同时再塞一份 base64 把响应体撑大一倍
  }
  return payload;
}
// 实际调用上游出图（原 handleWardrobeDress 阶段 B 的逻辑）
async function generateDressResult(ctx, onStage) {
  const { apiKey } = ctx;
  // 协议顺序可配置：edits（以人物图为底图编辑，保脸更好）优先，或 generations 优先
  const preferEdits = String(process.env.WISART_DRESS_PROTOCOL || "").toLowerCase() === "edits";
  const attempts = preferEdits
    ? [{ name: "images/edits", kind: "form" }, { name: "generations+image", kind: "json" }]
    : [{ name: "generations+image", kind: "json" }, { name: "images/edits", kind: "form" }];
  const errors = [];
  for (const attemptPlan of attempts) {
    if (onStage) onStage("provider:" + attemptPlan.name);
    try {
      const outcome = await callUpstreamDress(attemptPlan.kind, ctx);
      if (outcome.ok) {
        // 同步直出成图
        if (payloadHasImages(outcome.payload)) {
          return { ok: true, payload: await inlineRemoteImages(outcome.payload) };
        }
        // 上游异步任务：继续轮询
        const taskId = findTaskId(outcome.payload);
        if (taskId) {
          if (onStage) onStage("provider:polling");
          const polled = await pollTask(taskId, apiKey);
          if (polled.ok) return { ok: true, payload: await inlineRemoteImages(polled.payload) };
          errors.push(attemptPlan.name + " → task " + taskId + " " + (polled.payload?.error?.message || "轮询失败"));
          continue;
        }
        errors.push(attemptPlan.name + " → HTTP " + outcome.status + "（响应中既无成图也无 task_id） " + stringifyBrief(outcome.payload));
        continue;
      }
      errors.push(attemptPlan.name + " → HTTP " + outcome.status + " " + stringifyBrief(outcome.payload));
    } catch (error) {
      errors.push(attemptPlan.name + " → " + (error.message || String(error)));
    }
  }
  return {
    ok: false,
    error: {
      message:
        "换装生成失败：两种上游协议（generations+image / images/edits）都未成功。" +
        "常见原因是服务商网关拦截（Cloudflare 页 / 1010）或其出图后端返回 502。" +
        "上游返回：" + errors.join("；")
    }
  };
}


// 按上游能力尝试一次换装请求；返回 { ok, status, payload }
async function callUpstreamDress(kind, ctx) {
  const { apiKey, personBytes, personType, personName, clothesParts, dressPrompt } = ctx;
  const personBlob = new Blob([personBytes], { type: personType });

  if (kind === "json") {
    const toDataUrl = async (blob) => {
      const buf = Buffer.from(await blob.arrayBuffer());
      return "data:" + blob.type + ";base64," + buf.toString("base64");
    };
    const images = [];
    images.push(await toDataUrl(personBlob));
    for (const part of clothesParts) images.push(await toDataUrl(part.blob));

    const response = await fetch(resolveImageEndpoint(upstreamBase, false), {
      method: "POST",
      headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: defaultModel,
        prompt: dressPrompt,
        size: fixedImageSize,
        n: 1,
        response_format: preferredResponseFormat || "b64_json",
        image: images
      })
    });
    const payload = await readJsonish(response);
    return { ok: response.ok, status: response.status, payload };
  }

  const form = new FormData();
  form.append("model", defaultModel);
  form.append("prompt", dressPrompt);
  form.append("size", fixedImageSize);
  form.append("n", "1");
  form.append("response_format", preferredResponseFormat || "b64_json");
  form.append("image", personBlob, personName || "person.png");
  clothesParts.forEach((part) => form.append("image[]", part.blob, part.name));

  const response = await fetch(resolveImageEndpoint(upstreamBase, true), {
    method: "POST",
    headers: { Authorization: "Bearer " + apiKey },
    body: form
  });
  const payload = await readJsonish(response);
  return { ok: response.ok, status: response.status, payload };
}

async function readJsonish(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

function stringifyBrief(payload) {
  try {
    const text = typeof payload === "string" ? payload : JSON.stringify(payload);
    return text.length > 160 ? text.slice(0, 160) + "..." : text;
  } catch {
    return String(payload);
  }
}
// 判断 payload 是否已含成图（同步返回 url / b64_json）
function payloadHasImages(payload) {
  const data = payload?.data;
  if (Array.isArray(data)) {
    return data.some((item) => item && (item.url || item.b64_json || item.b64Json || item.image_base64));
  }
  return Boolean(payload?.url || payload?.b64_json || payload?.image);
}

// 从 payload 中提取异步 task id（兼容多种字段命名）
function findTaskId(payload) {
  if (!payload || typeof payload !== "object") return null;
  for (const key of ["task_id", "taskId", "id"]) {
    if (payload[key]) return String(payload[key]);
  }
  if (payload.task && typeof payload.task === "object") {
    return payload.task.id || payload.task.task_id || payload.task.taskId || null;
  }
  const tasks = payload.tasks;
  if (Array.isArray(tasks) && tasks.length) {
    return String(tasks[0].id || tasks[0].task_id || tasks[0].taskId || tasks[0]);
  }
  return null;
}

// 轮询异步出图任务，直到出图或失败/超时
async function pollTask(taskId, apiKey) {
  const url = tasksBase + tasksPath + "?ids=" + encodeURIComponent(taskId);
  const deadline = Date.now() + DRESS_TASK_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, DRESS_TASK_POLL_MS));
    let payload;
    let status = 0;
    try {
      const response = await fetch(url, {
        method: "GET",
        headers: { Authorization: "Bearer " + apiKey }
      });
      status = response.status;
      payload = await readJsonish(response);
    } catch (error) {
      return { ok: false, status: 0, payload: { error: { message: "轮询任务失败：" + (error.message || error) } } };
    }
    if (payloadHasImages(payload)) {
      return { ok: true, status, payload };
    }
    const statusText = String(payload?.status || payload?.state || "");
    if (/fail|error/i.test(statusText)) {
      return { ok: false, status: status || 500, payload };
    }
    // pending / processing / running：继续轮询
  }
  return { ok: false, status: 504, payload: { error: { message: "异步出图任务超时（" + Math.round(DRESS_TASK_TIMEOUT_MS / 1000) + "s）" } } };
}
function buildDressPrompt(extraPrompt, clothCount) {
  // 短句硬约束：模型对「必须用这张脸」的短指令更服从，长文会把参考图当风格提示而自己造人。
  const anchor = [
    "虚拟试衣，只生成一张图。",
    "第1张图片是本人。必须直接使用这张图里的真实人物，禁止生成新的脸、禁止换人。",
    "严格保持这个人原有的五官、脸型、发型、发色、肤色、年龄、体型和姿势，不要美颜、不要瘦脸、不要改变身材。",
    "第2张开始的 " + clothCount + " 张图片是衣服。把这些衣服逐件穿到上面这个人身上，可叠穿（内搭+外搭、上衣+下装）。",
    "衣服的颜色、图案、材质、领口、袖长、版型必须与衣服图片完全一致，不要改款、换色或凭空发挥。",
    "真实摄影效果：衣服自然贴合身体，有正常褶皱与遮挡，光线方向和阴影与人物原图一致。",
    "不要贴图感、不要悬浮、不要肢体变形；画面中不要出现任何文字、水印、拼贴或分栏。"
  ].join("\n");
  const extra = String(extraPrompt || "").trim();
  // 前端「换衣镜提示词」模板已经包含同样的硬约束，直接用它，避免与 anchor 重复叠加稀释指令。
  // 只有模板过短（用户清空或写得太简略）时才回退到内置 anchor。
  if (extra.length >= 40) return extra.slice(0, 900);
  return anchor;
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
