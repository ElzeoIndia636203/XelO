import { onRequestPost as handleContactPost } from '../functions/api/contact';

interface AssetsEnv {
  ASSETS: {
    fetch: (input: Request | URL | string, init?: RequestInit) => Promise<Response>;
  };
  ZEPTO_API_KEY?: string;
  ZEPTO_FROM_EMAIL?: string;
  CONTACT_TO_EMAIL?: string;
}

export default {
  async fetch(request: Request, env: AssetsEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/contact' && request.method === 'POST') {
      return handleContactPost({ request, env });
    }
    const res = await env.ASSETS.fetch(request);
    if (res.status === 404 && (url.pathname === '/app' || url.pathname.startsWith('/app/'))) {
      return env.ASSETS.fetch(new Request(new URL('/app/index.html', url), request));
    }
    return res;
  },
};
