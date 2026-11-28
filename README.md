# 瑶席

用 [Astro](https://astro.build) 搭建的静态站点：文章 + 相册，双人协作维护，零成本托管在 Cloudflare。

线上地址：<https://yaoxi.571943132.workers.dev>

## 本地运行

```bash
npm install      # 第一次需要
npm run dev      # 打开 http://localhost:4321
npm run build    # 生成静态文件到 dist/
npm run preview  # 本地预览构建结果
```

## 日常操作

| 想做什么 | 改哪里 |
| --- | --- |
| 写新文章 | 在 `src/content/blog/` 新建 `.md` 文件 |
| 加照片 | 把图片放进 `src/assets/gallery/`，文件名决定排序 |
| 改站名、描述 | `src/consts.ts` |
| 改导航栏 | `src/components/Header.astro` |
| 改「关于」页 | `src/pages/about.astro` |
| 改域名 | `astro.config.mjs` 里的 `site` |
| 换网站图标 | 替换 `public/favicon.svg` |

### 文章格式

`src/content/blog/` 下新建文件，例如 `my-trip.md`，网址就是 `/blog/my-trip/`：

```markdown
---
title: '文章标题'
description: '一句话摘要'
pubDate: '2026-11-28'
heroImage: '../../assets/blog-placeholder-1.jpg'   # 可选封面
---

正文用 Markdown 写。
```

`title`、`description`、`pubDate` 三项必填，缺了会构建失败。

> 详细说明见站内那篇《怎么写一篇文章》。

## 部署到 Cloudflare Pages（免费）

1. 把项目推到 GitHub（见下一节）。
2. 打开 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**。
3. 选择你的仓库，构建配置填：

   | 配置项 | 值 |
   | --- | --- |
   | Framework preset | `Astro` |
   | Build command | `npm run build` |
   | Build output directory | `dist` |

4. 在 **Environment variables** 里加一条 `NODE_VERSION` = `24`（Astro 7 需要 Node 22+，临时也兼容 `22`）。
5. **Save and Deploy**，一两分钟后拿到 `https://<项目名>.pages.dev`。

之后每次 `git push`，Cloudflare 都会自动重新构建部署。

## 代码仓库

远程仓库已经配置好：<https://github.com/weather20221220/yaoxi>

以后改完内容只需要：

```bash
git add .
git commit -m "更新内容"
git push
```

## 两个人一起编辑

1. 仓库页面 → **Settings** → **Collaborators** → **Add people**，输入对方的 GitHub 用户名。
2. 对方接受邀请后，就能直接修改文件并提交。
3. 每次提交都会触发 Cloudflare 自动部署，约一分钟上线。

不想让对方碰命令行的话，可以在 GitHub 网页上直接编辑 Markdown 文件，效果一样。

## 网页后台（Decap CMS）

配置好之后访问 `https://yaoxi.571943132.workers.dev/admin/`，用 GitHub 账号登录，就能在网页表单里写文章、传图片。

需要一次性配置登录中转，分三步：

### 1. 创建 GitHub OAuth App

打开 <https://github.com/settings/developers> → **OAuth Apps** → **New OAuth App**：

| 字段 | 值 |
| --- | --- |
| Application name | `yaoxi-cms` |
| Homepage URL | `https://yaoxi.571943132.workers.dev` |
| Authorization callback URL | `https://yaoxi-oauth.571943132.workers.dev/callback` |

点 **Register application**，记下 **Client ID**，再点 **Generate a new client secret** 生成密钥（只显示一次，马上复制）。

### 2. 部署登录中转 Worker

1. Cloudflare 控制台 → **Workers & Pages** → **Create** → **Worker**，名字填 `yaoxi-oauth`
2. 把 `oauth-worker/worker.js` 的全部内容粘贴进去，**Deploy**
3. 进这个 Worker 的 **Settings** → **Variables and Secrets**，添加两个：

   | 名称 | 值 | 类型 |
   | --- | --- | --- |
   | `GITHUB_CLIENT_ID` | 上一步的 Client ID | Text |
   | `GITHUB_CLIENT_SECRET` | 上一步的 Client Secret | Secret |

4. 再 **Deploy** 一次让变量生效

### 3. 登录使用

打开 `https://yaoxi.571943132.workers.dev/admin/`，点 **Login with GitHub** 授权即可。

第二个人要能登录，必须先在仓库 **Settings → Collaborators** 里被邀请并接受邀请。

上传的图片会存到 `public/uploads/`，正文里自动插入 `/uploads/xxx.jpg`。

## 免费额度说明

- Cloudflare Pages：静态请求和带宽不限量，每月 500 次构建（个人站足够）
- GitHub：公开仓库免费，协作者不限人数
- 域名：可以一直用 `*.pages.dev` 免费二级域名；想绑自己的域名需另外购买

## 技术栈

Astro 7 · TypeScript · Markdown 内容集合 · `@astrojs/sitemap` · `@astrojs/rss`