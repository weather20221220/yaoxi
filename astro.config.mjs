// @ts-check

import mdx from '@astrojs/mdx';
import sitemap from '@astrojs/sitemap';
import { defineConfig } from 'astro/config';

// https://astro.build/config
export default defineConfig({
	// 线上的实际地址，改了自定义域名后记得同步修改
	site: 'https://yaoxi.571943132.workers.dev',
	integrations: [mdx(), sitemap()],
});
