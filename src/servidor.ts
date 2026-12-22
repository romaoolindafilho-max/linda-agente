import { createServer } from 'node:http';
import type { Config } from './config.ts';
import { explain, type Agent } from './agente.ts';
import { ModelError } from './chatgpt.ts';
import { McpError } from './mcp.ts';
import { same } from './oauth.ts';
import { readIncoming, type Incoming, type WhatsApp } from './whatsapp.ts';

const MAX_BODY = 2_000_000, MAX_WAITING = 5;
export const log = (event: string, data: Record<string, unknown> = {}) => console.info(JSON.stringify({ at: new Date().toISOString(), event, ...data }));

export class Desk {
  private config: Config; private agent: Pick<Agent, 'ask' | 'forget'>; private whatsapp: Pick<WhatsApp, 'send'>;
  private seen = new Map<string, number>(); private asked: number[] = []; private waiting = 0; private line: Promise<void> = Promise.resolve();
  constructor(config: Config, agent: Pick<Agent, 'ask' | 'forget'>, whatsapp: Pick<WhatsApp, 'send'>) { this.config = config; this.agent = agent; this.whatsapp = whatsapp; }
  // Uma pergunta por vez, na ordem de chegada. A mesma mensagem entregue duas vezes é respondida uma.
  receive(message: Incoming, now = Date.now()): Promise<void> {
    for (const [id, at] of this.seen) if (now - at > 900_000) this.seen.delete(id);
    if (this.seen.has(message.id)) return this.line;
    this.seen.set(message.id, now);
    if (this.waiting >= MAX_WAITING) { log('fila_cheia'); return this.line; }
    this.waiting++;
    return this.line = this.line.then(() => this.answer(message, now)).catch(error => log('falha_no_envio', { tipo: (error as Error).name })).finally(() => { this.waiting--; });
  }
  private async answer(message: Incoming, now: number) {
    if (message.kind !== 'texto') return this.whatsapp.send(message.kind === 'audio' ? 'Ainda não entendo áudio. Me manda por escrito?' : 'Ainda não leio foto nem arquivo. Me conta por escrito?');
    if (/^(esquece|limpar|apagar) (a |essa |esta )?conversa[.!]?$/i.test(message.text)) { this.agent.forget(); return this.whatsapp.send('Pronto, começamos do zero.'); }
    this.asked = this.asked.filter(at => now - at < 3_600_000);
    if (this.asked.length >= this.config.questionsPerHour) return this.whatsapp.send('Cheguei ao limite de perguntas desta hora. Tente de novo daqui a pouco.');
    this.asked.push(now);
    let reply: string;
    try { reply = await this.agent.ask(message.text); } catch (error) {
      log('falha', { tipo: error instanceof ModelError ? `modelo_${error.kind}` : error instanceof McpError ? `sistema_${error.kind}` : (error as Error).name, ...(error instanceof ModelError ? { codigo: error.code.slice(0, 80) } : {}) });
      reply = explain(error);
    }
    await this.whatsapp.send(reply);
  }
}
export function serve(config: Config, desk: Pick<Desk, 'receive'>, ready: () => { chatgpt: boolean; sistema: boolean }) {
  const server = createServer((request, response) => {
    const end = (status: number, body: unknown = {}) => { response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body)); };
    if (request.method === 'GET' && request.url === '/saude') return end(200, { ok: true, ligada: config.on, ...ready() });
    if (request.method !== 'POST' || request.url !== '/whatsapp') return end(404);
    if (!same(request.headers.authorization ?? '', `Bearer ${config.webhookSecret}`)) { request.resume(); return end(401); }
    const chunks: Buffer[] = []; let size = 0;
    request.on('data', (chunk: Buffer) => { size += chunk.length; if (size > MAX_BODY) { chunks.length = 0; request.destroy(); } else chunks.push(chunk); });
    request.on('error', () => undefined);
    request.on('end', () => {
      let payload: unknown;
      try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return end(400); }
      // Responde já: o provedor não pode esperar o modelo nem reenviar por demora.
      end(200);
      const message = config.on ? readIncoming(payload, config) : null;
      if (message) void desk.receive(message);
    });
  });
  server.requestTimeout = 15_000; server.listen(config.port, '0.0.0.0'); return server;
}
