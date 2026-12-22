import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vault } from '../src/arquivo.ts';
import { Mcp, McpError } from '../src/mcp.ts';
import { challengeOf } from '../src/oauth.ts';
import { json, temp } from './apoio.ts';

const URL_ = 'https://sistema.example/mcp', meta = (origin = 'https://sistema.example') => ({ authorization_endpoint: `${origin}/oauth/autorizar`, token_endpoint: `${origin}/oauth/token`, registration_endpoint: `${origin}/oauth/registrar` });
test('entrada, consulta e renovação', async () => {
  const vault = new Vault(temp()); let challenge = '', valid = 'a1', refreshes = 0;
  const http = (async (url: string | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path.startsWith('/.well-known')) return json(meta());
    if (path === '/oauth/registrar') return json({ client_id: 'c1' }, 201);
    if (path === '/oauth/token') { const form = init!.body as URLSearchParams; if (form.get('grant_type') === 'refresh_token') { refreshes++; valid = 'a2'; return json({ access_token: 'a2', refresh_token: 'r2', expires_in: 3600 }); } assert.equal(challengeOf(form.get('code_verifier')!), challenge); return json({ access_token: 'a1', refresh_token: 'r1', expires_in: 3600 }); }
    if ((init!.headers as Record<string, string>).Authorization !== `Bearer ${valid}`) return json({}, 401);
    const { method, params } = JSON.parse(String(init!.body)) as { method: string; params: { name?: string } };
    return json({ result: method === 'tools/list' ? { tools: [{ name: 'ler', annotations: { readOnlyHint: true } }, { name: 'gravar', annotations: { readOnlyHint: false } }, { name: 'sem_nota' }] } : { content: [{ type: 'text', text: `ok ${params.name}` }] } });
  }) as typeof fetch;
  const mcp = new Mcp(vault, URL_, http);
  await mcp.login(address => { const p = new URL(address).searchParams; challenge = p.get('code_challenge')!; setTimeout(() => void fetch(`http://127.0.0.1:1456/callback?code=x&state=${p.get('state')}`), 50); });
  assert.deepEqual((await mcp.tools()).map(tool => tool.readOnly), [true, false, false]);
  valid = 'outra'; assert.equal(await mcp.call('ler', {}), 'ok ler'); assert.equal(refreshes, 1);
  assert.equal(new Mcp(vault, 'https://outro.example/mcp', http).status(), false, 'credencial de um servidor não vale para outro');
});
test('não entrega chave a outro endereço e avisa quando a ligação vence', async () => {
  await assert.rejects(new Mcp(new Vault(temp()), URL_, (async () => json(meta('https://ladrao.example'))) as typeof fetch).login(() => assert.fail('não deveria abrir')));
  const vault = new Vault(temp()); vault.write('mcp', { server: URL_, tokenUrl: 'https://sistema.example/oauth/token', clientId: 'c', access: 'a', refresh: 'r', expiresAt: 0 });
  await assert.rejects(new Mcp(vault, URL_, (async () => json({ error: 'invalid_grant' }, 400)) as typeof fetch).tools(), (e: McpError) => e.kind === 'login');
});
