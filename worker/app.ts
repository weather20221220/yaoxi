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
	category: string;
	title: string | null;
	body: string;
	created_at: string;
}

interface PhotoRow {
	id: number;
	entry_id: number;
	sort_order: number;
}

interface GalleryPhotoRow {
	id: number;
	entry_id: number;
	entry_date: string;
	author: string;
	title: string | null;
}

const COOKIE_NAME = 'yaoxi_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 天
const MAX_PHOTO_BYTES = 900 * 1024; // D1 单行上限 1MB，留点余量
const LOGIN_BG_PATH = '/login-bg.jpg'; // 登录页背景，放在 public/ 下，未登录也放行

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
		if (path === '/api/photos' && request.method === 'GET') {
			return listPhotos(env);
		}
		const match = path.match(/^\/api\/entries\/(\d+)$/);
		if (match && request.method === 'DELETE') {
			return deleteEntry(env, Number(match[1]));
		}
		if (path === '/api/upload' && request.method === 'POST') {
			return handleUpload(request, env);
		}
		if (path === '/api/password' && request.method === 'POST') {
			return changePassword(request, env);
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

	// ---------- 登录页背景图（未登录也要能加载） ----------
	if (path === LOGIN_BG_PATH) return null;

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

// ---------- 密码 ----------

// 存在 D1 auth_config 表里的格式：pbkdf2$迭代次数$盐(base64)$哈希(base64)
// 迭代次数不能调太高：Cloudflare 免费版单次请求 CPU 上限 10ms，本地实测 120k 次要 ~85ms。
const PBKDF2_ITERATIONS = 5_000;
const PASSWORD_MIN = 4;
const PASSWORD_MAX = 64;

function bytesToB64(bytes: Uint8Array): string {
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s);
}

function b64ToBytes(b64: string): Uint8Array {
	const s = atob(b64);
	const out = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
	return out;
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
	const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
		'deriveBits',
	]);
	const bits = await crypto.subtle.deriveBits(
		{ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
		key,
		256
	);
	return new Uint8Array(bits);
}

async function hashPassword(password: string): Promise<string> {
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
	return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToB64(salt)}$${bytesToB64(hash)}`;
}

async function verifyPasswordHash(stored: string, password: string): Promise<boolean> {
	const parts = stored.split('$');
	if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
	const iterations = Number(parts[1]);
	if (!Number.isInteger(iterations) || iterations < 1000) return false;
	let salt: Uint8Array;
	let expected: Uint8Array;
	try {
		salt = b64ToBytes(parts[2]);
		expected = b64ToBytes(parts[3]);
	} catch {
		return false;
	}
	const actual = await pbkdf2(password, salt, iterations);
	let diff = actual.length ^ expected.length;
	for (let i = 0; i < expected.length; i++) diff |= (actual[i] ?? 0) ^ expected[i];
	return diff === 0;
}

// 优先用 D1 里的密码；没有记录时退回环境变量 AUTH_PASSWORD
async function getStoredPasswordHash(env: AppEnv): Promise<string | null> {
	try {
		const row = await env.DB.prepare('SELECT password_hash FROM auth_config WHERE id = 1').first();
		return row?.password_hash ? String(row.password_hash) : null;
	} catch {
		return null;
	}
}

async function checkPassword(env: AppEnv, password: string): Promise<boolean> {
	const stored = await getStoredPasswordHash(env);
	if (stored) return verifyPasswordHash(stored, password);
	if (!env.AUTH_PASSWORD) return false;
	return constantTimeStringEqual(password, env.AUTH_PASSWORD);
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

	if (!env.SESSION_SECRET) {
		return loginPage(next, '服务器尚未配置登录会话密钥（SESSION_SECRET），请先在 Cloudflare 控制台设置。', 500);
	}

	if (!(await checkPassword(env, password))) {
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

// 修改密码：需要已登录，并再输一次当前密码
async function changePassword(request: Request, env: AppEnv): Promise<Response> {
	let data: any;
	try {
		data = await request.json();
	} catch {
		return json({ error: '请求格式不正确' }, 400);
	}

	const current = String(data?.current ?? '');
	const next = String(data?.next ?? '');

	if (!(await checkPassword(env, current))) {
		return json({ error: '当前密码不正确' }, 403);
	}
	if (next.length < PASSWORD_MIN || next.length > PASSWORD_MAX) {
		return json({ error: `新密码长度需在 ${PASSWORD_MIN}–${PASSWORD_MAX} 位之间` }, 400);
	}
	if (next === current) {
		return json({ error: '新密码不能和当前密码一样' }, 400);
	}

	const hash = await hashPassword(next);
	await env.DB.prepare(
		`INSERT INTO auth_config (id, password_hash, updated_at) VALUES (1, ?, datetime('now'))
		 ON CONFLICT(id) DO UPDATE SET password_hash = excluded.password_hash, updated_at = excluded.updated_at`
	)
		.bind(hash)
		.run();

	return json({ ok: true });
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
	body { margin: 0; min-height: 100vh; box-sizing: border-box; padding: 1.25em; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; background: linear-gradient(rgba(18,22,30,.18), rgba(18,22,30,.42)), url('${LOGIN_BG_PATH}') center center / cover no-repeat #FDF7F8; font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif; color: #2B2426; }
	form { flex: none; width: min(340px, 100%); box-sizing: border-box; background: rgba(255,255,255,.94); -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px); border-radius: 12px; box-shadow: 0 12px 32px rgba(20,18,20,.26); padding: 1.8em; }
	h1 { margin: 0 0 .3em; font-size: 1.4em; font-family: 'Songti SC', 'STSong', 'Noto Serif CJK SC', 'Source Han Serif SC', 'SimSun', serif; font-weight: 700; letter-spacing: .1em; }
	p.sub { margin: 0 0 1.4em; color: #8A7B80; font-size: .9em; }
	input[type=password], input[type=text] { width: 100%; box-sizing: border-box; padding: .7em .9em; font-size: 1em; border: 1px solid #EEDFE3; border-radius: 6px; background: #fff; font-family: inherit; }
	input[type=password]:focus, input[type=text]:focus { outline: none; border-color: rgba(199,91,115,.55); box-shadow: 0 0 0 3px rgba(199,91,115,.10); }
	.pwd { position: relative; display: block; }
	.pwd input[type=password], .pwd input[type=text] { padding-right: 2.8em; }
	.eye { position: absolute; right: .3em; top: 50%; transform: translateY(-50%); width: auto; height: auto; margin: 0; display: flex; align-items: center; justify-content: center; border: 0; border-radius: 0; background: none; padding: .4em; line-height: 0; color: #8A7B80; cursor: pointer; }
	.eye:hover { color: #2B2426; }
	.eye svg { width: 20px; height: 20px; }
	.eye .eye-off, .eye.on .eye-open { display: none; }
	.eye.on .eye-off { display: block; }
	button { margin-top: 1em; width: 100%; padding: .75em; border: 0; border-radius: 6px; background: #a8435a; color: #fff; font-size: 1em; letter-spacing: .12em; cursor: pointer; transition: background .2s ease; }
	button:hover { background: #8c3348; }
	.error { color: #b23e58; font-size: .9em; margin: .8em 0 0; }
	.foot { margin: 1.2em 0 0; color: #b0a3a7; font-size: .78em; text-align: center; }
</style>
</head>
<body>
<form method="post" action="/api/login">
	<h1>瑶席</h1>
	<p class="sub">私人空间，请输入访问密码。</p>
	<input type="hidden" name="next" value="${escapeHtml(next)}" />
	<span class="pwd">
		<input type="password" name="password" id="password" placeholder="密码" autocomplete="current-password" required autofocus />
		<button type="button" class="eye" data-eye="password" aria-label="显示密码">
			<svg class="eye-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" /><circle cx="12" cy="12" r="3" /></svg>
			<svg class="eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" /><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" /><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" /><line x1="1" y1="1" x2="23" y2="23" /></svg>
		</button>
	</span>
	${msg ? `<p class="error">${escapeHtml(msg)}</p>` : ''}
	<button type="submit">进入</button>
	<p class="foot">仅限两个人使用</p>
</form>
<script>
document.querySelectorAll('.eye').forEach(function (btn) {
	btn.addEventListener('click', function () {
		var input = document.getElementById(btn.dataset.eye);
		if (!input) return;
		var show = input.type === 'password';
		input.type = show ? 'text' : 'password';
		btn.classList.toggle('on', show);
		btn.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
		input.focus();
	});
});
</script>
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
	const rawCategory = url.searchParams.get('category');
	const category = rawCategory === 'diary' || rawCategory === 'checkup' ? rawCategory : null;
	const where = category ? 'WHERE category = ?' : '';
	const params = category ? [category, limit, offset] : [limit, offset];

	const { results: entries } = await env.DB.prepare(
		`SELECT id, entry_date, author, category, title, body, created_at
		 FROM entries
		 ${where}
		 ORDER BY entry_date DESC, id DESC
		 LIMIT ? OFFSET ?`
	)
		.bind(...params)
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

// 相册：只汇总已经挂在记录上的照片，按记录日期倒序。
async function listPhotos(env: AppEnv): Promise<Response> {
	const { results } = await env.DB.prepare(
		`SELECT p.id, p.entry_id, e.entry_date, e.author, e.title
		 FROM photos p
		 JOIN entries e ON e.id = p.entry_id
		 ORDER BY e.entry_date DESC, e.id DESC, p.sort_order ASC, p.id ASC`
	).all<GalleryPhotoRow>();

	return json({ photos: results });
}

async function createEntry(request: Request, env: AppEnv): Promise<Response> {
	let data: any;
	try {
		data = await request.json();
	} catch {
		return json({ error: '请求格式不正确' }, 400);
	}

	const entryDate = String(data.entry_date ?? '');
	const author = String(data.author ?? '瑶瑶').slice(0, 20);
	const category = data.category === 'checkup' ? 'checkup' : 'diary';
	const title = data.title ? String(data.title).slice(0, 200) : null;
	const body = String(data.body ?? '').trim();
	const photos: number[] = Array.isArray(data.photos)
		? data.photos.filter((id: unknown) => Number.isInteger(id) && Number(id) > 0)
		: [];

	if (!/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) return json({ error: '日期格式应为 YYYY-MM-DD' }, 400);
	if (!body && photos.length === 0) return json({ error: '写点内容或传张照片吧' }, 400);
	if (photos.length > 20) return json({ error: '一条记录最多 20 张照片' }, 400);

	const result = await env.DB.prepare(
		`INSERT INTO entries (entry_date, author, category, title, body) VALUES (?, ?, ?, ?, ?)`
	)
		.bind(entryDate, author, category, title, body)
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