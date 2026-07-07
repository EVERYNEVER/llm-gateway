// GET /api/status — 网关健康检查

import { getAvailableModels, jsonResponse, loadMergedEnv } from '../_config.js';

export async function onRequest(context) {
  const env = await loadMergedEnv(context.env);
  const models = getAvailableModels(env);
  const providers = [...new Set(models.map(m => m.owned_by))];

  return jsonResponse({
    status: 'ok',
    providers,
    modelCount: models.length,
    timestamp: new Date().toISOString(),
  });
}
