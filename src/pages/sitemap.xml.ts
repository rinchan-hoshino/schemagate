import type { APIRoute } from 'astro';
import { NAV_ROUTES, SITE_ORIGIN } from '../data/routes';

export const GET: APIRoute = () => {
  const lastmod = new Date().toISOString().slice(0, 10);

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${NAV_ROUTES.map(
  (r) => `  <url>
    <loc>${SITE_ORIGIN}${r.href}</loc>
    <lastmod>${lastmod}</lastmod>
  </url>`
).join('\n')}
</urlset>`;

  return new Response(xml, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
};
