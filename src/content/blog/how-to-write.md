---
title: '怎么写一篇文章'
description: '新建、配图、发布，三步搞定。'
pubDate: '2026-11-27'
---

这篇文章留着当说明书，熟悉之后可以删掉。

## 1. 新建文章

在 `src/content/blog/` 目录下新建一个 `.md` 文件，文件名会成为网址的一部分。比如 `my-trip.md` 对应 `/blog/my-trip/`。

文件名建议用英文或拼音，不要用空格和特殊符号。

## 2. 填开头的配置

文件最上面两行 `---` 之间是 frontmatter，必须包含这三项：

```yaml
---
title: '文章标题'
description: '一句话摘要，会显示在列表和搜索结果里'
pubDate: '2026-11-28'
---
```

还可以加一项 `heroImage` 作为封面图，路径是相对于当前文件的位置：

```yaml
heroImage: '../../assets/blog-placeholder-2.jpg'
```

## 3. 写正文，然后提交

`---` 之下就是正文，用普通 Markdown 语法。

写完后提交到 GitHub，Cloudflare Pages 会自动重新构建，大约一分钟就能在线上看到。

## 插入图片

图片可以放在 `src/assets/` 下，然后在正文里这样引用（Astro 会自动压缩优化）：

```md
![说明文字](../../assets/blog-placeholder-3.jpg)
```

> 注意：正文里的相对路径是相对于当前这篇 `.md` 文件的位置。