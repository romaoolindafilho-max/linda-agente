import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';

export const temp = () => mkdtempSync(join(tmpdir(), 'linda-'));
export const ENV = { LINDA_LIGADA: 'sim', DONO_TELEFONE: '5511987654321', WEBHOOK_SEGREDO: 's'.repeat(40), EVOLUTION_URL: 'http://evolution:8080', EVOLUTION_CHAVE: 'chave', EVOLUTION_INSTANCIA: 'teste',
  MCP_URL: 'https://sistema.example/mcp', MCP_FERRAMENTAS: 'consultar,gravar', MCP_BLOQUEIOS: 'salario, Contracheque', LINKS_PERMITIDOS: 'sistema.example' };
export const config = (extra: Record<string, string> = {}) => loadConfig({ ...ENV, ...extra });
export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
export const incoming = (over: Record<string, unknown> = {}, key: Record<string, unknown> = {}, now = Date.now()) => ({ event: 'messages.upsert', instance: 'teste', data: { key: { remoteJid: '5511987654321@s.whatsapp.net', fromMe: false, id: 'M1', ...key }, message: { conversation: 'oi' }, messageTimestamp: Math.floor(now / 1000), ...over } });
