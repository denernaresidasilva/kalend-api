# Páginas do Sistema e funil comercial

## Rotas e responsabilidades

| Jornada | Rota Web | Fonte |
| --- | --- | --- |
| Venda do Kalend | `/lp` | Conteúdo publicado em `GET /public/system-pages/sales` e catálogo em `GET /plans/public` |
| Planos e preços | `/planos` | Planos SaaS ativos e públicos, limites, adicionais habilitados e oferta elegível |
| Cadastro e teste | `/lp#planos` | Modal existente e `POST /auth/trial-signup`, com novo identificador idempotente |
| Contratação e confirmação | `/conta/planos` e `/conta/regularizar` | Checkout autenticado existente e confirmação por pagamento verificado |
| Login, primeiro acesso e recuperação | `/`, `/onboarding` e `/recuperar-senha` | Autenticação e acesso comercial existentes |
| Termos e privacidade | `/termos` e `/privacidade` | Rotas legais existentes |
| Gestão e log | `/super-admin/paginas` e `/super-admin/logs` | APIs de Super Admin. A Central inclui auditoria correlacionada e links para webhooks e comunicação |

O catálogo administrativo cobre as rotas comerciais, legais e de conta acima. A landing é editável. As páginas legais e transacionais são inventariadas e mantêm suas implementações próprias.

## Controle editorial e comercial

A landing aceita texto, benefícios, funcionalidades, FAQ, depoimentos, visibilidade de seções, um CTA principal, título SEO e descrição. Imagem e vídeo usam arquivos estáticos no diretório publicado `/commercial/`; incluir os caminhos aprovados em `SYSTEM_PAGE_MEDIA_PATHS`, separados por vírgulas, após conferir os arquivos no Web. A publicação recusa caminhos fora desse inventário e destinos desconhecidos ou ocultos. A prévia tem larguras desktop e mobile. Cada nova publicação cria uma versão com autor e horário. Restaurar uma versão cria um rascunho; a publicação continua explícita.

A oferta usa preços, limites e recursos do plano SaaS existente. O Super Admin controla nome, plano, vigência, duração, pausa, limite de ativações e comportamento de vencimento. Um plano com campanhas cadastradas só aceita teste por oferta vigente. Pausar ou esgotar uma campanha bloqueia novas ativações. O vencimento e a política são registrados na adesão, sem reescrever contratos vigentes nem autorizar cobrança automática. A elegibilidade usa a unicidade de e-mail normalizado e os limites existentes por IP e e-mail. A variante com cartão no início é rejeitada enquanto faltar um fluxo de mandato validado.

O cadastro para contratar cria uma conta de recuperação, sem período gratuito ou direito operacional. Após login, o proprietário pode escolher o plano e confirmar o checkout. A API de cobrança continua validando preço, capacidade e gateway. O mesmo identificador de cadastro recupera a empresa já criada apenas com a mesma credencial validada. Operações com oferta, vínculo, consentimento e outbox são transacionais.

## Métricas e logs

Contagens de navegação consideram consentimento. A desistência é apresentada como início medido sem conclusão após 24 horas, e o worker elimina telemetria de navegação com mais de 90 dias em lotes. A confirmação e a conversão vêm da evidência financeira aplicada, com classificação sandbox/produção. A medição começa com esta versão; os contratos antigos não são reclassificados retroativamente. Os logs comerciais não incluem payload de webhook, dados de cartão, senha, contatos ou conteúdo do cadastro. Cada cadeia tem um UUID para consulta correlacionada. A auditoria de alterações registra o administrador.

## Roteiro para DEV após publicação

1. Acessar como Super Admin. Procurar e filtrar as rotas cadastradas. Confirmar que um usuário comum recebe HTTP 403 ao tentar editar página, oferta ou preço.
2. Salvar um rascunho com CTA, FAQ, SEO e depoimento. Conferir as prévias desktop e mobile. Provar que a landing pública só muda após publicar. Despublicar, restaurar a versão em rascunho e publicar novamente. Conferir histórico e autor.
3. Criar uma oferta de teste para plano ativo e público de QA. Definir prazo curto e limite. Abrir o cadastro na landing e repetir a submissão. Confirmar empresa, proprietário, intervalo, acesso e um único evento de boas-vindas observável em transporte controlado.
4. Esgotar ou pausar a oferta. Confirmar recusa de nova inscrição e preservar teste já concedido. Expirar a empresa QA e conferir a oferta de assinatura e o destino de checkout escolhido.
5. Em fase de sandbox autorizada, criar checkout e confirmar pagamento por webhook. Verificar estado pendente, confirmação, reentrega, benefício concedido uma vez e conversão no funil. Abrir a Central de Logs pelo ID de correlação. Realizar uma recusa controlada para comprovar o caminho de erro.
6. Recusar medição no navegador e verificar ausência de eventos de navegação. Aceitar, repetir a jornada e verificar contagens consentidas e o agrupamento financeiro separado.

## Publicação

A migration `20261213130000_system_pages_funnel` é aditiva e mantém a proteção de ofertas durante rollback do código. O ensaio efêmero restaurou 125 tabelas com ledger 65 e verificou a candidata com ledger 66 e digest `86c81a77fcef87f3a57d5fbdc7872a0e9c7525633b277a36252b797f98d769d1`. A publicação DEV depende de prova restaurada atual do ledger 65. A captura automática atualmente autorizada cobre os pares anteriores. Publicar primeiro a API e só então o Web.
