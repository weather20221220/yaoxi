/**
 * Cloudflare Pages Functions 中间件
 *
 * 所有请求先经过登录 / API / 私有图片逻辑（和 Worker 共用 worker/app.ts）；
 * handleRequest 返回 null 时，交给 Pages 返回静态资源。
 *
 * 部署方式：Cloudflare Pages 连接 GitHub 仓库，构建命令 npm run build，输出目录 dist。
 * Bindings：D1 变量名 DB → yaoxi-db；环境变量 AUTH_PASSWORD、SESSION_SECRET。
 */

import { handleRequest } from '../worker/app';

interface PagesContext {
	request: Request;
	env: { DB: any; AUTH_PASSWORD: string; SESSION_SECRET: string };
	next: () => Promise<Response>;
}

export async function onRequest(context: PagesContext): Promise<Response> {
	const handled = await handleRequest(context.request, context.env);
	return handled ?? context.next();
}