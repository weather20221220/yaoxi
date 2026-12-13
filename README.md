# 瑶席

两个人的私密记录站：写日常、记体检、传照片，只有知道密码的人能打开。用 Astro 生成页面、Cloudflare Worker 负责登录和数据，零成本托管。

线上地址：<https://zsygqlwz.top>（Cloudflare Pages + 自有域名，手机流量可直接打开）

备用地址：<https://yaoxi-571943132.pages.dev>（同一个 Pages 项目，`pages.dev` 在部分移动网络下会连不上）

早期地址：<https://yaoxi.571943132.workers.dev>（同一套后端和数据库，但部分网络对 `workers.dev` 有 DNS 污染，一般不再使用）

## 怎么用

1. 打开线上地址，输入访问密码（密码存在 Cloudflare 的 `AUTH_PASSWORD` 密钥里，不在代码仓库中）。
2. 登录后进入时间线首页，点导航栏的 **记录** 写新内容：选日期、选「席席 / 瑶瑶」、写标题和正文、可一次选多张照片。
3. 发布后回到首页即可看到；每条记录右上角有删除按钮（照片会一起删除）。
4. 体检记录在导航栏的 **体检** 里单独收着，写法和记录一样，可以填医院 / 项目和检查结果，报告照片也会收进相册。
5. 登录状态保持 30 天，在 **关于** 页的「账号」区可以修改密码或退出登录。

照片会在浏览器里先压缩（长边 1280、WebP），再存进 D1 数据库，所以不需要开通 R2、也不需要绑银行卡。单张压缩后需小于 900KB；一条记录最多 20 张照片。D1 免费额度 5GB，按每张约 200KB 算能存两万多张。

## 结构

```
worker/app.ts          登录、记录 API、私有图片的核心逻辑（两个入口共用）
worker/index.ts        Worker 入口：交给 app.ts，其余返回静态页面
functions/_middleware.ts  Pages Functions 入口：同样交给 app.ts，其余交给 Pages 静态资源
schema.sql             D1 数据库结构（entries + photos）
migrations/            已有数据库的升级脚本
src/pages/index.astro  时间线首页（登录后拉取 /api/entries?category=diary）
src/pages/admin.astro  写记录页（/admin，加 ?category=checkup 即体检模式）
src/pages/checkups.astro 体检记录页（/checkups）
src/pages/gallery.astro 相册（自动汇总所有记录和体检里的照片）
public/                静态资源（旧后台已移除）
oauth-worker/          早期 Decap CMS 方案的登录中转，现已不再使用
wrangler.jsonc         Worker 配置：静态资源 + D1 绑定
```

## 数据在哪

- 文字记录：D1 数据库 `yaoxi-db` 的 `entries` 表
- 照片：同一个库的 `photos` 表（BLOB 字段）
- 登录密码 / 会话签名：Worker 的密钥 `AUTH_PASSWORD`、`SESSION_SECRET`

改密码：登录后打开 **关于** 页，在「账号」区点 **修改密码**，输入当前密码和新密码即可。退出登录也在这个区域。密码以 PBKDF2 哈希存在 D1 的 `auth_config` 表（只有一行，不存明文），改完立刻生效，两台设备都用新密码。

如果忘了密码：在 Cloudflare 控制台执行 `DELETE FROM auth_config`，登录就会退回使用 `AUTH_PASSWORD` 密钥，再按下面的方式改密钥即可。

改密钥：Cloudflare 控制台 → **Workers & Pages** → 选择正在用的项目（Pages 的 `yaoxi-571943132` 或 Worker 的 `yaoxi`）→ **Settings** → **Variables and Secrets** → 编辑 `AUTH_PASSWORD` → 保存后重新部署一次。注意两个部署是独立的，各自有一份 `AUTH_PASSWORD`；改完只影响该项目。`AUTH_PASSWORD` 只在 `auth_config` 表为空时生效。登录状态由 `SESSION_SECRET` 签名，改密码不会让已登录的设备退出。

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

想在本地验证 Pages 版本：

```bash
npm run build
npx wrangler pages dev dist --d1=DB=yaoxi-db --port 8788
```

Pages 的本地 D1 是独立的存储，第一次跑需要先建表（见 `schema.sql`）。

## 部署

### Pages（当前主站）

Pages 项目是 `yaoxi-571943132`，默认地址 <https://yaoxi-571943132.pages.dev>，并对接了自有域名 <https://zsygqlwz.top>。它和 Worker 共用同一个 D1 数据库，数据完全一致。

域名 `zsygqlwz.top` 注册在阿里云，NS 已改为 Cloudflare 的 `kehlani.ns.cloudflare.com` / `terry.ns.cloudflare.com`；Pages 的 Custom domains 里绑定根域后，Cloudflare 会自动建一条代理状态的 CNAME 指向 `yaoxi-571943132.pages.dev`。换域名只需要在 Custom domains 里加新的，DNS 和证书都由 Cloudflare 托管。

```bash
npm run build
npx wrangler pages deploy dist --project-name yaoxi-571943132 --branch main
```

已经有数据的环境在升级到「日记 / 体检」分类时，要先执行一次迁移（只需一次）：

```bash
npx wrangler d1 execute yaoxi-db --remote --file=./migrations/001-add-entry-category.sql
```

Pages 项目里需要配置一次（在 Cloudflare 控制台项目页面）：

- **Settings → Variables and Secrets**：`AUTH_PASSWORD`、`SESSION_SECRET`（环境选 Production）
- **Settings → Functions → D1 database bindings**：变量名 `DB`，选择 `yaoxi-db`

绑定或密钥改动后要重新部署一次才会生效。本项目是「直接上传」模式，推送 GitHub 不会自动更新 Pages；改完代码执行上面的命令即可。

### Worker（备用站）

推送到 `main` 分支后，Cloudflare 的 Workers Builds 会自动执行 `npm run build` + `npx wrangler deploy`；也可以手动：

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

- 所有页面（包括记录、体检、相册、图片）都经过 Worker 鉴权，未登录访问会跳转到 `/login`。
- 照片通过 `/media/<id>` 读取，同样需要登录。
- 密码由两个人共用；会话 Cookie 是 HttpOnly + SameSite=Lax，签名密钥只存在 Cloudflare。
- 仓库是公开的，但里面没有密码，也没有任何记录内容。

## 技术栈

Astro 7 · TypeScript · Cloudflare Workers · D1 · `@astrojs/sitemap` · `@astrojs/rss`