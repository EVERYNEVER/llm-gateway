// GET/POST /admin/config — 运行时配置管理
// 写入 KV 命名空间 GATEWAY_CONFIG，覆盖环境变量默认值

const KV_KEY = 'runtime_config';

function maskKey(val) {
  if (!val || val.length < 8) return val ? val.substring(0, 4) + '••••' : '';
  return val.substring(0, 4) + '••••' + val.substring(val.length - 4);
}

const SENSITIVE_KEYS = new Set(['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GATEWAY_KEY', 'CUSTOM_API_KEY', 'ADMIN_PASSWORD']);

export async function onRequest(context) {
  const { request, env } = context;
  const kv = env.GATEWAY_CONFIG;

  if (request.method === 'GET') {
    const runtime = kv ? await kv.get(KV_KEY, 'json') : {};
    const rawEnv = {
      OPENAI_API_KEY: env.OPENAI_API_KEY || '',
      ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY || '',
      GATEWAY_KEY: env.GATEWAY_KEY || '',
      ADMIN_PASSWORD: env.ADMIN_PASSWORD || '',
      EXTRA_MODELS: env.EXTRA_MODELS || '',
      CUSTOM_API_KEY: env.CUSTOM_API_KEY || '',
    };
    const envMasked = {};
    for (const [k, v] of Object.entries(rawEnv)) {
      envMasked[k] = SENSITIVE_KEYS.has(k) ? maskKey(v) : v;
    }
    return new Response(JSON.stringify({
      env: envMasked,
      runtime: runtime || {},
      hasKV: !!kv,
    }, null, 2), {
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (request.method === 'POST') {
    if (!kv) {
      return new Response(JSON.stringify({ error: 'KV 命名空间未绑定，无法保存运行时配置' }), {
        status: 500, headers: { 'Content-Type': 'application/json' },
      });
    }
    let body;
    try { body = await request.json(); } catch {
      return new Response(JSON.stringify({ error: '无效的 JSON' }), {
        status: 400, headers: { 'Content-Type': 'application/json' },
      });
    }
    // 只保存非空字段，清除空字符串字段
    const clean = {};
    for (const [k, v] of Object.entries(body)) {
      if (v !== undefined && v !== null && v !== '') clean[k] = v;
    }
    await kv.put(KV_KEY, JSON.stringify(clean));
    return new Response(JSON.stringify({ ok: true, saved: Object.keys(clean) }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify({ error: '仅支持 GET/POST' }), {
    status: 405, headers: { 'Content-Type': 'application/json', 'Allow': 'GET, POST' },
  });
}
