import { buildProviders, shouldAuthenticate, parseBody, fetchWithTimeout, jsonResponse, upstreamError, loadMergedEnv } from '../../_config.js';

export async function onRequest(context) {
  const { request } = context;
  const env = await loadMergedEnv(context.env);

  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: '仅支持 POST' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json', 'Allow': 'POST' },
    });
  }

  if (shouldAuthenticate(env)) {
    const auth = request.headers.get('Authorization') || '';
    const gwKey = auth.replace(/^Bearer\s+/i, '');
    if (!gwKey || gwKey !== env.GATEWAY_KEY) {
      return jsonResponse({ error: '无效的 API 密钥' }, 401);
    }
  }

  const parsed = await parseBody(request);
  if (parsed.error) return jsonResponse({ error: parsed.error }, 400);
  const body = parsed.body;
  if (!body || typeof body !== 'object' || !body.messages) {
    return jsonResponse({ error: '缺少 messages 字段' }, 400);
  }

  const model = body.model || '';
  const PROVIDERS = buildProviders(env);
  const provider = PROVIDERS[model];
  if (!provider) {
    return jsonResponse({
      error: '不支持的模型: ' + model,
      detail: Object.keys(PROVIDERS),
    }, 400);
  }

  const apiKey = env[provider.key];
  if (!apiKey) {
    return jsonResponse({ error: `提供商 ${provider.key} 未配置 API 密钥` }, 400);
  }

  switch (provider.type) {
    case 'anthropic':
      return proxyAnthropic(body, apiKey, provider.base);
    default:
      return proxyOpenAI(body, apiKey, provider.base);
  }
}

// ---- OpenAI 代理 ----
async function proxyOpenAI(body, apiKey, base) {
  const isStream = body.stream === true;
  const url = `${base}/chat/completions`;

  const resp = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    let errBody;
    try { errBody = await resp.json(); } catch { errBody = await resp.text(); }
    return upstreamError(resp.status, errBody);
  }

  if (isStream) {
    const { readable, writable } = new TransformStream();
    resp.body.pipeTo(writable).catch(() => {});
    return new Response(readable, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });
  }

  const data = await resp.json();
  return jsonResponse(data);
}

// ---- Anthropic 代理（转换至 OpenAI 兼容格式） ----

// 将 OpenAI 消息列表转换为 Anthropic 格式
function convertMessages(messages) {
  const systemParts = [];
  const out = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      const text = typeof msg.content === 'string' ? msg.content : extractTextFromContentArray(msg.content);
      if (text) systemParts.push(text);
    } else if (msg.role === 'tool') {
      const toolResult = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content);
      out.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: msg.tool_call_id, content: toolResult }],
      });
    } else if (msg.role === 'assistant' && msg.tool_calls) {
      const content = [];
      if (msg.content) {
        content.push({ type: 'text', text: msg.content });
      }
      for (const tc of msg.tool_calls) {
        let input;
        try { input = JSON.parse(tc.function.arguments); } catch { input = {}; }
        content.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input });
      }
      out.push({ role: 'assistant', content });
    } else if (msg.role === 'assistant') {
      out.push({ role: 'assistant', content: msg.content || '' });
    } else if (msg.role === 'user') {
      out.push({ role: 'user', content: convertUserContent(msg.content) });
    } else {
      out.push(msg);
    }
  }

  return { system: systemParts.join('\n\n'), messages: out };
}

function extractTextFromContentArray(content) {
  if (!Array.isArray(content)) return '';
  return content.filter(b => b.type === 'text').map(b => b.text).join('\n');
}

function convertUserContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return String(content);
  return content.map(block => {
    if (block.type === 'text') return { type: 'text', text: block.text };
    if (block.type === 'image_url') {
      const url = block.image_url?.url || '';
      if (url.startsWith('data:')) {
        const match = url.match(/^data:(image\/\w+);base64,(.+)/);
        if (match) {
          return { type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } };
        }
      }
      return { type: 'image', source: { type: 'url', url } };
    }
    return block;
  });
}

function anthropicBody(body) {
  const { system, messages } = convertMessages(body.messages || []);

  const out = {
    model: body.model,
    max_tokens: body.max_tokens || 4096,
    messages,
    stream: body.stream === true,
  };
  if (system) out.system = system;
  if (body.temperature !== undefined) out.temperature = body.temperature;
  if (body.top_p !== undefined) out.top_p = body.top_p;
  if (body.top_k !== undefined) out.top_k = body.top_k;
  if (body.stop_sequences) out.stop_sequences = body.stop_sequences;
  if (body.metadata) out.metadata = body.metadata;
  if (body.tools) out.tools = body.tools;

  if (body.tool_choice) {
    if (body.tool_choice.type === 'function') {
      out.tool_choice = { type: 'tool', name: body.tool_choice.function?.name };
    } else {
      out.tool_choice = body.tool_choice.type === 'any' ? { type: 'any' } : { type: 'auto' };
    }
  }
  return out;
}

function openaiFromAnthropic(data, model) {
  let content = '';
  const toolCalls = [];
  if (Array.isArray(data.content)) {
    for (const block of data.content) {
      if (block.type === 'text') content += block.text;
      if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          type: 'function',
          function: { name: block.name, arguments: JSON.stringify(block.input) },
        });
      }
    }
  } else if (data.content?.text) {
    content = data.content.text;
  }

  const choice = { index: 0 };
  if (data.stop_reason === 'end_turn') choice.finish_reason = 'stop';
  else if (data.stop_reason === 'max_tokens') choice.finish_reason = 'length';
  else if (data.stop_reason === 'tool_use') choice.finish_reason = 'tool_calls';
  else if (data.stop_reason) choice.finish_reason = data.stop_reason;
  else choice.finish_reason = 'stop';

  if (toolCalls.length) {
    choice.message = { role: 'assistant', content: content || null, tool_calls: toolCalls };
  } else {
    choice.message = { role: 'assistant', content };
  }

  return {
    id: data.id || '',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [choice],
    usage: data.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}

// ---- Anthropic SSE → OpenAI SSE 转换 ----
async function proxyAnthropicStream(body, apiKey, base) {
  const reqBody = anthropicBody(body);

  const resp = await fetchWithTimeout(`${base}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(reqBody),
  });

  if (!resp.ok) {
    let errBody;
    try { errBody = await resp.json(); } catch { errBody = await resp.text(); }
    return upstreamError(resp.status, errBody);
  }

  const { readable, writable } = new TransformStream();
  pipeAnthropicToOpenAI(resp.body, writable, body.model);
  return new Response(readable, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  });
}

async function pipeAnthropicToOpenAI(anthropicBody, writable, model) {
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const reader = anthropicBody.getReader();
  const decoder = new TextDecoder();

  let buffer = '';
  let currentEvent = '';
  let messageId = '';
  let contentBlocks = [];
  let toolAccums = {};
  let created = Math.floor(Date.now() / 1000);

  function sendOpenAI(data) {
    writer.write(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
  }

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (value) buffer += decoder.decode(value, { stream: !done });

      let sepIdx;
      while ((sepIdx = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, sepIdx);
        buffer = buffer.slice(sepIdx + 2);
        const lines = block.split('\n');
        for (const line of lines) {
          if (line.startsWith('event: ')) {
            currentEvent = line.slice(7).trim();
          } else if (line.startsWith('data: ')) {
            handleEvent(currentEvent, line.slice(6));
          }
        }
      }

      if (done) break;
    }

    if (buffer.trim()) {
      const lines = buffer.split('\n');
      for (const line of lines) {
        if (line.startsWith('event: ')) {
          currentEvent = line.slice(7).trim();
        } else if (line.startsWith('data: ')) {
          handleEvent(currentEvent, line.slice(6));
        }
      }
    }
  } catch (e) {
    // client disconnect
  } finally {
    try { await writer.close(); } catch {}
  }

  function handleEvent(eventType, jsonStr) {
    let data;
    try { data = JSON.parse(jsonStr); } catch { return; }

    if (data.type === 'message_start') {
      messageId = data.message.id;
      if (data.message.model) model = data.message.model;
      contentBlocks = [];
      toolAccums = {};
      created = Math.floor(Date.now() / 1000);
      sendOpenAI({
        id: messageId, object: 'chat.completion.chunk', created, model,
        choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
      });
    } else if (data.type === 'content_block_start') {
      const block = data.content_block;
      contentBlocks[data.index] = block.type;
      if (block.type === 'text' && block.text) {
        sendOpenAI({
          id: messageId, object: 'chat.completion.chunk', created, model,
          choices: [{ index: 0, delta: { content: block.text }, finish_reason: null }],
        });
      } else if (block.type === 'tool_use') {
        toolAccums[data.index] = { id: block.id, name: block.name, arguments: '' };
        sendOpenAI({
          id: messageId, object: 'chat.completion.chunk', created, model,
          choices: [{ index: 0, delta: { content: null, tool_calls: [{ index: data.index, id: block.id, type: 'function', function: { name: block.name, arguments: '' } }] }, finish_reason: null }],
        });
      }
    } else if (data.type === 'content_block_delta') {
      const delta = data.delta;
      if (delta.type === 'text_delta') {
        sendOpenAI({
          id: messageId, object: 'chat.completion.chunk', created, model,
          choices: [{ index: 0, delta: { content: delta.text }, finish_reason: null }],
        });
      } else if (delta.type === 'input_json_delta') {
        const acc = toolAccums[data.index];
        if (acc) acc.arguments += delta.partial_json;
        sendOpenAI({
          id: messageId, object: 'chat.completion.chunk', created, model,
          choices: [{ index: 0, delta: { tool_calls: [{ index: data.index, function: { arguments: delta.partial_json } }] }, finish_reason: null }],
        });
      }
    } else if (data.type === 'message_delta') {
      const sr = data.delta.stop_reason;
      let finish = 'stop';
      if (sr === 'end_turn') finish = 'stop';
      else if (sr === 'max_tokens') finish = 'length';
      else if (sr === 'tool_use') finish = 'tool_calls';
      else if (sr) finish = sr;
      sendOpenAI({
        id: messageId, object: 'chat.completion.chunk', created, model,
        choices: [{ index: 0, delta: {}, finish_reason: finish }],
      });
    } else if (data.type === 'message_stop') {
      writer.write(encoder.encode('data: [DONE]\n\n'));
    }
  }
}

async function proxyAnthropic(body, apiKey, base) {
  const isStream = body.stream === true;

  if (isStream) return proxyAnthropicStream(body, apiKey, base);

  const reqBody = anthropicBody(body);
  const resp = await fetchWithTimeout(`${base}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(reqBody),
  });

  if (!resp.ok) {
    let errBody;
    try { errBody = await resp.json(); } catch { errBody = await resp.text(); }
    return upstreamError(resp.status, errBody);
  }

  const data = await resp.json();
  return jsonResponse(openaiFromAnthropic(data, body.model));
}
