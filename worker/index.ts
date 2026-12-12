/**
 * 瑶席后端 Worker 入口
 *
 * 登录 / API / 私有图片交给 app.ts，其余返回 Astro 构建的静态页面。
 * Cloudflare Pages 版本见 functions/_middleware.ts，两者共用同一套逻辑。
 */

import { handleRequest } from './app';

interface Env {
	ASSETS: { fetch(request: Request): Promise<Response> };
	DB: any;
	AUTH_PASSWORD: string;
	SESSION_SECRET: string;
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const handled = await handleRequest(request, env);
		return handled ?? env.ASSETS.fetch(request);
	},
};