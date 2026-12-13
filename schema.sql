-- 瑶席 D1 数据库结构
-- 在 Cloudflare 控制台 D1 的 SQL 控制台里执行一次，或：
--   npx wrangler d1 execute yaoxi-db --remote --file=./schema.sql
--
-- 照片以 BLOB 形式直接存在 photos 表里，不依赖 R2。
-- 上传时照片会先在浏览器里压缩（长边 1280、WebP），单张控制在 900KB 以内。

CREATE TABLE IF NOT EXISTS entries (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	entry_date TEXT NOT NULL,
	author TEXT NOT NULL DEFAULT '我',
	category TEXT NOT NULL DEFAULT 'diary',
	title TEXT,
	body TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS photos (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	entry_id INTEGER,
	mime_type TEXT NOT NULL,
	data BLOB NOT NULL,
	sort_order INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_entries_date ON entries(entry_date DESC);
CREATE INDEX IF NOT EXISTS idx_entries_category ON entries(category, entry_date DESC);
CREATE INDEX IF NOT EXISTS idx_photos_entry ON photos(entry_id);

-- 登录密码（只有一行）。存 PBKDF2 哈希，不存明文。
-- 没有这一行时，登录会退回使用 Cloudflare 里的 AUTH_PASSWORD 密钥。
CREATE TABLE IF NOT EXISTS auth_config (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	password_hash TEXT NOT NULL,
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);