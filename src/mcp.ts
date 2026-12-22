import type { Vault } from './arquivo.ts';
import { LoginError, challengeOf, errorCode, postForm, random, waitCallback } from './oauth.ts';

// Cliente MCP por HTTP, sem sessão, com o login OAuth que o próprio servidor anuncia.
export const MCP_PORT = 1456;
const REDIRECT = `http://127.0.0.1:${MCP_PORT}/callback`, FILE = 'mcp';
type Saved = { server: string; tokenUrl: string; clientId: string; access: string; refresh: string; expiresAt: number };
export type McpTool = { name: string; description: string; inputSchema: Record<string, unknown>; readOnly: boolean };
export class McpError extends Error { kind: 'login' | 'indisponivel' | 'recusado'; constructor(kind: McpError['kind'], message: string) { super(message); this.kind = kind; } }
const text = (value: unknown) => typeof value === 'string' ? value : '';

export class Mcp {
  private vault: Vault; private url: string; private http: typeof fetch; private refreshing: Promise<Saved> | null = null; private id = 0;
  constructor(vault: Vault, url: string, http: typeof fetch = fetch) { this.vault = vault; this.url = url; this.http = http; }
  status() { const saved = this.vault.read<Saved>(FILE); return !!saved?.refresh && saved.server === this.url; }

  async login(show: (url: string) => void) {
    const origin = new URL(this.url).origin;
    const meta = await (await this.http(`${origin}/.well-known/oauth-authorization-server`, { redirect: 'error', signal: AbortSignal.timeout(15_000) })).json() as Record<string, unknown>;
    const [authorize, tokenUrl, register] = ['authorization_endpoint', 'token_endpoint', 'registration_endpoint'].map(key => text(meta[key]));
    // As chaves só vão para o mesmo endereço que o dono configurou.
    if (![authorize, tokenUrl, register].every(value => value && new URL(value).origin === origin)) throw new LoginError('O sistema não oferece o login esperado.');
    const response = await this.http(register!, { method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ client_name: 'Linda', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }) });
    const clientId = text((await response.json() as Record<string, unknown>).client_id);
    if (!clientId) throw new LoginError('O sistema não aceitou o cadastro deste programa.');
    const state = random(), verifier = random(), url = new URL(authorize!);
    for (const [key, value] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challengeOf(verifier), code_challenge_method: 'S256', state })) url.searchParams.set(key, value);
    const waiting = waitCallback(MCP_PORT, '/callback', state);
    show(url.toString());
    const reply = await postForm(tokenUrl!, { grant_type: 'authorization_code', client_id: clientId, code: (await waiting).get('code') ?? '', code_verifier: verifier, redirect_uri: REDIRECT }, this.http);
    if (reply.status !== 200) throw new LoginError(`O sistema recusou a entrada (${errorCode(reply.body) || reply.status}).`);
    this.save({ server: this.url, tokenUrl: tokenUrl!, clientId, access: '', refresh: '', expiresAt: 0 }, reply.body);
  }
  private save(base: Saved, body: Record<string, unknown>) {
    const next = { ...base, access: text(body.access_token), refresh: text(body.refresh_token) || base.refresh, expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000 };
    if (!next.access || !next.refresh) throw new LoginError('O sistema devolveu uma credencial incompleta.');
    this.vault.write(FILE, next); return next;
  }
  private async credentials(force = false) {
    const saved = this.vault.read<Saved>(FILE);
    if (!saved?.refresh || saved.server !== this.url) throw new McpError('login', 'Sem ligação com o sistema.');
    if (!force && saved.expiresAt - Date.now() > 120_000) return saved;
    return this.refreshing ??= this.vault.exclusive(FILE, async () => {
      const latest = this.vault.read<Saved>(FILE);
      if (!latest?.refresh || latest.server !== this.url) throw new McpError('login', 'Sem ligação com o sistema.');
      return latest.refresh !== saved.refresh ? latest : this.refresh(latest);
    }).finally(() => { this.refreshing = null; });
  }
  private async refresh(saved: Saved) {
    let reply: Awaited<ReturnType<typeof postForm>>;
    try { reply = await postForm(saved.tokenUrl, { grant_type: 'refresh_token', client_id: saved.clientId, refresh_token: saved.refresh }, this.http); } catch { throw new McpError('indisponivel', 'O sistema não respondeu.'); }
    if (reply.status === 200) return this.save(saved, reply.body);
    if (errorCode(reply.body) !== 'invalid_grant') throw new McpError('indisponivel', 'O sistema não respondeu.');
    this.vault.remove(FILE); throw new McpError('login', 'A ligação com o sistema venceu.');
  }
  async keepAlive() { if (this.status()) await this.credentials(true); }
  forget() { this.vault.remove(FILE); }

  private async rpc(method: string, params: Record<string, unknown>) {
    const send = async (force: boolean) => {
      const { access } = await this.credentials(force);
      try { return await this.http(this.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${access}` }, redirect: 'error', signal: AbortSignal.timeout(20_000), body: JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params }) }); } catch { throw new McpError('indisponivel', 'O sistema não respondeu.'); }
    };
    let response = await send(false);
    if (response.status === 401) response = await send(true);
    if (response.status === 401) throw new McpError('login', 'A ligação com o sistema não foi aceita.');
    if (response.status === 429) throw new McpError('recusado', 'Muitas consultas em pouco tempo. Aguarde um minuto.');
    if (!response.ok) throw new McpError('indisponivel', 'O sistema não respondeu.');
    const body = await response.json() as { result?: Record<string, unknown>; error?: { message?: unknown } };
    if (body.error) throw new McpError('recusado', text(body.error.message).slice(0, 500) || 'Consulta recusada.');
    return body.result ?? {};
  }
  async tools(): Promise<McpTool[]> {
    const { tools } = await this.rpc('tools/list', {});
    return (Array.isArray(tools) ? tools as Record<string, unknown>[] : []).map(tool => ({ name: text(tool.name), description: text(tool.description), inputSchema: (tool.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
      readOnly: (tool.annotations as { readOnlyHint?: unknown } | undefined)?.readOnlyHint === true })).filter(tool => /^[A-Za-z0-9_-]{1,64}$/.test(tool.name));
  }
  async call(name: string, args: Record<string, unknown>) {
    const { content } = await this.rpc('tools/call', { name, arguments: args });
    return (Array.isArray(content) ? content as { type?: string; text?: string }[] : []).filter(item => item.type === 'text').map(item => item.text ?? '').join('\n');
  }
}
