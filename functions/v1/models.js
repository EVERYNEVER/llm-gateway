// GET /v1/models — 列出可用模型
// 自动过滤未配置 API Key 的提供商，并包含 EXTRA_MODELS 自定义模型

import { getAvailableModels, jsonResponse, loadMergedEnv } from '../_config.js';

export async function onRequest(context) {
  const env = await loadMergedEnv(context.env);
  return jsonResponse({ object: 'list', data: getAvailableModels(env) });
}
