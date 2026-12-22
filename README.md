# Linda

Assistente pessoal de WhatsApp para uma pessoa só. Você pergunta, ela consulta o seu sistema por [MCP](https://modelcontextprotocol.io) e responde. O modelo roda no **seu** plano do ChatGPT, pelo [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) para programas de código aberto.

Projeto independente, sem vínculo com a OpenAI, o WhatsApp ou a Evolution API. Node.js 24, sem dependências de execução.

## Uma pessoa só, de propósito

O plano do ChatGPT é pessoal, e os termos da OpenAI não permitem disponibilizar a conta a outras pessoas. Por isso existe um único número atendido (`DONO_TELEFONE`), e não uma lista. Para atender uma equipe, use a API da OpenAI com chave própria.

## O que ela faz e não faz

- Só consulta. Usa apenas as ferramentas que você listar **e** que o servidor MCP declarar como somente leitura.
- Só lê mensagem direta do dono. As demais são descartadas na chegada, sem registro.
- Só envia para o dono.
- Recusa, antes da consulta, qualquer pedido com os termos de `MCP_BLOQUEIOS`.
- Remove das respostas os links fora de `LINKS_PERMITIDOS`.
- Guarda a conversa só na memória, por até 2 horas. Nada do que é dito vai para log ou disco.

O que você pergunta e o que ela consulta para responder é enviado à OpenAI. Decida o que bloquear antes de ligar.

## Instalar

1. Copie `exemplos/linda.env` e `exemplos/compose.yml` para fora do repositório e preencha. O arquivo de variáveis deve ter permissão 600.
2. Construa a imagem: `docker build -t linda-agente .`
3. Ligue as duas contas. O retorno do login chega em `127.0.0.1` do computador onde está o navegador. Num servidor remoto, abra o caminho por SSH:

   ```bash
   ssh -t -L 1455:127.0.0.1:1455 -L 1456:127.0.0.1:1456 seu-servidor
   ```

   E, no servidor:

   ```bash
   docker run --rm -it --init --network host --env-file linda.env -v linda_dados:/dados linda-agente node src/cli.ts entrar chatgpt
   docker run --rm -it --init --network host --env-file linda.env -v linda_dados:/dados linda-agente node src/cli.ts entrar sistema
   ```

4. Teste sem WhatsApp: `node src/cli.ts perguntar "..."`.
5. Na Evolution API, aponte o webhook da instância para `http://linda:8787/whatsapp`, com o evento `MESSAGES_UPSERT` e o cabeçalho `Authorization: Bearer <WEBHOOK_SEGREDO>`.
6. Troque `LINDA_LIGADA` para `sim`.

`node src/cli.ts` sem comando lista os demais: `estado`, `modelos`, `sair`.

## Desenvolver

```bash
npm install
npm run check
```

Os testes simulam a OpenAI, o MCP e o WhatsApp. Nenhum usa conta real.

## Licença

[MIT](LICENSE)
