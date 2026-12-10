# WhatsApp pessoal no BizPeek

Este serviço conecta seu WhatsApp pelo QR Code e envia as mensagens individuais que você revisa no BizPeek. Não sincroniza respostas nem mostra conversas no CRM.

É uma integração com WhatsApp Web usando `whatsapp-web.js`, não uma API oficial da Meta. Mudanças no WhatsApp podem interromper a conexão e a conta pode sofrer restrições. Use contatos relevantes, respeite pedidos para não receber mensagens e evite disparos em massa.

## Instalação local

Requer Node.js 22+ e Chrome ou Edge instalado. O BizPeek e este serviço devem rodar no mesmo computador; uma hospedagem Vercel não acessa o `localhost` do seu computador.

1. Nesta pasta, execute `npm install` com `PUPPETEER_SKIP_DOWNLOAD=true` para usar o navegador instalado. No PowerShell: `$env:PUPPETEER_SKIP_DOWNLOAD='true'` e depois `npm install`.
2. Copie `.env.example` para `.env`. Gere uma chave aleatória de 32 bytes com `node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"` e salve em `WHATSAPP_BRIDGE_SECRET` sem compartilhá-la.
3. No `.env` do BizPeek, configure a mesma `WHATSAPP_BRIDGE_SECRET` e `WHATSAPP_BRIDGE_URL=http://127.0.0.1:3210`.
4. O remetente é compartilhado. Apenas ADMIN, IDs listados em `WHATSAPP_ALLOWED_USER_IDS` ou e-mails em `WHATSAPP_ALLOWED_USER_EMAILS` podem conectar e enviar. Autorize apenas quem deve controlar esse WhatsApp.
5. Execute `npm start` nesta pasta e reinicie o BizPeek. Nos leads, abra “WhatsApp”, conecte e leia o QR Code em WhatsApp → Aparelhos conectados → Conectar aparelho.
6. Revise o número e a mensagem antes de enviar. As respostas chegam no seu próprio WhatsApp.

Chrome/Edge costuma ser detectado automaticamente no Windows. Se necessário, configure `WHATSAPP_BROWSER_PATH` com o executável completo. O processo mantém o sandbox do navegador.

## Dados e operação

O serviço escuta somente `127.0.0.1`; não abra a porta para a internet. O segredo fica no servidor, nunca no navegador do usuário. `.data/auth` guarda a sessão do WhatsApp e deve ser protegida como uma credencial. Não envie `.env` nem `.data` para o Git.

Desconectar pelo BizPeek encerra a sessão vinculada. Parar o serviço conserva a sessão para a próxima inicialização, que só conecta após você clicar em conectar. Para revogar de imediato, use “Aparelhos conectados” no celular.

O histórico de proteção contra duplicidade fica em `.data/claims.json`. Uma tentativa incerta nunca é repetida automaticamente; confira a conversa antes de criar um novo envio. Claims pendentes viram incertos após reinício. O cache guarda até 10.000 tentativas e só expira resultados terminais após 30 dias. O CRM mantém sua própria proteção permanente por identificador. “Enviado” significa aceito pelo cliente WhatsApp, sem confirmação de entrega ou leitura.

O envio pelo BizPeek tem limite padrão de 30 tentativas por usuário/dia UTC, ajustável por `WHATSAPP_DAILY_LIMIT` até 100. Isso não altera os limites do WhatsApp nem garante que a conta não será restringida.

## Verificação sem mensagens reais

`npm test` usa cliente simulado e servidor HTTP local em porta temporária. Não abre o Chrome, não conecta a conta e não envia mensagens reais.

Referências: [guia de autenticação](https://wwebjs.dev/guide/creating-your-bot/authentication.html), [API Client](https://docs.wwebjs.dev/Client.html), [projeto](https://github.com/wwebjs/whatsapp-web.js).
