// 共享配置：模型定义 + 工具函数
// 所有函数文件通过 import 引用本模块，避免重复定义

// KV 中存储的运行时配置会与环境变量合并，KV 优先级高于环境变量
const KV_CONFIG_KEY = 'runtime_config';

const BUILTIN_MODELS = [
  // OpenAI 系列
  { id: 'gpt-4o',          type: 'openai',    base: 'https://api.openai.com/v1', key: 'OPENAI_API_KEY' },
  { id: 'gpt-4o-mini',     type: 'openai',    base: 'https://api.openai.com/v1', key: 'OPENAI_API_KEY' },
  { id: 'gpt-4-turbo',     type: 'openai',    base: 'https://api.openai.com/v1', key: 'OPENAI_API_KEY' },
  { id: 'gpt-4',           type: 'openai',    base: 'https://api.openai.com/v1', key: 'OPENAI_API_KEY' },
  { id: 'gpt-3.5-turbo',   type: 'openai',    base: 'https://api.openai.com/v1', key: 'OPENAI_API_KEY' },
  { id: 'o1',              type: 'openai',    base: 'https://api.openai.com/v1', key: 'OPENAI_API_KEY' },
  { id: 'o3-mini',         type: 'openai',    base: 'https://api.openai.com/v1', key: 'OPENAI_API_KEY' },
  // Anthropic 系列
  { id: 'claude-3-5-sonnet', type: 'anthropic', base: 'https://api.anthropic.com/v1', key: 'ANTHROPIC_API_KEY' },
  { id: 'claude-3-opus',     type: 'anthropic', base: 'https://api.anthropic.com/v1', key: 'ANTHROPIC_API_KEY' },
  { id: 'claude-3-haiku',    type: 'anthropic', base: 'https://api.anthropic.com/v1', key: 'ANTHROPIC_API_KEY' },
  { id: 'claude-4-sonnet',   type: 'anthropic', base: 'https://api.anthropic.com/v1', key: 'ANTHROPIC_API_KEY' },
];

// 合并环境变量与 KV 运行时配置（KV 覆盖同名环境变量）
export async function loadMergedEnv(env) {
  const kv = env.GATEWAY_CONFIG;
  if (!kv) return env;
  try {
    const runtime = await kv.get(KV_CONFIG_KEY, 'json');
    if (!runtime) return env;
    const merged = { ...env };
    for (const [k, v] of Object.entries(runtime)) {
      if (v !== undefined && v !== null && v !== '') merged[k] = v;
    }
    return merged;
  } catch {
    return env;
  }
}

// 解析 EXTRA_MODELS
// 格式: model1=base_url1=ENV_VAR1,model2=base_url2=ENV_VAR2
function parseExtraModels(raw) {
  const map = {};
  if (!raw) return map;
  for (const entry of raw.split(',')) {
    const eqIdx = entry.indexOf('=');
    if (eqIdx <= 0) continue;
    const model = entry.substring(0, eqIdx).trim();
    const rest = entry.substring(eqIdx + 1);
    const lastEq = rest.lastIndexOf('=');
    let base, keyVar;
    if (lastEq >= 0) {
      base = rest.substring(0, lastEq).trim();
      keyVar = rest.substring(lastEq + 1).trim();
    } else {
      base = rest.trim();
      keyVar = 'CUSTOM_API_KEY';
    }
    if (model && base) map[model] = { type: 'custom', base, key: keyVar };
  }
  return map;
}

// 构建完整 PROVIDERS 映射（内置 + 自定义）
export function buildProviders(env) {
  const map = {};
  for (const m of BUILTIN_MODELS) map[m.id] = { type: m.type, base: m.base, key: m.key };
  Object.assign(map, parseExtraModels(env.EXTRA_MODELS));
  return map;
}

// 获取可用模型列表（仅包含已配置 API Key 的提供商）
export function getAvailableModels(env) {
  const hasOpenAI = !!env.OPENAI_API_KEY;
  const hasAnthropic = !!env.ANTHROPIC_API_KEY;
  const hasCustom = !!env.CUSTOM_API_KEY || !!env.EXTRA_MODELS;
  const out = [];
  for (const m of BUILTIN_MODELS) {
    if (m.type === 'openai' && !hasOpenAI) continue;
    if (m.type === 'anthropic' && !hasAnthropic) continue;
    out.push({ id: m.id, object: 'model', created: Math.floor(Date.now() / 1000), owned_by: m.type });
  }
  if (hasCustom) {
    for (const [id, p] of Object.entries(parseExtraModels(env.EXTRA_MODELS))) {
      out.push({ id, object: 'model', created: Math.floor(Date.now() / 1000), owned_by: 'custom' });
    }
  }
  return out;
}

// 是否需要认证
export function shouldAuthenticate(env) {
  return env.GATEWAY_KEY && env.GATEWAY_KEY !== 'off';
}

// HTTP 辅助函数
export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function upstreamError(status, body) {
  return jsonResponse({
    error: '上游服务错误', upstream_status: status, upstream_body: body,
  }, Math.max(status, 200));
}

// 请求体大小限制 (1MB)
const MAX_BODY_BYTES = 1024 * 1024;

export async function parseBody(request) {
  const cl = request.headers.get('Content-Length');
  if (cl && parseInt(cl, 10) > MAX_BODY_BYTES) {
    return { error: '请求体超过 1MB 限制' };
  }
  try {
    return { body: await request.json() };
  } catch {
    return { error: '无效的 JSON' };
  }
}

// 带超时的 fetch
export function fetchWithTimeout(url, opts, timeoutMs = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...opts, signal: controller.signal }).finally(() => clearTimeout(timer));
}
