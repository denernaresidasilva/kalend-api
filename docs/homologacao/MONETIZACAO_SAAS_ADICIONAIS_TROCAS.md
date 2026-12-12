# Adicionais e alterações da assinatura SaaS

## Regras implementadas

- A administração global configura uma oferta por plano, código e periodicidade em
  `POST /billing/addon-offers/:planId`. Cada oferta tem preço inteiro em centavos
  e quantidade máxima. Os preços comerciais precisam ser cadastrados pela operação.
- O gestor da empresa consulta histórico, cota, contrata e encerra alterações
  em `/billing/amendments`. A cotação usa o período pago comprovado pelo ledger.
  A confirmação compara o valor cotado e registra a cobrança antes do checkout.
  As condições contratuais gravadas são imutáveis e vinculadas à assinatura e à empresa.
- Profissionais, clientes, filiais e módulos elegíveis têm compras avulsas
  proporcionais ao restante do ciclo mensal ou anual. Uma aprovação verificada
  libera o benefício até o fim do período. O estorno integral remove o direito
  adicional. O estorno parcial aparece no histórico e mantém a quantidade até
  revisão. Encerrar adicional pago registra a solicitação e respeita a vigência.
  O adicional pode ser contratado novamente no próximo ciclo.
- Para contratos pré-pagos sem mandato automático, o upgrade no ciclo corrente
  cobra a diferença entre o débito proporcional do destino e o crédito
  proporcional do período original. O upgrade preserva os módulos e os limites
  existentes. O preço original e o contrato base permanecem no ledger.
- A troca, inclusive downgrade, pode ser pré-paga para o próximo ciclo,
  na mesma periodicidade. O plano anterior mantém a vigência adquirida.
  O checkout verifica a capacidade do destino e, havendo uma troca futura
  pendente ou paga, novas admissões respeitam também a capacidade contratada.
- Recusa preserva o plano e os limites ativos. Um checkout recusado mas ainda
  reusável continua vinculado ao mesmo pedido remoto. Evento repetido não
  cria outro efeito. A verificação de expiração libera uma tentativa nova.
  Encerramento local de checkout só é possível enquanto o pedido ainda não
  foi enviado ao provedor. Troca futura paga exige estorno verificado para
  retirar o período adquirido. Não há comando de estorno neste módulo.
- A primeira integração comercial usa cobrança avulsa hospedada com cartão
  Stripe, restrita a SANDBOX, credencial de teste, webhook configurado e
  habilitação explícita `SAAS_AMENDMENTS_SANDBOX=true`. A interface fica
  disponível conforme o estado retornado pela API. Adicionais não alteram
  o mandato da assinatura base. Alterações de preço dentro de mandatos
  recorrentes continuam pendentes de implementação por provedor.

Referências da implementação: [Stripe Checkout](https://docs.stripe.com/api/checkout/sessions/create),
[idempotência](https://docs.stripe.com/api/idempotent_requests),
[prorrata](https://docs.stripe.com/billing/subscriptions/prorations) e
[atualizações condicionais](https://docs.stripe.com/billing/subscriptions/pending-updates).

## Matriz de homologação

| Fluxo | Implementado | Validado com fixtures | Sandbox oficial deste lote | Produção |
| --- | --- | --- | --- | --- |
| Stripe avulso de adicionais e troca de plano | Sim, feature flag e sandbox obrigatório | PostgreSQL, Stripe simulado, assinatura de webhook, reentrega, recusa, estorno e expiração | Pendente de conta de teste dedicada, credenciais e webhook da Stripe autorizados | Pendente |
| Mutação do preço ou itens de contrato recorrente | Pendente | Pendente | Pendente de validação do contrato e das capacidades de cada adaptador | Pendente |
| Mercado Pago, PagBank e Asaas para os novos pedidos | Os adaptadores SaaS anteriores permanecem disponíveis nos respectivos fluxos existentes | Os testes dos adaptadores existentes usam fixtures | Nenhuma homologação nova de adicionais ou trocas | Pendente |
| Notificações transacionais de operações | Outbox, consentimentos, provedores e retry existentes. As novas alterações SaaS apresentam estado na conta | Fixtures de comunicação, isolamento de worker e SMTP loopback | Pendente de endpoints e destinatários de teste explicitamente autorizados | Pendente |

Para reproduzir o ensaio local, executar os testes de adaptadores, a suíte
`test:release`, `test:e2e` e `test:native` em PostgreSQL 16 efêmero. O ensaio
do sandbox oficial exige uma empresa de teste isolada, conta Stripe de teste,
chave e segredo de webhook de teste. A matriz inclui aprovação, recusa,
reentrega, expiração, estorno integral e confirmação de que limites e direitos
mudam uma única vez. Para entrega de notificações, usar o sink SMTP loopback
ou destinatário, tenant e dispositivo de QA explicitamente autorizados.
Consultar [ambiente de teste Stripe](https://docs.stripe.com/testing) e
[eventos Checkout](https://docs.stripe.com/api/events/types#event_types-checkout.session.expired).

A migration 64 é aditiva. A dispensa de backup existente cobre somente a
candidata anterior de 63 migrations. A publicação da API depende da prova de
restauração DEV exigida pelo gate. Nenhuma configuração de gateway, backup
ou destinatário real foi alterada nesta sessão.
