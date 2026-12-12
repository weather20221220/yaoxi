# 瑶席

两个人的私密记录站：写文字、传照片，只有知道密码的人能打开。用 Astro 生成页面、Cloudflare Worker 负责登录和数据，零成本托管。

线上地址：<https://yaoxi.571943132.workers.dev>

## 怎么用

1. 打开线上地址，输入访问密码（密码存在 Cloudflare 的 `AUTH_PASSWORD` 密钥里，不在代码仓库中）。
2. 登录后进入时间线首页，点导航栏的 **记录** 写新内容：选日期、选「我 / 对象」、写正文、可一次选多张照片。
3. 发布后回到首页即可看到；每条记录右上角有删除按钮（照片会一起删除）。
4. 登录状态保持 30 天，点「记录」页右上角的「退出登录」可以退出。

照片会在浏览器里先压缩（长边 1280、WebP），再存进 D1 数据库，所以不需要开通 R2、也不需要绑银行卡。单张压缩后需小于 900KB；一条记录最多 20 张照片。D1 免费额度 5GB，按每张约 200KB 算能存两万多张。

## 结构

```
worker/index.ts        Cloudflare Worker：登录、记录 API、私有图片
schema.sql             D1 数据库结构（entries + photos）
src/pages/index.astro  时间线首页（登录后拉取 /api/entries）
src/pages/admin.astro  写记录页（/admin）
src/pages/blog/        原有文章（Markdown 内容集合）
src/pages/gallery.astro 相册（src/assets/gallery 里的图片）
public/                静态资源（旧后台已移除）
oauth-worker/          早期 Decap CMS 方案的登录中转，现已不再使用
wrangler.jsonc         Worker 配置：静态资源 + D1 绑定
```

## 数据在哪

- 文字记录：D1 数据库 `yaoxi-db` 的 `entries` 表
- 照片：同一个库的 `photos` 表（BLOB 字段）
- 登录密码 / 会话签名：Worker 的密钥 `AUTH_PASSWORD`、`SESSION_SECRET`

改密码：Cloudflare 控制台 → **Workers & Pages** → `yaoxi` → **Settings** → **Variables and Secrets** → 编辑 `AUTH_PASSWORD` → 保存后重新部署一次。改完所有人的登录状态不受影响，但新登录要用新密码。

## 本地开发

```bash
npm install
npm run build                    # 生成 dist/
npx wrangler dev                 # 本地跑 Worker + 页面，默认 http://localhost:8787
```

本地运行 Worker 需要一个 `.dev.vars`（已被 git 忽略）：

```
AUTH_PASSWORD=本地测试密码
SESSION_SECRET=随便一串长随机字符
```

首次本地运行还要初始化本地 D1：

```bash
npx wrangler d1 execute yaoxi-db --local --file=./schema.sql
```

只改页面样式时，用 `npm run dev`（Astro 开发服务器）即可；它不带登录和 API，适合调静态页面。

## 部署

推送到 `main` 分支后，Cloudflare 的 Workers Builds 会自动执行 `npm run build` + `npx wrangler deploy`。

需要手动部署时：

```bash
npm run build
npx wrangler deploy
```

首次部署新环境时还需要：

```bash
npx wrangler d1 create yaoxi-db          # 把返回的 database_id 填进 wrangler.jsonc
npx wrangler d1 execute yaoxi-db --remote --file=./schema.sql
npx wrangler secret put AUTH_PASSWORD
npx wrangler secret put SESSION_SECRET
```

## 隐私说明

- 所有页面（包括文章、相册、图片）都经过 Worker 鉴权，未登录访问会跳转到 `/login`。
- 照片通过 `/media/<id>` 读取，同样需要登录。
- 密码由两个人共用；会话 Cookie 是 HttpOnly + SameSite=Lax，签名密钥只存在 Cloudflare。
- 仓库是公开的，但里面没有密码，也没有任何记录内容。

## 技术栈

Astro 7 · TypeScript · Cloudflare Workers · D1 · `@astrojs/sitemap` · `@astrojs/rss`