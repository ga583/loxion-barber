import { handleApi } from './api.js';
import { renderHome, renderStatus, renderPrivacy, renderNotFound } from './render.js';
import { getSettings } from './util.js';

export const CSP = [
  "default-src 'self'", "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com", "font-src https://fonts.gstatic.com",
  "img-src 'self' blob: data: https://images.unsplash.com", "connect-src 'self'",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

const html = (body, status = 200, extra = {}) => new Response(body, {
  status,
  headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache',
    'content-security-policy': CSP, 'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin', ...extra,
  },
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (p.startsWith('/api/')) return handleApi(request, env, url);

    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });

    let m;
    if ((m = p.match(/^\/media\/([a-f0-9]{32}(?:-s)?)$/))) {
      const { value, metadata } = await env.MEDIA.getWithMetadata(m[1], { type: 'arrayBuffer', cacheTtl: 86400 });
      if (!value) return new Response('Not found', { status: 404 });
      return new Response(value, { headers: {
        'content-type': metadata?.type || 'application/octet-stream',
        'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff',
      } });
    }

    try {
      if (p === '/') return html(await renderHome(env.DB, url));
      if (p === '/privacy') return html(renderPrivacy(await getSettings(env.DB)));
      if ((m = p.match(/^\/booking\/([a-f0-9]{32})$/))) {
        const page = await renderStatus(env.DB, m[1]);
        if (page) return html(page, 200, { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' });
      }
      if (p === '/robots.txt') {
        const s = await getSettings(env.DB);
        return new Response(s.allow_indexing === '1' ? 'User-agent: *\nDisallow: /admin\nDisallow: /booking/\n' : 'User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain' } });
      }
      return html(renderNotFound(), 404);
    } catch (e) {
      console.error(e);
      return new Response('The website is having a problem right now. Please try again shortly.', { status: 500 });
    }
  },
};
