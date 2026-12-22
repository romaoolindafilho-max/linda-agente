import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Vault } from '../src/arquivo.ts';
import { ChatGPT, ModelError, checkIdToken, readStream } from '../src/chatgpt.ts';
import { challengeOf } from '../src/oauth.ts';
import { json, temp } from './apoio.ts';

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 }), other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'k1' };
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const claims = { iss: 'https://auth.openai.com', aud: 'oaiapp_1', nonce: 'n', sub: 'u1', email: 'a@example.com', exp: Math.floor(Date.now() / 1000) + 600 };
function idToken(over: Record<string, unknown> = {}, key = pair.privateKey, header: Record<string, unknown> = { alg: 'RS256', kid: 'k1' }) { const body = `${part(header)}.${part({ ...claims, ...over })}`; return `${body}.${sign('RSA-SHA256', Buffer.from(body), key).toString('base64url')}`; }
const sse = (...events: unknown[]) => new Response(events.map(item => `event: x\ndata: ${JSON.stringify(item)}\n\n`).join('')).body!;
const saved = (over = {}) => ({ subject: 'u1', email: 'a@example.com', clientId: 'oaiapp_1', idToken: 'i', access: 'velha', refresh: 'r1', expiresAt: 0, ...over });

test('identidade: só aceita assinatura, emissor, destino, nonce e prazo certos', () => {
  const ok = { clientId: 'oaiapp_1', nonce: 'n' };
  assert.equal(checkIdToken(idToken(), [jwk], ok).subject, 'u1');
  for (const bad of [idToken({ iss: 'https://outro' }), idToken({ aud: 'x' }), idToken({ nonce: 'x' }), idToken({ exp: 1 }), idToken({ sub: '' }), idToken({}, other.privateKey), idToken({}, pair.privateKey, { alg: 'none', kid: 'k1' }), 'a.b.c', '']) assert.throws(() => checkIdToken(bad, [jwk], ok));
});
test('entrada: cadastra, troca o código com PKCE e guarda a credencial só para o dono do processo', async () => {
  const dir = temp(), vault = new Vault(dir); let nonce = '', challenge = '', form = new URLSearchParams();
  const http = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).endsWith('/oauth/token')) { form = init!.body as URLSearchParams; return json({ access_token: 'a', refresh_token: 'r', id_token: idToken({ nonce }), expires_in: 3600, scope: 'openid chatgpt.tokens.use.direct' }); }
    return String(url).includes('openid-configuration') ? json({ issuer: 'https://auth.openai.com', jwks_uri: 'https://auth.openai.com/jwks' }) : json({ keys: [jwk] });
  }) as typeof fetch;
  const chat = new ChatGPT(vault, http);
  await chat.login(address => {
    const url = new URL(address), p = url.searchParams; nonce = p.get('nonce')!; challenge = p.get('code_challenge')!;
    assert.equal(p.get('client_id'), 'dynamic_agent_client'); assert.equal(p.get('redirect_uri'), 'http://127.0.0.1:1455/auth/callback'); assert.match(p.get('ext_agent_host_id')!, /^urn:uuid:/);
    setTimeout(async () => {
      assert.equal((await fetch('http://127.0.0.1:1455/auth/callback?code=x&state=errado')).status, 400);
      await fetch(`http://127.0.0.1:1455/auth/callback?code=c1&client_id=oaiapp_1&state=${p.get('state')}`);
    }, 50);
  });
  assert.equal(form.get('client_id'), 'oaiapp_1'); assert.equal(challengeOf(form.get('code_verifier')!), challenge);
  assert.equal(chat.status()?.email, 'a@example.com'); assert.equal(statSync(join(dir, 'chatgpt.json')).mode & 0o777, 0o600);
});
test('renovação: uma só por vez, guarda a chave nova e pede login quando a antiga morre', async () => {
  const vault = new Vault(temp()); vault.write('chatgpt', saved()); let refreshes = 0;
  const http = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).endsWith('/oauth/token')) { refreshes++; assert.equal((init!.body as URLSearchParams).get('refresh_token'), 'r1'); return json({ access_token: 'nova', refresh_token: 'r2', expires_in: 3600 }); }
    assert.equal((init!.headers as Record<string, string>).Authorization, 'Bearer nova'); return json({ models: [{ slug: 'm1', visibility: 'list' }, { slug: 'm2', visibility: 'hide' }] });
  }) as typeof fetch;
  // Duas instâncias sobre o mesmo arquivo, como o servidor e um comando.
  const [a, b] = await Promise.all([new ChatGPT(vault, http).models(), new ChatGPT(vault, http).models()]);
  assert.deepEqual([a, b, refreshes], [['m1'], ['m1'], 1]);
  assert.equal(vault.read<{ refresh: string }>('chatgpt')?.refresh, 'r2');
  vault.write('chatgpt', saved());
  await assert.rejects(new ChatGPT(vault, (async () => json({ error: 'invalid_grant' }, 400)) as typeof fetch).models(), (e: ModelError) => e.kind === 'login');
  assert.equal(new ChatGPT(vault).status(), null); assert.equal(vault.read<{ clientId: string }>('chatgpt')?.clientId, 'oaiapp_1');
  vault.write('chatgpt', saved());
  await assert.rejects(new ChatGPT(vault, (async () => json({}, 503)) as typeof fetch).models(), (e: ModelError) => e.kind === 'indisponivel');
  assert.ok(new ChatGPT(vault).status(), 'falha passageira não apaga a ligação');
});
test('resposta: só vale completa; limite e corte viram erro', async () => {
  const item = { type: 'message', content: [{ type: 'output_text', text: 'oi' }] };
  assert.deepEqual(await readStream(sse({ type: 'response.output_item.done', item }, { type: 'response.completed', response: { output: [] } })), [item]);
  await assert.rejects(readStream(sse({ type: 'response.output_item.done', item })), (e: ModelError) => e.code === 'sem_fim');
  await assert.rejects(readStream(sse({ type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } })), (e: ModelError) => e.kind === 'limite');
  await assert.rejects(readStream(sse({ type: 'response.incomplete', response: {} })), (e: ModelError) => e.kind === 'indisponivel');
});
test('pedido: segue as exigências do uso do plano', async () => {
  const vault = new Vault(temp()); vault.write('chatgpt', saved({ access: 'a', expiresAt: Date.now() + 3_600_000 })); let sent: Record<string, unknown> = {};
  await new ChatGPT(vault, (async (url: string | URL, init?: RequestInit) => { assert.equal(String(url), 'https://api.openai.com/v1/responses'); sent = JSON.parse(String(init!.body)); return new Response(sse({ type: 'response.completed', response: { output: [{ type: 'message' }] } })); }) as typeof fetch).respond({ model: 'gpt-6.2-sol', effort: 'low', instructions: 'i', input: [], tools: [] });
  assert.equal(sent.store, false); assert.equal(sent.stream, true);
  for (const field of ['max_output_tokens', 'temperature', 'metadata', 'user', 'previous_response_id', 'truncation']) assert.equal(field in sent, false);
});
