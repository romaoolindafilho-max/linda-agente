import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Agent, cleanLinks, explain } from '../src/agente.ts';
import { ModelError, type Item, type Request } from '../src/chatgpt.ts';
import { McpError } from '../src/mcp.ts';
import { config, temp } from './apoio.ts';

const tool = (name: string, readOnly: boolean) => ({ name, description: '', inputSchema: { type: 'object' }, readOnly });
const answer = (text: string): Item[] => [{ type: 'message', content: [{ type: 'output_text', text }] }];
const call = (name: string, args: unknown): Item[] => [{ type: 'reasoning', encrypted_content: 'z' }, { type: 'function_call', call_id: 'c', name, arguments: JSON.stringify(args) }];
function setup(script: Item[][], extra: Record<string, string> = {}, run: (name: string, args: unknown) => Promise<string> = async () => '42') {
  const requests: Request[] = [], calls: string[] = [];
  const agent = new Agent(config(extra), { respond: async request => { requests.push(structuredClone(request)); return script.shift()!; } },
    { tools: async () => [tool('consultar', true), tool('gravar', false), tool('outra', true)], call: async (name, args) => { calls.push(name); return run(name, args); } });
  return { agent, requests, calls };
}
const output = (request: Request) => (request.input.findLast(item => item.type === 'function_call_output') as { output: string }).output;

test('consulta, devolve o resultado ao modelo e responde', async () => {
  const { agent, requests, calls } = setup([call('consultar', { sql: 'select 1' }), answer('São 42.')]);
  assert.equal(await agent.ask('quanto?'), 'São 42.'); assert.deepEqual(calls, ['consultar']); assert.equal(output(requests[1]!), '42');
  assert.ok(requests[1]!.input.some(item => item.type === 'reasoning'), 'o raciocínio cifrado volta na chamada seguinte');
});
test('só oferece e só executa ferramenta listada e de leitura', async () => {
  const { agent, requests, calls } = setup([call('gravar', {}), call('outra', {}), answer('ok')]);
  await agent.ask('grave');
  const names = (requests[0]!.tools as { tools: { name: string }[] }[]).flatMap(space => space.tools.map(item => item.name));
  assert.deepEqual(names, ['consultar']); assert.deepEqual(calls, []); assert.equal(output(requests[1]!), 'Ferramenta não permitida.');
});
test('assunto bloqueado não chega ao sistema', async () => {
  const { agent, requests, calls } = setup([call('consultar', { sql: 'SELECT * FROM "RH_ContraCheque"' }), answer('não trato disso')]);
  await agent.ask('?'); assert.deepEqual(calls, []); assert.match(output(requests[1]!), /fora do alcance/);
});
test('documentos: só os da pasta, sem sair dela', async () => {
  const dir = temp(); mkdirSync(join(dir, 'docs')); writeFileSync(join(dir, 'docs', 'ferias.md'), 'Regra'); writeFileSync(join(dir, 'segredo.md'), 'x');
  const { agent, requests } = setup([call('ler_documento', { nome: 'ferias.md' }), call('ler_documento', { nome: '../segredo.md' }), answer('ok')], { LINDA_DOCUMENTOS: join(dir, 'docs') });
  await agent.ask('?'); assert.equal(output(requests[1]!), 'Regra'); assert.equal(output(requests[2]!), 'Documento inexistente.');
});
test('lembra a conversa por pouco tempo e esquece quando pedem', async () => {
  const { agent, requests } = setup([answer('a'), answer('b'), answer('c'), answer('d')]), start = new Date('2026-01-05T12:00:00Z');
  await agent.ask('1', start); await agent.ask('2', new Date(+start + 60_000)); await agent.ask('3', new Date(+start + 5 * 3_600_000));
  assert.deepEqual(requests.map(item => item.input.length), [1, 3, 1]);
  agent.forget(); await agent.ask('4', new Date(+start + 5 * 3_600_000)); assert.equal(requests[3]!.input.length, 1);
});
test('não consulta sem fim', async () => {
  const { agent, requests, calls } = setup([...Array.from({ length: 7 }, () => call('consultar', {})), answer('parei')]);
  assert.equal(await agent.ask('?'), 'parei'); assert.equal(calls.length, 7); assert.deepEqual(requests[7]!.tools, []);
});
test('consulta recusada volta ao modelo; ligação perdida chega ao dono', async () => {
  const first = setup([call('consultar', {}), answer('não deu')], {}, async () => { throw new McpError('recusado', 'coluna inexistente'); });
  assert.equal(await first.agent.ask('?'), 'não deu'); assert.match(output(first.requests[1]!), /coluna inexistente/);
  await assert.rejects(setup([call('consultar', {})], {}, async () => { throw new McpError('login', 'x'); }).agent.ask('?'));
  assert.match(explain(new ModelError('limite', 'x')), /limite de uso/); assert.doesNotMatch(explain(new Error('segredo')), /segredo/);
});
test('links: só os endereços permitidos passam', () => {
  const hosts = ['sistema.example'];
  assert.equal(cleanLinks('Veja https://sistema.example/a e http://ladrao.com/?d=1', hosts), 'Veja https://sistema.example/a e [link removido]');
  assert.equal(cleanLinks('ladrao.com/x https://sistema.example.ladrao.com', hosts), '[link removido] [link removido]');
  assert.equal(cleanLinks('Total: R$ 1.234,56 às 12.30. Fim.', hosts), 'Total: R$ 1.234,56 às 12.30. Fim.');
});
