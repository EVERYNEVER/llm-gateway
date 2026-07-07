// 管理员页面认证中间件
// 验证 ADMIN_PASSWORD，通过后设置 24h cookie
import { loadMergedEnv } from '../_config.js';

export async function onRequest(context) {
  const { request, next } = context;
  const env = await loadMergedEnv(context.env);
  const url = new URL(request.url);
  const cookies = request.headers.get('Cookie') || '';

  // 已有有效 cookie
  if (cookies.includes('gateway_admin_auth=1')) {
    return await next();
  }

  // 检查 URL 密码参数
  const pwd = url.searchParams.get('pwd');
  const adminPwd = env.ADMIN_PASSWORD;

  if (adminPwd && pwd === adminPwd) {
    const response = await next();
    const h = new Headers(response.headers);
    const secureFlag = url.protocol === 'https:' ? '; Secure' : '';
    h.append('Set-Cookie', `gateway_admin_auth=1; Path=/admin; Max-Age=86400; HttpOnly; SameSite=Lax${secureFlag}`);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: h });
  }

  if (!adminPwd) return await next(); // 开发模式放行

  // 返回登录页
  return new Response(`<!DOCTYPE html><html lang="zh-CN"><meta charset="UTF-8"><title>登录</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font-family:sans-serif;display:flex;justify-content:center;align-items:center;height:100vh;background:#f5f5f7;margin:0}
form{background:#fff;padding:32px;border-radius:12px;width:320px;box-shadow:0 1px 6px rgba(0,0,0,.08)}
h2{margin:0 0 20px}input{width:100%;padding:8px 12px;border:1px solid #d2d2d7;border-radius:6px;font-size:14px;box-sizing:border-box;margin-bottom:12px}
button{width:100%;padding:10px;background:#007aff;color:#fff;border:none;border-radius:6px;font-size:14px;cursor:pointer}
button:hover{background:#0062cc}</style>
<form action="" method="get"><h2>管理员登录</h2>
<input type="password" name="pwd" placeholder="管理员密码" autofocus>
<button type="submit">登录</button></form>`, {
    status: 401, headers: { 'Content-Type': 'text/html;charset=utf-8' },
  });
}
