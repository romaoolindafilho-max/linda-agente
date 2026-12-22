import { createPublicKey, randomUUID, verify, type JsonWebKey } from 'node:crypto';
import type { Vault } from './arquivo.ts';
import { LoginError, challengeOf, errorCode, postForm, random, waitCallback } from './oauth.ts';

// "Sign in with ChatGPT" com uso do plano, escrito a partir da documentação pública:
// https://developers.openai.com/siwc/token-sharing-open-source
const ISSUER = 'https://auth.openai.com', AUTHORIZE = `${ISSUER}/api/accounts/authorize`, TOKEN = `${ISSUER}/api/accounts/oauth/token`, DISCOVERY = `${ISSUER}/.well-known/openid-configuration`;
const RESOURCE = 'https://api.openai.com/v1', PLAN = 'chatgpt.tokens.use.direct';
const SCOPE = `openid profile email offline_access resource.invoke ${PLAN}`;
export const CHATGPT_PORT = 1455;
const REDIRECT = `http://127.0.0.1:${CHATGPT_PORT}/auth/callback`, FILE = 'chatgpt', HOST = 'instalacao';
const DEAD = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);

type Saved = { subject: string; email: string; clientId: string; idToken: string; access: string; refresh: string; expiresAt: number };
export type Item = Record<string, unknown> & { type?: string };
export type Request = { model: string; effort: string; instructions: string; input: Item[]; tools: unknown[] };
export type ModelFailure = 'login' | 'limite' | 'conta' | 'indisponivel' | 'pedido';
export class ModelError extends Error { kind: ModelFailure; code: string; constructor(kind: ModelFailure, code: string) { super(`${kind}: ${code}`); this.kind = kind; this.code = code; } }

const text = (value: unknown) => typeof value === 'string' ? value : '';
const decode = (part: string | undefined) => JSON.parse(Buffer.from(part ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
export function checkIdToken(token: string, keys: (JsonWebKey & { kid?: string })[], expected: { clientId: string; nonce: string }, now = Date.now()) {
  const fail = () => new LoginError('A identidade devolvida pela OpenAI não pôde ser conferida.');
  const parts = token.split('.');
  if (parts.length !== 3) throw fail();
  let header: Record<string, unknown>, claims: Record<string, unknown>;
  try { header = decode(parts[0]); claims = decode(parts[1]); } catch { throw fail(); }
  const key = keys.find(item => item.kid === header.kid && item.kty === 'RSA');
  if (header.alg !== 'RS256' || !key || !verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key, format: 'jwk' }), Buffer.from(parts[2]!, 'base64url'))) throw fail();
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== ISSUER || !audience.includes(expected.clientId) || typeof claims.exp !== 'number' || claims.exp * 1000 <= now || claims.nonce !== expected.nonce || !text(claims.sub)) throw fail();
  return { subject: text(claims.sub), email: text(claims.email) };
}

export class ChatGPT {
  private vault: Vault; private http: typeof fetch; private refreshing: Promise<Saved> | null = null;
  constructor(vault: Vault, http: typeof fetch = fetch) { this.vault = vault; this.http = http; }
  private host() {
    const saved = this.vault.read<{ id: string }>(HOST)?.id;
    if (saved) return saved;
    const id = `urn:uuid:${randomUUID()}`; this.vault.write(HOST, { id }); return id;
  }
  status() { const saved = this.vault.read<Saved>(FILE); return saved?.refresh ? { email: saved.email, expiresAt: saved.expiresAt } : null; }

  async login(show: (url: string) => void) {
    const previous = this.vault.read<Saved>(FILE), state = random(), nonce = random(), verifier = random();
    const url = new URL(AUTHORIZE);
    const params: Record<string, string> = { client_id: previous?.clientId || 'dynamic_agent_client', ext_agent_host_id: this.host(), response_type: 'code', redirect_uri: REDIRECT, scope: SCOPE, resource: RESOURCE, state, nonce,
      code_challenge_method: 'S256', code_challenge: challengeOf(verifier), ...(previous?.clientId ? previous.email ? { login_hint: previous.email } : {} : { agent_name_hint: 'Linda' }) };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const waiting = waitCallback(CHATGPT_PORT, '/auth/callback', state);
    show(url.toString());
    const back = await waiting, issued = back.get('client_id') ?? '', clientId = previous?.clientId || issued, code = back.get('code') ?? '';
    if (!clientId || clientId === 'dynamic_agent_client' || !code || previous?.clientId && issued && issued !== previous.clientId) throw new LoginError('A OpenAI não concluiu o cadastro deste programa. Comece de novo.');
    const reply = await postForm(TOKEN, { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: REDIRECT, resource: RESOURCE }, this.http);
    if (reply.status !== 200) throw new LoginError(`A OpenAI recusou o código de entrada (${errorCode(reply.body) || reply.status}).`);
    const discovery = await (await this.http(DISCOVERY, { signal: AbortSignal.timeout(15_000) })).json() as { issuer?: unknown; jwks_uri?: unknown };
    if (discovery.issuer !== ISSUER || !text(discovery.jwks_uri).startsWith('https://')) throw new LoginError('A OpenAI não informou as chaves de conferência.');
    const { keys } = await (await this.http(text(discovery.jwks_uri), { signal: AbortSignal.timeout(15_000) })).json() as { keys: (JsonWebKey & { kid?: string })[] };
    const who = checkIdToken(text(reply.body.id_token), keys, { clientId, nonce });
    if (previous && previous.subject !== who.subject) throw new LoginError('Esta não é a conta que já estava ligada. Use "sair chatgpt" antes de trocar de conta.');
    if (!text(reply.body.scope).split(' ').includes(PLAN)) throw new LoginError('A conta entrou, mas o uso do plano do ChatGPT não foi autorizado.');
    this.save({ ...who, clientId, idToken: text(reply.body.id_token), access: '', refresh: '', expiresAt: 0 }, reply.body);
    return who.email;
  }
  private save(base: Saved, body: Record<string, unknown>) {
    const next = { ...base, access: text(body.access_token), refresh: text(body.refresh_token) || base.refresh, idToken: text(body.id_token) || base.idToken, expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000 };
    if (!next.access || !next.refresh) throw new LoginError('A OpenAI devolveu uma credencial incompleta.');
    this.vault.write(FILE, next); return next;
  }
  // A renovação troca a chave a cada uso: duas ao mesmo tempo invalidariam a conta. Por isso só uma por vez.
  private async credentials(force = false) {
    const saved = this.vault.read<Saved>(FILE);
    if (!saved?.refresh) throw new ModelError('login', 'sem_conta');
    if (!force && saved.expiresAt - Date.now() > 300_000) return saved;
    return this.refreshing ??= this.vault.exclusive(FILE, async () => {
      // Outro processo pode ter renovado enquanto este esperava.
      const latest = this.vault.read<Saved>(FILE);
      if (!latest?.refresh) throw new ModelError('login', 'sem_conta');
      return latest.refresh !== saved.refresh ? latest : this.refresh(latest);
    }).finally(() => { this.refreshing = null; });
  }
  private async refresh(saved: Saved) {
    let reply: Awaited<ReturnType<typeof postForm>>;
    try { reply = await postForm(TOKEN, { grant_type: 'refresh_token', client_id: saved.clientId, refresh_token: saved.refresh, resource: RESOURCE }, this.http); } catch { throw new ModelError('indisponivel', 'renovacao'); }
    if (reply.status === 200) return this.save(saved, reply.body);
    const code = errorCode(reply.body);
    if (!DEAD.has(code)) throw new ModelError('indisponivel', code || String(reply.status));
    this.vault.write(FILE, { ...saved, access: '', refresh: '', expiresAt: 0 });
    throw new ModelError('login', code);
  }
  // Mantém a ligação viva: a chave de renovação vence em 30 dias sem uso.
  async keepAlive() { if (this.status()) await this.credentials(true); }
  async logout() {
    const saved = this.vault.read<Saved>(FILE); let revoked = false;
    if (saved?.refresh) try {
      const { revocation_endpoint: end } = await (await this.http(DISCOVERY, { signal: AbortSignal.timeout(15_000) })).json() as { revocation_endpoint?: unknown };
      if (text(end).startsWith(`${ISSUER}/`)) revoked = (await postForm(text(end), { token: saved.refresh, token_type_hint: 'refresh_token', client_id: saved.clientId }, this.http)).status === 200;
    } catch { /* sem confirmação: quem chama avisa */ }
    this.vault.remove(FILE); return revoked;
  }
  private call(path: string, access: string, init: RequestInit = {}) { return this.http(`${RESOURCE}${path}`, { ...init, headers: { ...init.headers, Authorization: `Bearer ${access}` }, redirect: 'error' }); }
  async models() {
    const response = await this.call('/models', (await this.credentials()).access, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw await failure(response);
    return ((await response.json() as { models?: { slug?: unknown; visibility?: unknown }[] }).models ?? []).filter(item => item.visibility === 'list').map(item => text(item.slug)).filter(Boolean);
  }
  async respond(request: Request): Promise<Item[]> {
    const body = JSON.stringify({ model: request.model, instructions: request.instructions, input: request.input, tools: request.tools, reasoning: { effort: request.effort }, store: false, stream: true });
    const send = async (force: boolean) => {
      const { access } = await this.credentials(force);
      try { return await this.call('/responses', access, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(120_000) }); } catch { throw new ModelError('indisponivel', 'rede'); }
    };
    let response = await send(false);
    if (response.status === 401) response = await send(true);
    if (!response.ok || !response.body) throw await failure(response);
    return readStream(response.body);
  }
}
const KINDS: Record<string, ModelFailure> = { subscription_sharing_usage_limit_exceeded: 'limite', subscription_sharing_user_not_eligible: 'conta', subscription_sharing_invalid_user: 'login', subscription_sharing_unsupported_capability: 'pedido', subscription_sharing_route_not_supported: 'pedido', chatpass_v2_scope_not_authorized: 'conta', chatpass_v2_invalid_authorization_context: 'conta' };
const kindOf = (code: string, status = 0): ModelFailure => KINDS[code] ?? (status === 401 ? 'login' : status === 429 ? 'limite' : status === 403 ? 'conta' : status >= 400 && status < 500 ? 'pedido' : 'indisponivel');
async function failure(response: Response) {
  let code = ''; try { code = errorCode(await response.json() as Record<string, unknown>); } catch { /* sem corpo útil */ }
  return new ModelError(kindOf(code, response.status), code || String(response.status));
}
// Só vale a resposta que chegou ao fim (`response.completed`). Os itens são guardados como vieram, com o raciocínio
// cifrado, porque nada fica armazenado na OpenAI e a chamada seguinte precisa deles.
export async function readStream(stream: AsyncIterable<Uint8Array>): Promise<Item[]> {
  const items: Item[] = [], decoder = new TextDecoder(), end: { items: Item[] | null } = { items: null }; let buffer = '';
  const event = (block: string) => {
    const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') return;
    let value: { type?: string; item?: Item; code?: unknown; response?: { output?: Item[]; error?: { code?: unknown } | null; incomplete_details?: { reason?: unknown } | null } };
    try { value = JSON.parse(data); } catch { throw new ModelError('indisponivel', 'resposta_ilegivel'); }
    if (value.type === 'response.output_item.done' && value.item) items.push(value.item);
    else if (value.type === 'response.completed') end.items = value.response?.output?.length ? value.response.output : items;
    else if (value.type === 'response.failed') { const code = text(value.response?.error?.code); throw new ModelError(kindOf(code), code || 'falha'); }
    else if (value.type === 'response.incomplete') throw new ModelError('indisponivel', `incompleta_${text(value.response?.incomplete_details?.reason)}`);
    else if (value.type === 'error') throw new ModelError(kindOf(text(value.code)), text(value.code) || 'erro');
  };
  try {
    for await (const chunk of stream) {
      buffer = (buffer + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');
      for (let at = buffer.indexOf('\n\n'); at >= 0; at = buffer.indexOf('\n\n')) { event(buffer.slice(0, at)); buffer = buffer.slice(at + 2); }
    }
    if (buffer.trim()) event(buffer);
  } catch (error) { throw error instanceof ModelError ? error : new ModelError('indisponivel', 'conexao_interrompida'); }
  if (!end.items) throw new ModelError('indisponivel', 'sem_fim');
  return end.items;
}
