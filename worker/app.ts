/**
 * 瑶席后端核心逻辑
 *
 * 由两个入口共用：
 * - worker/index.ts（Cloudflare Worker + 静态资源绑定）
 * - functions/_middleware.ts（Cloudflare Pages Functions）
 *
 * 职责：
 * 1. 登录：共享密码 + HMAC 签名 Cookie（全站私密）
 * 2. API：记录的增删查（D1）、照片上传与读取（照片存 D1 的 BLOB）
 * 3. 鉴权：未登录时拦截所有页面与图片
 *
 * handleRequest 返回 null 表示「这个请求交回静态资源」。
 */

export interface AppEnv {
	DB: any;
	AUTH_PASSWORD: string;
	SESSION_SECRET: string;
}

interface EntryRow {
	id: number;
	entry_date: string;
	author: string;
	title: string | null;
	body: string;
	created_at: string;
}

interface PhotoRow {
	id: number;
	entry_id: number;
	sort_order: number;
}

const COOKIE_NAME = 'yaoxi_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 天
const MAX_PHOTO_BYTES = 900 * 1024; // D1 单行上限 1MB，留点余量

export async function handleRequest(request: Request, env: AppEnv): Promise<Response | null> {
	const url = new URL(request.url);
	const path = url.pathname;

	// ---------- 登录相关（未登录可访问） ----------
	if (path === '/login' && request.method === 'GET') {
		if (await isAuthed(request, env)) return redirect('/');
		return loginPage(sanitizeNext(url.searchParams.get('next') ?? '/'), url.searchParams.get('e'));
	}

	if (path === '/api/login' && request.method === 'POST') {
		return handleLogin(request, env);
	}

	if (path === '/api/logout' && request.method === 'POST') {
		return redirect('/login', {
			'Set-Cookie': `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
		});
	}

	const authed = await isAuthed(request, env);

	// ---------- API ----------
	if (path.startsWith('/api/')) {
		if (!authed) return json({ error: 'unauthorized' }, 401);

		if (path === '/api/entries' && request.method === 'GET') {
			return listEntries(env, url);
		}
		if (path === '/api/entries' && request.method === 'POST') {
			return createEntry(request, env);
		}
		const match = path.match(/^\/api\/entries\/(\d+)$/);
		if (match && request.method === 'DELETE') {
			return deleteEntry(env, Number(match[1]));
		}
		if (path === '/api/upload' && request.method === 'POST') {
			return handleUpload(request, env);
		}
		return json({ error: 'not found' }, 404);
	}

	// ---------- 私有图片 ----------
	if (path.startsWith('/media/')) {
		if (!authed) return redirect(`/login?next=${encodeURIComponent(path)}`);
		const id = Number(path.slice('/media/'.length));
		if (!Number.isInteger(id) || id <= 0) return new Response('Not found', { status: 404 });
		return serveMedia(env, id);
	}

	// ---------- 静态页面（必须登录） ----------
	if (!authed) {
		return redirect(`/login?next=${encodeURIComponent(path + url.search)}`);
	}

	return null;
}

// ---------- 会话 ----------

function redirect(location: string, extra: Record<string, string> = {}): Response {
	return new Response(null, { status: 302, headers: { Location: location, ...extra } });
}

function json(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': 'no-store',
		},
	});
}

async function hmacHex(secret: string, data: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
	return Array.from(new Uint8Array(sig))
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
}

function timingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let out = 0;
	for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return out === 0;
}

async function createSession(env: AppEnv): Promise<string> {
	const exp = Date.now() + SESSION_TTL_MS;
	const sig = await hmacHex(env.SESSION_SECRET, String(exp));
	return `${exp}.${sig}`;
}

async function verifySession(token: string | undefined, env: AppEnv): Promise<boolean> {
	if (!token || !env.SESSION_SECRET) return false;
	const dot = token.indexOf('.');
	if (dot < 1) return false;
	const expStr = token.slice(0, dot);
	const sig = token.slice(dot + 1);
	const exp = Number(expStr);
	if (!Number.isFinite(exp) || exp < Date.now()) return false;
	const expected = await hmacHex(env.SESSION_SECRET, expStr);
	return timingSafeEqual(sig, expected);
}

function getCookie(request: Request, name: string): string | undefined {
	const header = request.headers.get('Cookie');
	if (!header) return undefined;
	for (const part of header.split(';')) {
		const eq = part.indexOf('=');
		if (eq === -1) continue;
		if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
	}
	return undefined;
}

async function isAuthed(request: Request, env: AppEnv): Promise<boolean> {
	return verifySession(getCookie(request, COOKIE_NAME), env);
}

async function constantTimeStringEqual(a: string, b: string): Promise<boolean> {
	const enc = new TextEncoder();
	const [da, db] = await Promise.all([
		crypto.subtle.digest('SHA-256', enc.encode(a)),
		crypto.subtle.digest('SHA-256', enc.encode(b)),
	]);
	const ua = new Uint8Array(da);
	const ub = new Uint8Array(db);
	let out = 0;
	for (let i = 0; i < ua.length; i++) out |= ua[i] ^ ub[i];
	return out === 0;
}

function sanitizeNext(next: string): string {
	return next.startsWith('/') && !next.startsWith('//') && next !== '/login' ? next : '/';
}

function escapeHtml(s: string): string {
	const map: Record<string, string> = {
		'&': '&amp;',
		'<': '&lt;',
		'>': '&gt;',
		'"': '&quot;',
		"'": '&#39;',
	};
	return s.replace(/[&<>"']/g, (c) => map[c]);
}

// ---------- 登录 ----------

async function handleLogin(request: Request, env: AppEnv): Promise<Response> {
	const form = await request.formData();
	const password = String(form.get('password') ?? '');
	const next = sanitizeNext(String(form.get('next') ?? '/'));

	if (!env.AUTH_PASSWORD || !env.SESSION_SECRET) {
		return loginPage(next, '服务器尚未配置登录密码（AUTH_PASSWORD / SESSION_SECRET），请先在 Cloudflare 控制台设置。', 500);
	}

	if (!(await constantTimeStringEqual(password, env.AUTH_PASSWORD))) {
		return redirect(`/login?e=1&next=${encodeURIComponent(next)}`);
	}

	const token = await createSession(env);
	const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
	return redirect(next, {
		'Set-Cookie': `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(
			SESSION_TTL_MS / 1000
		)}${secure}`,
	});
}

function loginPage(next: string, error?: string | null, status = 200): Response {
	const msg = error === '1' ? '密码不正确，请重试。' : error || '';
	const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>登录 · 瑶席</title>
<style>
	body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: linear-gradient(rgba(229,233,240,.5), #fff) no-repeat; background-size: 100% 600px; font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif; color: #222935; }
	form { width: min(340px, calc(100% - 2em)); background: #fff; border-radius: 12px; box-shadow: 0 8px 24px rgba(96,115,159,.18); padding: 2em; }
	h1 { margin: 0 0 .3em; font-size: 1.3em; }
	p.sub { margin: 0 0 1.4em; color: #60739f; font-size: .9em; }
	input[type=password] { width: 100%; box-sizing: border-box; padding: .7em .9em; font-size: 1em; border: 1px solid #e5e9f0; border-radius: 8px; }
	button { margin-top: 1em; width: 100%; padding: .75em; border: 0; border-radius: 8px; background: #2563eb; color: #fff; font-size: 1em; cursor: pointer; }
	button:hover { background: #1e40af; }
	.error { color: #dc2626; font-size: .9em; margin: .8em 0 0; }
	.foot { margin: 1.2em 0 0; color: #a3b0c7; font-size: .78em; text-align: center; }
</style>
</head>
<body>
<form method="post" action="/api/login">
	<h1>瑶席</h1>
	<p class="sub">私人空间，请输入访问密码。</p>
	<input type="hidden" name="next" value="${escapeHtml(next)}" />
	<input type="password" name="password" placeholder="密码" autocomplete="current-password" required autofocus />
	${msg ? `<p class="error">${escapeHtml(msg)}</p>` : ''}
	<button type="submit">进入</button>
	<p class="foot">仅限两个人使用</p>
</form>
</body>
</html>`;
	return new Response(html, {
		status,
		headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
	});
}

// ---------- 记录 ----------

async function listEntries(env: AppEnv, url: URL): Promise<Response> {
	const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 50), 1), 100);
	const offset = Math.max(Number(url.searchParams.get('offset') ?? 0), 0);

	const { results: entries } = await env.DB.prepare(
		`SELECT id, entry_date, author, title, body, created_at
		 FROM entries
		 ORDER BY entry_date DESC, id DESC
		 LIMIT ? OFFSET ?`
	)
		.bind(limit, offset)
		.all<EntryRow>();

	const ids = entries.map((e) => e.id);
	let photos: PhotoRow[] = [];
	if (ids.length > 0) {
		const placeholders = ids.map(() => '?').join(',');
		const { results } = await env.DB.prepare(
			`SELECT id, entry_id, sort_order
			 FROM photos
			 WHERE entry_id IN (${placeholders})
			 ORDER BY sort_order, id`
		)
			.bind(...ids)
			.all<PhotoRow>();
		photos = results;
	}

	const byEntry = new Map<number, number[]>();
	for (const p of photos) {
		const list = byEntry.get(p.entry_id) ?? [];
		list.push(p.id);
		byEntry.set(p.entry_id, list);
	}

	return json({
		entries: entries.map((e) => ({ ...e, photos: byEntry.get(e.id) ?? [] })),
	});
}

async function createEntry(request: Request, env: AppEnv): Promise<Response> {
	let data: any;
	try {
		data = await request.json();
	} catch {
		return json({ error: '请求格式不正确' }, 400);
	}

	const entryDate = String(data.entry_date ?? '');
	const author = String(data.author ?? '我').slice(0, 20);
	const title = data.title ? String(data.title).slice(0, 200) : null;
	const body = String(data.body ?? '').trim();
	const photos: number[] = Array.isArray(data.photos)
		? data.photos.filter((id: unknown) => Number.isInteger(id) && Number(id) > 0)
		: [];

	if (!/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) return json({ error: '日期格式应为 YYYY-MM-DD' }, 400);
	if (!body && photos.length === 0) return json({ error: '写点内容或传张照片吧' }, 400);
	if (photos.length > 20) return json({ error: '一条记录最多 20 张照片' }, 400);

	const result = await env.DB.prepare(
		`INSERT INTO entries (entry_date, author, title, body) VALUES (?, ?, ?, ?)`
	)
		.bind(entryDate, author, title, body)
		.run();
	const entryId = Number(result.meta.last_row_id);

	if (photos.length > 0) {
		const stmts = photos.map((photoId, index) =>
			env.DB.prepare(
				`UPDATE photos SET entry_id = ?, sort_order = ? WHERE id = ? AND entry_id IS NULL`
			).bind(entryId, index, photoId)
		);
		await env.DB.batch(stmts);
	}

	return json({ id: entryId }, 201);
}

async function deleteEntry(env: AppEnv, id: number): Promise<Response> {
	await env.DB.batch([
		env.DB.prepare(`DELETE FROM photos WHERE entry_id = ?`).bind(id),
		env.DB.prepare(`DELETE FROM entries WHERE id = ?`).bind(id),
	]);

	return json({ ok: true });
}

// ---------- 照片 ----------

async function handleUpload(request: Request, env: AppEnv): Promise<Response> {
	const form = await request.formData();
	const file = form.get('file');
	if (!(file instanceof File)) return json({ error: '缺少文件' }, 400);
	if (!file.type.startsWith('image/')) return json({ error: '只支持图片' }, 400);
	if (file.size > MAX_PHOTO_BYTES) {
		return json({ error: '照片压缩后仍超过 900KB，请换一张或调低画质再试' }, 400);
	}

	const buffer = await file.arrayBuffer();
	const result = await env.DB.prepare(
		`INSERT INTO photos (entry_id, mime_type, data) VALUES (NULL, ?, ?)`
	)
		.bind(file.type, buffer)
		.run();

	return json({ id: Number(result.meta.last_row_id) });
}

// D1 在不同运行环境里可能把 BLOB 返回成 ArrayBuffer、TypedArray 或数字数组，统一转成字节。
function toBytes(data: unknown): Uint8Array {
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	if (ArrayBuffer.isView(data)) {
		return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	}
	if (Array.isArray(data)) return new Uint8Array(data as number[]);
	return new Uint8Array(0);
}

async function serveMedia(env: AppEnv, id: number): Promise<Response> {
	const row = await env.DB.prepare(`SELECT mime_type, data FROM photos WHERE id = ?`)
		.bind(id)
		.first<{ mime_type: string; data: ArrayBuffer }>();

	if (!row) return new Response('Not found', { status: 404 });

	return new Response(toBytes(row.data), {
		headers: {
			'Content-Type': row.mime_type,
			'Cache-Control': 'private, max-age=31536000, immutable',
		},
	});
}