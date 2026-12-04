# Chapa

Plataforma de perfis com links, avatar, temas e música. A interface, a API Express e os comandos administrativos usam TypeScript. O banco é PostgreSQL no Supabase. O login por nome de usuário mantém o formato de senha e o cookie compatíveis com a versão SQLite.

## Executar

Use Node.js 24 ou superior, npm e FFmpeg no PATH para converter músicas. Na raiz do projeto:

```sh
npm ci
cp .env.example .env
```

No PowerShell, use `Copy-Item .env.example .env`. Em `.env`, configure `DATABASE_URL` com a URI do painel **Connect** do projeto **chapa**. Escolha a conexão direta ou o **Session pooler** quando o servidor precisar de IPv4. Substitua o marcador da senha pela senha do banco, codificando caracteres especiais para URL. Também é possível fornecer a URI na variável de servidor `SUPABASE_DB_URL`. Para certificados emitidos por uma CA privada, preencha `DATABASE_CA` com o certificado raiz fornecido pelo projeto.

```sh
npm run db:migrate
npm run build
npm start
```

Abra `http://localhost:3000`. O projeto provisionado na região São Paulo já contém a migração. O comando reconhece migrações aplicadas. As tabelas ficam no esquema privado `chapa`, com RLS ativo. A conexão e as credenciais ficam no servidor. O navegador usa a API de mesma origem.

Em produção, faça o build antes de instalar apenas as dependências de execução, configure `APP_ORIGIN` com o endereço HTTPS e `NODE_ENV=production`. Ajuste `HOST` se a hospedagem exigir escuta em `0.0.0.0`. Atrás de um proxy, use `TRUST_PROXY` com os endereços ou faixas do proxy conhecido.

## Hospedar no Render

[Publicar o Chapa no Render](https://render.com/deploy?repo=https://github.com/agorismo/chapa)

O arquivo `render.yaml` configura um serviço web gratuito na Virgínia, com publicação automática da branch `main`. O runtime Node inclui o FFmpeg. O servidor consulta o banco antes de começar a aceitar conexões.

Na criação do serviço, preencha o segredo `DATABASE_URL` com a URI **Session pooler** do painel **Connect** do projeto Chapa no Supabase, na porta 5432. Use a senha do banco codificada para URL. Se a conexão exigir a CA do projeto, adicione o PEM em `DATABASE_CA` no Render. A aplicação usa o endereço HTTPS atribuído pelo Render. Se adotar um domínio próprio, configure `APP_ORIGIN` com esse endereço.

O plano gratuito entra em repouso após 15 minutos sem tráfego. Para confirmar e-mails ou recuperar senhas, configure um remetente e um serviço SMTP que aceite STARTTLS na porta 2525. As portas 25, 465 e 587 têm bloqueio de saída nesse plano.

## Contas e publicação

- O cadastro libera o editor. Depois de confirmar o e-mail, o perfil pode ser aprovado no painel de moderação. Editar links, texto ou avatar devolve o perfil à revisão.
- Para confirmação e recuperação de senha, configure `SMTP_URL` e `MAIL_FROM` com um remetente autorizado. Os links usam a origem configurada e expiram em 30 minutos.
- Para habilitar o primeiro administrador, confirme o e-mail da conta e execute `npm run admin -- grant usuario`. Entre novamente e abra `/admin`. Para remover o papel, use `npm run admin -- revoke usuario`.
- Para ativar o Premium, configure `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID` de um preço recorrente e `STRIPE_WEBHOOK_SECRET`. Configure o portal do cliente na Stripe e cadastre o endpoint HTTPS `/api/billing/webhook` para `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid` e `invoice.payment_failed`.
- A música Premium aceita MP3 de até 12 MB, converte até três minutos e exige aprovação própria. Avatares e áudio ficam no PostgreSQL e passam pela API, que verifica a visibilidade a cada solicitação. Ao excluir uma conta, o servidor encerra as sessões, oculta o perfil e processa o cancelamento da cobrança antes de remover os dados.

## Importar a versão SQLite deste repositório

Pare as gravações da versão antiga e faça um backup consistente de `data/app.sqlite`. Com a migração aplicada a um banco de destino ainda sem contas:

```sh
npm run db:import -- /caminho/app.sqlite
```

O importador abre o SQLite em modo de leitura e transfere usuários, hashes de senha, dados do perfil, links na ordem original, avatares e sessões válidas em uma transação. Os perfis públicos existentes continuam públicos até a próxima edição. A mesma cópia pode ser reprocessada. Esquemas diferentes e destinos que já têm outras contas interrompem a importação.

## Verificar

```sh
npm run check
npm test
```

A suíte sobe PostgreSQL 17 temporário e um servidor SMTP de teste, exercita a API via HTTP e encerra os serviços ao terminar. O teste de música requer FFmpeg com o codificador `libmp3lame`. Os testes de Premium simulam a concessão de acesso. A integração financeira de ponta a ponta requer as credenciais de teste da sua conta Stripe.
