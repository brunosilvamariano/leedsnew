# WhatsApp online

O daemon `whatsapp` mantém um Chromium e uma sessão WhatsApp Web na Vercel. Não usa a API oficial e não sincroniza respostas. As rotas autenticadas do Bizpeek usam uma caixa de saída no PostgreSQL; o daemon não recebe conexões públicas.

Em produção Vercel, a conexão usa o modo online automaticamente. Fora da Vercel, `WHATSAPP_MODE=cloud` habilita esse modo. `DATABASE_URL` e `BETTER_AUTH_SECRET` são fornecidos pelo ambiente do projeto. Não copie o `.env` local para produção. O segredo de autenticação deriva uma chave exclusiva para criptografar o arquivo de sessão com AES-256-GCM; trocar esse segredo pode exigir vincular o WhatsApp novamente.

Abra `/whatsapp`, clique em **Conectar WhatsApp** e escaneie o QR code. É um remetente compartilhado, restrito aos administradores ou contas explicitamente autorizadas. O estado, QR temporário, pedidos de conexão e fila usam tabelas próprias, fora dos registros privados carregados pelo navegador. O QR expira. Desconectar remove a sessão remota e encerra o navegador.

Uma lease no banco evita duas instâncias controlando a conta durante uma publicação. O envio é reservado antes do efeito externo. Pedidos já iniciados e sem confirmação ficam incertos após reinício e nunca são repetidos automaticamente. O worker confere o bloqueio, etapa, número e estado da conexão antes de enviar. O histórico e o retorno são gravados na mesma transação da conclusão conhecida, mesmo se o navegador do usuário fechar.

O plano Hobby oferece uma cota mensal de memória provisionada e CPU. Esta configuração usa uma instância de 1 GiB; ela não garante um mês inteiro de operação contínua na cota gratuita. A Vercel pausa daemons quando a cota acaba. Nenhum upgrade pago é realizado pelo projeto. Consulte [limites atuais](https://vercel.com/docs/daemons/limits). Mudanças do WhatsApp podem interromper a integração não oficial.

Verificação: `npm test` nesta pasta valida criptografia e integridade. `scripts/test-cloud-database.mjs` requer banco local temporário explicitamente separado; gera QR com navegador real sem conectar conta nem enviar mensagens. A imagem é construída com `docker build worker/whatsapp`.
