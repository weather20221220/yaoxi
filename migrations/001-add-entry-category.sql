-- 已有数据库升级：给记录增加分类（日记 / 体检）
-- 新装数据库直接用 schema.sql 即可，不需要执行本文件。
-- 执行一次：
--   npx wrangler d1 execute yaoxi-db --remote --file=./migrations/001-add-entry-category.sql

ALTER TABLE entries ADD COLUMN category TEXT NOT NULL DEFAULT 'diary';
CREATE INDEX IF NOT EXISTS idx_entries_category ON entries(category, entry_date DESC);