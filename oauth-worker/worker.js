// Cloudflare Worker：给 Decap CMS 做 GitHub 登录中转
//
// 部署步骤：
// 1. Cloudflare 控制台 → Compute → Workers & Pages → Create → Worker，名字填 yaoxi-oauth
// 2. 把本文件全部内容粘贴进去，Deploy
// 3. 在 Worker 的 Settings → Variables and Secrets 添加两个环境变量：
//      GITHUB_CLIENT_ID     = 你的 OAuth App Client ID
//      GITHUB_CLIENT_SECRET = 你的 OAuth App Client Secret（类型选 Secret）
// 4. 重新 Deploy 一次让变量生效

export default {
	async fetch(request, env) {
		const url = new URL(request.url);

		// 第一步：把用户送到 GitHub 授权页
		if (url.pathname === '/auth') {
			const authUrl = new URL('https://github.com/login/oauth/authorize');
			authUrl.searchParams.set('client_id', env.GITHUB_CLIENT_ID);
			authUrl.searchParams.set('redirect_uri', `${url.origin}/callback`);
			authUrl.searchParams.set('scope', 'repo,user');
			return Response.redirect(authUrl.toString(), 302);
		}

		// 第二步：GitHub 回调，用 code 换 token，再交回 CMS 窗口
		if (url.pathname === '/callback') {
			const code = url.searchParams.get('code');
			if (!code) {
				return new Response('缺少授权码 code', { status: 400 });
			}

			const res = await fetch('https://github.com/login/oauth/access_token', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Accept: 'application/json',
					'User-Agent': 'yaoxi-cms-oauth',
				},
				body: JSON.stringify({
					client_id: env.GITHUB_CLIENT_ID,
					client_secret: env.GITHUB_CLIENT_SECRET,
					code,
				}),
			});

			const data = await res.json();
			if (!data.access_token) {
				return new Response(`换取 token 失败：${JSON.stringify(data)}`, { status: 500 });
			}

			const message = `authorization:github:success:${JSON.stringify({
				token: data.access_token,
				provider: 'github',
			})}`;

			const html = `<!doctype html>
<html><body><script>
(function () {
	function receiveMessage(e) {
		window.opener.postMessage(${JSON.stringify(message)}, e.origin);
		window.removeEventListener('message', receiveMessage, false);
	}
	window.addEventListener('message', receiveMessage, false);
	window.opener.postMessage('authorizing:github', '*');
})();
</script></body></html>`;

			return new Response(html, {
				headers: { 'Content-Type': 'text/html; charset=utf-8' },
			});
		}

		return new Response('Not found', { status: 404 });
	},
};