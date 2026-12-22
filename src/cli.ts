import { Agent, explain } from './agente.ts';
import { Vault } from './arquivo.ts';
import { ChatGPT } from './chatgpt.ts';
import { ConfigError, dataDir, loadConfig, mcpUrl } from './config.ts';
import { Mcp } from './mcp.ts';
import { LoginError } from './oauth.ts';
import { Desk, log, serve } from './servidor.ts';
import { WhatsApp } from './whatsapp.ts';

const HELP = `Uso: node src/cli.ts <comando>
  entrar chatgpt     liga a sua conta do ChatGPT (abra o endereço mostrado no navegador)
  entrar sistema     liga o sistema consultado por MCP
  estado             mostra o que está ligado
  modelos            lista os modelos que a sua conta oferece
  perguntar "..."    faz uma pergunta aqui, sem WhatsApp
  sair chatgpt       encerra a ligação com o ChatGPT
  sair sistema       esquece a ligação com o sistema
  servir             recebe e responde mensagens`;
const [command, ...rest] = process.argv.slice(2), what = rest[0];
const vault = new Vault(dataDir()), chatgpt = new ChatGPT(vault);
const show = (url: string) => console.log(`\nAbra no navegador deste computador:\n\n${url}\n\nAguardando a autorização...`);
async function main() {
  if (command === 'entrar' && what === 'chatgpt') { await chatgpt.login(show); console.log('Conta do ChatGPT ligada.'); }
  else if (command === 'entrar' && what === 'sistema') { await new Mcp(vault, mcpUrl()).login(show); console.log('Sistema ligado.'); }
  else if (command === 'sair' && what === 'chatgpt') console.log(await chatgpt.logout() ? 'Ligação encerrada na OpenAI e apagada daqui.' : 'Apagada daqui. A OpenAI não confirmou o encerramento: desligue também em chatgpt.com, Configurações.');
  else if (command === 'sair' && what === 'sistema') { new Mcp(vault, mcpUrl()).forget(); console.log('Apagada daqui. Desconecte também no sistema.'); }
  else if (command === 'estado') console.log(JSON.stringify({ chatgpt: !!chatgpt.status(), sistema: new Mcp(vault, mcpUrl()).status() }));
  else if (command === 'modelos') console.log((await chatgpt.models()).join('\n'));
  else if (command === 'perguntar' && rest.length) console.log(await new Agent(loadConfig(), chatgpt, new Mcp(vault, mcpUrl()), log).ask(rest.join(' ')));
  else if (command === 'servir') {
    const config = loadConfig(), mcp = new Mcp(vault, config.mcp.url);
    const server = serve(config, new Desk(config, new Agent(config, chatgpt, mcp, log), new WhatsApp(config)), () => ({ chatgpt: !!chatgpt.status(), sistema: mcp.status() }));
    const keep = setInterval(() => { for (const [name, link] of [['chatgpt', chatgpt], ['sistema', mcp]] as const) link.keepAlive().catch(() => log('renovacao_falhou', { ligacao: name })); }, 24 * 3_600_000);
    for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => { clearInterval(keep); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 8_000).unref(); });
    log('no_ar', { porta: config.port, ligada: config.on, modelo: config.model });
  } else { console.log(HELP); process.exitCode = command ? 1 : 0; }
}
main().catch(error => { console.error(error instanceof LoginError || error instanceof ConfigError ? error.message : explain(error)); process.exitCode = 1; });
