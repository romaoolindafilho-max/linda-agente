import type { Config } from './config.ts';

export type Incoming = { id: string; kind: 'texto' | 'audio' | 'outro'; text: string };
type Raw = Record<string, unknown>;
const record = (value: unknown): Raw => value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : {};
const text = (value: unknown) => typeof value === 'string' ? value : '';
// Celular brasileiro: o WhatsApp pode guardar o número sem o nono dígito. As duas formas são a mesma linha.
export function samePhone(a: string, b: string) {
  const plain = (value: string) => /^55\d{2}9\d{8}$/.test(value) ? value.slice(0, 4) + value.slice(5) : value;
  return !!a && plain(a) === plain(b);
}
const phoneOf = (jid: unknown) => /^(\d{8,15})(?::\d+)?@s\.whatsapp\.net$/.exec(text(jid))?.[1] ?? '';
const MAX_AGE = 300_000;

// Devolve só mensagem nova, de conversa direta, escrita pelo dono. Qualquer outra é descartada aqui, sem registro:
// o mesmo número pode receber mensagens de clientes e da equipe.
export function readIncoming(payload: unknown, config: Pick<Config, 'owner' | 'evolution'>, now = Date.now()): Incoming | null {
  const body = record(payload);
  if (body.event !== 'messages.upsert' || body.instance !== config.evolution.instance) return null;
  const data = record(Array.isArray(body.data) ? body.data[0] : body.data), key = record(data.key);
  if (key.fromMe !== false) return null;
  const jid = text(key.remoteJid), phone = jid.endsWith('@lid') ? phoneOf(key.remoteJidAlt) : phoneOf(jid);
  if (!samePhone(phone, config.owner)) return null;
  const id = text(key.id), at = Number(data.messageTimestamp) * 1000;
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(id) || !Number.isFinite(at) || now - at > MAX_AGE) return null;
  let message = record(data.message);
  for (const wrap of ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2']) if (message[wrap]) message = record(record(message[wrap]).message);
  const written = (text(message.conversation) || text(record(message.extendedTextMessage).text)).trim();
  if (written) return { id, kind: 'texto', text: written.slice(0, 2_000) };
  if (message.audioMessage) return { id, kind: 'audio', text: '' };
  if (message.imageMessage || message.documentMessage || message.videoMessage) return { id, kind: 'outro', text: '' };
  return null;
}
export class WhatsApp {
  private config: Config; private http: typeof fetch;
  constructor(config: Config, http: typeof fetch = fetch) { this.config = config; this.http = http; }
  // Só existe um destino: o número do dono, vindo da configuração. Falha não é reenviada, para não repetir mensagem.
  async send(message: string) {
    const { url, key, instance } = this.config.evolution;
    const response = await this.http(`${url}/message/sendText/${instance}`, { method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ number: this.config.owner, text: message }), redirect: 'error', signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`WhatsApp respondeu ${response.status}.`);
  }
}
