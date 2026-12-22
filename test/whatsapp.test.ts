import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../src/config.ts';
import { ModelError } from '../src/chatgpt.ts';
import { Desk, serve } from '../src/servidor.ts';
import { WhatsApp, readIncoming, samePhone, type Incoming } from '../src/whatsapp.ts';
import { ENV, config, incoming } from './apoio.ts';

const read = (payload: unknown) => readIncoming(payload, config());
test('só lê mensagem nova e direta do dono', () => {
  assert.equal(read(incoming())?.text, 'oi');
  assert.equal(read(incoming({}, { remoteJid: '551187654321@s.whatsapp.net' }))?.text, 'oi', 'sem o nono dígito');
  assert.equal(read(incoming({}, { remoteJid: '999@lid', remoteJidAlt: '5511987654321@s.whatsapp.net' }))?.text, 'oi');
  assert.equal(read(incoming({ message: { extendedTextMessage: { text: ' olá ' } } }))?.text, 'olá');
  assert.equal(read(incoming({ message: { audioMessage: {} } }))?.kind, 'audio');
  for (const bad of [incoming({}, { remoteJid: '5511900000000@s.whatsapp.net' }), incoming({}, { remoteJid: '999@lid' }), incoming({}, { remoteJid: '123@g.us', participant: '5511987654321@s.whatsapp.net' }), incoming({}, { fromMe: true }), incoming({}, { fromMe: undefined }),
    incoming({}, {}, Date.now() - 600_000), { ...incoming(), instance: 'outra' }, { ...incoming(), event: 'send.message' }, incoming({ message: { reactionMessage: {} } }), null, [], 'x']) assert.equal(read(bad), null);
  assert.equal(samePhone('', ''), false);
});
const message = (id: string, text = 'oi', kind: Incoming['kind'] = 'texto'): Incoming => ({ id, kind, text });
test('mesa: não repete, responde em ordem, respeita o limite e explica a falha', async () => {
  const sent: string[] = []; let forgot = 0;
  const desk = new Desk(config({ LINDA_PERGUNTAS_POR_HORA: '3' }), { ask: async text => { if (text === 'falha') throw new ModelError('login', 'x'); await new Promise(done => setTimeout(done, text === 'lenta' ? 30 : 1)); return `r:${text}`; }, forget: () => { forgot++; } }, { send: async text => { sent.push(text); } });
  void desk.receive(message('1', 'lenta')); void desk.receive(message('1', 'lenta')); void desk.receive(message('2', 'b')); void desk.receive(message('3', '', 'audio')); await desk.receive(message('4', 'falha'));
  await desk.receive(message('5', 'mais')); await desk.receive(message('6', 'Esquece a conversa.'));
  assert.deepEqual(sent.slice(0, 2), ['r:lenta', 'r:b']); assert.match(sent[2]!, /áudio/); assert.match(sent[3]!, /entrar de novo/); assert.match(sent[4]!, /limite de perguntas/); assert.equal(forgot, 1); assert.equal(sent.length, 6);
});
test('mesa: falha no envio não derruba nem repete', async () => {
  let tries = 0; const desk = new Desk(config(), { ask: async () => 'r', forget: () => undefined }, { send: async () => { tries++; throw new Error('x'); } });
  await desk.receive(message('1')); await desk.receive(message('2')); assert.equal(tries, 2);
});
test('servidor: exige o segredo, ignora estranhos e fica quieto desligado', async () => {
  for (const [on, expected] of [['sim', 1], ['nao', 0]] as const) {
    let got = 0; const server = serve({ ...config({ LINDA_LIGADA: on }), port: 0 }, { receive: async () => { got++; } }, () => ({ chatgpt: false, sistema: false }));
    await once(server, 'listening'); const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (body: string, secret = ENV.WEBHOOK_SEGREDO) => fetch(`${base}/whatsapp`, { method: 'POST', headers: { Authorization: `Bearer ${secret}` }, body }).then(response => response.status);
    assert.equal(await post(JSON.stringify(incoming()), 'errado'), 401); assert.equal(await post('{'), 400); assert.equal(got, 0);
    assert.equal(await post(JSON.stringify(incoming({}, { remoteJid: '5511900000000@s.whatsapp.net' }))), 200); assert.equal(got, 0);
    assert.equal(await post(JSON.stringify(incoming())), 200); assert.equal(got, expected); assert.equal((await fetch(`${base}/`)).status, 404);
    server.closeAllConnections(); server.close();
  }
});
test('envio: só para o dono', async () => {
  let body = ''; await new WhatsApp(config(), (async (_url, init) => { body = String(init!.body); return new Response('{}'); }) as typeof fetch).send('oi');
  assert.deepEqual(JSON.parse(body), { number: ENV.DONO_TELEFONE, text: 'oi' });
});
test('configuração: recusa falta, telefone ruim e endereço sem HTTPS; nasce desligada', () => {
  for (const extra of [{ DONO_TELEFONE: 'x' }, { WEBHOOK_SEGREDO: 'curto' }, { MCP_URL: 'http://sistema.example/mcp' }, { MCP_FERRAMENTAS: '' }]) assert.throws(() => loadConfig({ ...ENV, ...extra }), ConfigError);
  assert.equal(loadConfig({ ...ENV, LINDA_LIGADA: undefined }).on, false);
});
