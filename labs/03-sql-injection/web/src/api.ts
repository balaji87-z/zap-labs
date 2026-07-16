// Thin client over the vulnerable Fastify JSON API. Same origin in production
// (Fastify serves this SPA); proxied to :3000 during `vite dev`.

export interface Product {
  name: string;
  blurb: string;
}

export interface SearchResult {
  ok: boolean;
  products: Product[];
  error?: string;
}

async function asJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

/** Search the storefront. `endpoint` lets the UI hit the legacy path too. */
export async function search(
  term: string,
  opts: { legacy?: boolean } = {},
): Promise<SearchResult> {
  const param = opts.legacy ? 'category' : 'q';
  const path = opts.legacy ? '/api/legacy/products' : '/api/products';
  const res = await fetch(`${path}?${param}=${encodeURIComponent(term)}`, {
    credentials: 'same-origin',
  });
  const data = await asJson(res);
  return {
    ok: res.ok && data.ok !== false,
    products: Array.isArray(data.products) ? data.products : [],
    error: data.error,
  };
}
