import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

export const random = () => randomBytes(32).toString('base64url');
export const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
export const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
export class LoginError extends Error {}

// Espera uma única volta do navegador em 127.0.0.1. O `state` é conferido antes de qualquer outro campo; pedido com
// `state` errado é ignorado, para que outra página não derrube o login em andamento.
export function waitCallback(port: number, path: string, state: string, timeoutMs = 600_000): Promise<URLSearchParams> {
  return new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
      const page = (status: number, text: string) => response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', Connection: 'close' })
        .end(`<!doctype html><meta charset="utf-8"><title>Linda</title><p style="font:18px system-ui;margin:3rem">${text}</p>`);
      if (request.method !== 'GET' || url.pathname !== path) return page(404, 'Página inexistente.');
      if (!same(url.searchParams.get('state') ?? '', state)) return page(400, 'Pedido inválido.');
      const denied = url.searchParams.has('error');
      page(200, denied ? 'Acesso não autorizado. Pode fechar esta aba.' : 'Tudo certo. Pode fechar esta aba.');
      finish(() => denied ? reject(new LoginError(`A autorização foi recusada (${(url.searchParams.get('error') ?? '').slice(0, 60)}).`)) : resolve(url.searchParams));
    });
    const timer = setTimeout(() => finish(() => reject(new LoginError('O tempo para entrar acabou. Comece de novo.'))), timeoutMs);
    const finish = (done: () => void) => { clearTimeout(timer); server.close(); done(); };
    server.once('error', () => finish(() => reject(new LoginError(`A porta ${port} já está em uso.`))));
    server.listen(port, '127.0.0.1');
  });
}
export async function postForm(url: string, form: Record<string, string>, http: typeof fetch): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await http(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(form), redirect: 'error', signal: AbortSignal.timeout(20_000) });
  let body: unknown = null;
  try { body = await response.json(); } catch { /* corpo vazio ou não JSON: só o status interessa */ }
  return { status: response.status, body: body && typeof body === 'object' ? body as Record<string, unknown> : {} };
}
export const errorCode = (body: Record<string, unknown>) => typeof body.error === 'string' ? body.error : typeof (body.error as { code?: unknown } | null)?.code === 'string' ? (body.error as { code: string }).code : '';
