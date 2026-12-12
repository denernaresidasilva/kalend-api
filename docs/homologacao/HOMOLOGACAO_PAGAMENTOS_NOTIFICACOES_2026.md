# Homologação de pagamentos e notificações · 12/12/2026

Lote de integridade financeira e transporte. A cobrança SaaS usa contratos e credenciais globais. O clube de serviços usa acordo, credencial Mercado Pago, webhook por estabelecimento e ledger próprios. O compartilhamento da leitura paginada do provedor preserva as duas origens.

## Cobrança SaaS

- **Mercado Pago.** Checkout hospedado e assinaturas via `/preapproval`. A conciliação usa páginas de até 15 faturas, confirma o contrato de cada fatura, consulta o pagamento e confere o ID e qualquer vínculo de contrato devolvido pelo pagamento. O webhook vincula a assinatura HMAC ao identificador da requisição e confirma os recursos pela API. Fixtures cobrem duas páginas, assinatura inválida, contrato divergente e conflito entre fatura e pagamento. O checkout SaaS e o do clube exigem contas de teste e recebedores independentes na homologação. [API de assinaturas](https://www.mercadopago.com.br/developers/pt/reference/online-payments/subscriptions/overview) · [Busca paginada de faturas](https://www.mercadopago.com.br/developers/pt/reference/online-payments/subscriptions/authorized-payment-search/get) · [Teste oficial](https://www.mercadopago.com.br/developers/pt/docs/subscriptions/integration-test/payment-approval).
- **Stripe.** Checkout hospedado, assinatura e confirmação de cobrança com segregação de ambiente e idempotência. Alterações pagas de plano e adicionais usam a capacidade habilitada explicitamente no Stripe em sandbox. As fixtures verificam proteção do contrato base, aplicação após pagamento, concorrência e reversão. A habilitação e a operação no modo teste da conta do projeto permanecem pendentes. [Webhooks](https://docs.stripe.com/webhooks) · [Testes de assinaturas](https://docs.stripe.com/billing/testing).
- **Asaas.** Cobrança avulsa e recorrência consultam o recurso autenticado. Um aviso atrasado de chargeback agora preserva o resultado consultado. Se o estado consultado for de disputa, o backend mantém a revogação mesmo quando a notificação recebida é uma aprovação antiga. A rotina de configuração do adaptador inclui os três eventos de chargeback. O cadastro ativo precisa ser conferido no painel de sandbox para confirmar a assinatura desses eventos. Fixtures exercitam os dois sentidos de atraso. [Eventos de cobrança](https://docs.asaas.com/docs/payment-events) · [Teste oficial de chargeback](https://docs.asaas.com/docs/testando-em-sandbox).
- **PagBank.** O código distingue Checkout e API de Pagamentos Recorrentes, com credencial de recorrência explícita. Há fixtures de assinatura, consulta e estorno. A evidência histórica de checkout oficial está limitada à criação/abertura. Falta comprovar a entrega e autenticação dos eventos da modalidade efetivamente habilitada, assim como liquidação, recorrência e estorno. [Checkout recorrente](https://developer.pagbank.com.br/docs/checkout) · [Webhooks de assinaturas](https://developer.pagbank.com.br/reference/webhooks-assinaturas) · [Autenticidade de notificações do Checkout](https://developer.pagbank.com.br/reference/validacao-de-autenticidade).

As requisições dos gateways usam destinos fixos HTTPS e timeout de 15 segundos. Os testes exercitam respostas inconsistentes e falhas do provedor. O comportamento sob limite de taxa, a evolução dos estados em contas reais de teste e a capacidade comercial de cada modalidade permanecem pendentes de evidência externa. A entrada de cartão ocorre no checkout do provedor nos fluxos exercitados.

## Clube de serviços

- A conciliação reaproveita a paginação validada do Mercado Pago, com credencial da empresa e referência obrigatória do `ClubAgreement`. Uma tentativa paga é vinculada ao ciclo esperado antes de liberar seus créditos.
- A migration `20261212190000_club_reversal_before_settlement` permite registrar estorno confirmado do Mercado Pago anterior à liquidação local. A cobrança fica com `paidAt` vazio, sem carteira ou sessões. Reentrega ou aprovação atrasada da mesma referência não libera o ciclo. Uma nova cobrança confirmada pode financiar o ciclo uma vez. O índice único por ciclo pago e as proteções do ledger continuam ativos.
- A aprovação por cartão agora enfileira uma confirmação por pagamento, respeitando template, consentimento, titular e estabelecimento. A comunicação de cartão é da empresa, sem filial inventada. Se o cartão for estornado antes do envio, o worker invalida o fato. A confirmação via PDV continua vinculada à origem da comanda.
- O teste PostgreSQL com webhook HTTP assinado exercita recusa, regularização concorrente, isolamento multiempresa, estorno e carteira. O novo teste exercita estorno integral e parcial antes de aprovações concorrentes. A homologação de recebíveis, troca de cartão e renovação pelo provedor permanece pendente.

## Comunicação e experiência Web

- O worker verifica o template efetivo novamente antes do transporte, inclusive se uma substituição da empresa foi criada após o enfileiramento. Mudanças ficam registradas como `SKIPPED`, com descarte do conteúdo pendente. A filtragem por empresa nas consultas SQL usa identificadores UUID tipados.
- O teste nativo parte de um pagamento aprovado concorrentemente, passa pela outbox, pela caixa interna e pelo worker, e grava `ACCEPTED` com o identificador do transporte controlado. O mesmo teste comprova o descarte quando a empresa desabilita o canal após a expansão. O envio no provedor externo e o recebimento no dispositivo ficam pendentes.
- **E-mail.** SMTP e Gmail estão implementados, com fixtures de transporte. A validação oficial exige caixa de teste, credencial de teste e destinatário autorizado. [Gmail API](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send).
- **WhatsApp.** Evolution tem testes de instância, webhook e transporte por fixture. É necessário disponibilizar instância de QA isolada e número de teste consentido. O código também contém integração Meta, cuja recepção oficial deve ser comprovada separadamente se o canal for selecionado. [Evolution API v2](https://doc.evolution-api.com/v2/api-reference/message-controller/send-text).
- **Push e caixa interna.** Há testes de permissão, vínculo de dispositivo, entrega controlada, tentativas e estados finais. A prova em PWA instalada com dispositivo autorizado está pendente. A regressão Web cobre conta e papéis, contrato comercial, recuperação, notificações, trial e design. A regressão Web foi executada sobre `d069c3b`.

## Matriz de evidências

| Fluxo | Unitário | HTTP E2E | PostgreSQL 16 | Fixture | Sandbox oficial deste lote | DEV autenticado deste lote | PROD |
| --- | --- | --- | --- | --- | --- | --- | --- |
| SaaS, direito de acesso, cobrança base e adicionais | Aprovado | Aprovado | Aprovado | Aprovada | Pendente | Pendente | Pendente |
| Clube de serviços, cobrança, estorno e crédito | Aprovado no escopo disponível | Webhook assinado | Aprovado | Aprovada | Pendente | Pendente | Pendente |
| Caixa interna e worker de cobrança | Aprovado | Aprovado | Aprovado | Transporte controlado | Não se aplica à caixa interna | Pendente | Pendente |
| Evolution, SMTP, Gmail e Push | Aprovado no escopo dos transportes testados | Aprovado no escopo disponível | Aprovado para o worker e o isolamento | Aprovada | Pendente por canal | Pendente | Pendente |
| Web e PWA | Aprovado | Navegador com fixtures | Aprovado no smoke integrado local | Aprovada | Pendente para provedores | Pendente | Pendente |

A suíte da API passou em 1.060 testes unitários, 261 testes HTTP E2E, 296 testes PostgreSQL nativos e 14 testes de release. A repetição dirigida após a inclusão da notificação de clube passou em 107 testes nativos. O ensaio de release restaurou e verificou 125 tabelas do ledger 64 em PostgreSQL 16.16 e comprovou a aplicação da migration 65, os checksums e o catálogo. Lint, build e auditoria das dependências da API e do Web passaram. O navegador Web executou seis grupos de fixtures e os sete testes de release do Web passaram. O smoke integrado com API, Web e PostgreSQL efêmero concluiu sete jornadas, incluindo os seis papéis e recuperação de senha via SMTP de loopback, e executou 13 módulos complementares. Foram registrados zero erros nas jornadas.

O teste HTTP específico do Asaas comprova recusa de token inválido, revogação por disputa apesar de evento antigo de aprovação, recuperação com liquidação consultada e deduplicação da notificação atrasada.

## O que ainda precisa de evidência comercial

1. Duas contas de teste Mercado Pago autorizadas, comprador e recebedor de teste e segredos de webhook por origem. Confirmar checkout, primeira liquidação, renovação, recusa, regularização, troca de cartão e estorno com eventos entregues de verdade ao endereço DEV autorizado.
2. Contas oficiais de teste Stripe, Asaas ou PagBank para as modalidades que serão oferecidas. Exercitar disputa, reenvio, reconciliação, limites do provedor e diferenças entre modalidades. No Stripe, confirmar alteração paga, recusa, downgrade e cancelamento com ciclo real de teste.
3. Instância Evolution QA, conta de teste SMTP/Gmail e dispositivo Push dedicado. Demonstrar aceite e resultado observável por canal, preferência e consentimento. A matriz deste lote não comprova a cobertura completa de eventos comerciais e operacionais. Faltam provas específicas para aviso de vencimento, alterações de plano, cancelamento e estorno, lembretes, pós-atendimento e campanhas.
4. Exercitar as jornadas integradas de cada papel no DEV autenticado após a publicação. Permanecem pendentes a homologação oficial e a liberação comercial. Nenhum teste deste lote realizou cobrança ou envio a destinatários reais.

## Publicação

Commits funcionais em `develop` local.

- `141bfbcbf2bb2ed5742ca8a0bb49786f28c2480b` · conciliação, estorno fora de ordem, migration e confirmação do clube.
- `f991ecab72ee97376dde1233685dadf33606c3d5` · revalidação de preferências antes do transporte.
- `a3b0f7e` · regressão HTTP do webhook Asaas.

A base confirmada em health é API `0c0db5b44b2571b44068f2267bb267faa7cdeb25` e Web `d069c3b91193816087e700b8f3e59f904efd0955`. Os jobs anteriores de qualidade e deploy passaram. O ledger confirmado pelo deploy anterior contém 64 migrations, com digest `3247e4f64d86938426e4f3f634881550be23329bafabae729f00c38557c03404`. O backup daquele deploy foi capturado antes da migration 64. [Actions API](https://github.com/denernaresidasilva/kalend-api/actions/runs/49025948079) · [Actions Web](https://github.com/denernaresidasilva/kalend-web/actions/runs/49025791394).

A candidata local tem 65 migrations, com digest `e5030c0c9163408b1bdb891d56fe7fee00926c91336c685461d34b6fb923921e`. A comparação estrutural encontrou apenas a mudança prevista em `ClientCyclePayment.club_payment_valid`. A autorização existente para captura no DEV cobre a transição 63 → 64. A publicação da nova candidata exige backup recuperável e restaurado que corresponda ao ledger 64.
