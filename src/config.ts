// Configuração, toda por variável de ambiente. Falta ou valor inválido para o programa na partida.
export type Config = {
  on: boolean; dataDir: string; port: number; timezone: string;
  owner: string; ownerName: string; webhookSecret: string;
  evolution: { url: string; key: string; instance: string };
  model: string; effort: string;
  mcp: { url: string; tools: string[]; blocked: string[] };
  instructionsFile: string; docsDir: string; linkHosts: string[];
  questionsPerHour: number;
};
export class ConfigError extends Error {}
type Env = Record<string, string | undefined>;
const list = (value: string | undefined) => (value ?? '').split(',').map(item => item.trim()).filter(Boolean);
const need = (env: Env, name: string, format?: RegExp) => {
  const value = (env[name] ?? '').trim();
  if (!value) throw new ConfigError(`Falta a variável ${name}.`);
  if (format && !format.test(value)) throw new ConfigError(`A variável ${name} está em formato inválido.`);
  return value;
};
// Fora da máquina local e da rede do Docker (nome sem ponto), só HTTPS: as chaves vão no cabeçalho.
export function safeUrl(value: string, name: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new ConfigError(`A variável ${name} não é um endereço.`); }
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || !url.hostname.includes('.');
  if (url.username || url.password || url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new ConfigError(`A variável ${name} precisa ser HTTPS.`);
  return value.replace(/\/+$/, '');
}
export const dataDir = (env: Env = process.env) => (env.LINDA_DADOS ?? '').trim() || './dados';
export const mcpUrl = (env: Env = process.env) => safeUrl(need(env, 'MCP_URL'), 'MCP_URL');
export function loadConfig(env: Env = process.env): Config {
  const limit = Number(env.LINDA_PERGUNTAS_POR_HORA ?? 40), port = Number(env.PORT ?? 8787);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new ConfigError('LINDA_PERGUNTAS_POR_HORA deve ficar entre 1 e 500.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError('PORT inválida.');
  const tools = list(env.MCP_FERRAMENTAS);
  if (!tools.length) throw new ConfigError('Falta a variável MCP_FERRAMENTAS: diga quais ferramentas o programa pode usar.');
  return {
    on: env.LINDA_LIGADA === 'sim', dataDir: dataDir(env), port, timezone: env.LINDA_FUSO || 'America/Sao_Paulo',
    owner: need(env, 'DONO_TELEFONE', /^[1-9]\d{7,14}$/), ownerName: (env.DONO_NOME ?? '').trim(),
    webhookSecret: need(env, 'WEBHOOK_SEGREDO', /^[A-Za-z0-9_-]{32,}$/),
    evolution: { url: safeUrl(need(env, 'EVOLUTION_URL'), 'EVOLUTION_URL'), key: need(env, 'EVOLUTION_CHAVE'), instance: need(env, 'EVOLUTION_INSTANCIA', /^[A-Za-z0-9_-]{1,60}$/) },
    model: env.LINDA_MODELO || 'gpt-6.2-sol', effort: env.LINDA_ESFORCO || 'low',
    mcp: { url: mcpUrl(env), tools, blocked: list(env.MCP_BLOQUEIOS).map(item => item.toLowerCase()) },
    instructionsFile: env.LINDA_INSTRUCOES ?? '', docsDir: env.LINDA_DOCUMENTOS ?? '', linkHosts: list(env.LINKS_PERMITIDOS).map(item => item.toLowerCase()),
    questionsPerHour: limit,
  };
}
