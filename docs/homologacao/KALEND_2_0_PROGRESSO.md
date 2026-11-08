# KALEND 2.0 — progresso

Índice reconciliado com a auditoria de 06/11/2026. Base local pós-auditoria: API `e261ebd`, Web `18634eb`; alterações atuais ainda não publicadas. Os SHAs/Actions abaixo são evidências históricas de jornadas delimitadas. PROD/main fora do escopo. Continuidade atual em [IMPLEMENTACAO_POS_AUDITORIA_PROGRESSO.md](IMPLEMENTACAO_POS_AUDITORIA_PROGRESSO.md).

| Fase | Módulo | Estado |
|---|---|---|
| 1 | Lista de espera inteligente | HOMOLOGADA EM DEV |
| 2 | Confirmação, comparecimento e sinal | CONFIRMAÇÃO/REAGENDAMENTO HOMOLOGADOS EM DEV; SINAL DEPENDÊNCIA EXTERNA — evidência na fase 2 |
| 3 | Assistente IA WhatsApp | DEPENDÊNCIA EXTERNA |
| 4 | Pacotes e assinaturas de clientes | PUBLICADA EM DEV |
| 5 | Cartão-presente | HOMOLOGADA EM DEV |
| 6 | Estoque | PUBLICADO EM DEV, NÃO HOMOLOGADO INTEGRALMENTE — fase 6 e K-08 |
| 7 | Inteligência do negócio | IMPLEMENTAÇÃO LOCAL EM VALIDAÇÃO; despesas/fluxo/contribuição — registro pós-auditoria 9 |
| 8 | Atribuição de campanhas | IMPLEMENTADA E TESTADA LOCALMENTE; NÃO PUBLICADA — pós-auditoria 07/11 |
| 9 | Múltiplas unidades | FUNDAÇÃO LOCAL EM DESENVOLVIMENTO; adicionais bloqueados até escopo operacional completo — registro18 |
| 10 | Widget de agendamento | IMPLEMENTADO E TESTADO LOCALMENTE; NÃO PUBLICADO — pós-auditoria 07/11 |
| 11 | Anamnese e documentos | FORMULÁRIOS/CONSENTIMENTO/DOCUMENTO JSON PRIVADO TESTADOS LOCALMENTE — registro14; anexos/assinatura qualificada pendentes |
| 12 | Avaliações | IMPLEMENTADAS E TESTADAS LOCALMENTE; NÃO PUBLICADAS — pós-auditoria registro10 |
| 13 | Recursos compartilhados | AGENDA E OCUPAÇÃO PDV IMPLEMENTADAS/TESTADAS LOCALMENTE; NÃO PUBLICADAS — registro13 |
| 14 | Evolução PWA | OFFLINE PÚBLICO/PRIVACIDADE/ATUALIZAÇÃO ENTRE ABAS TESTADOS LOCALMENTE — registro15; hardware/Push externos pendentes |
| 15 | Monetização por plano | DIREITOS DE MÓDULOS E FORMULÁRIOS TESTADOS LOCALMENTE; ADICIONAIS/FRANQUIAS PENDENTES |
| 16 | Experiência visual | NÃO INICIADA |
| 17 | Testes integrados | EM DESENVOLVIMENTO |
| 18 | Git e publicação | EM DESENVOLVIMENTO |
| 19 | Organização da execução | EM DESENVOLVIMENTO |
| 20 | Relatórios | EM DESENVOLVIMENTO |

Os estados acima referem-se às expansões 2.0 e não certificam os módulos operacionais anteriores. A matriz da auditoria delimita funcionalidades, evidências e lacunas. Compilação não equivale a homologação. Integrações externas sem credenciais/evidências serão registradas como DEPENDÊNCIA EXTERNA.

## Fase 1

Em implementação: cadastro público e autenticado, preferências de serviço/profissional/datas/horários, prioridade FIFO, oportunidades temporárias sem reserva exclusiva, conversão via agenda existente, consentimento revalidado, indicadores e cancelamento. Templates desativados por padrão. Envio externo não homologado.

### Implementação local da fase 1

- Models: WaitlistSettings, WaitlistEntry e WaitlistOpportunity; migration aditiva `20261106120000_intelligent_waitlist`, FKs compostas de tenant, unicidade de oferta ativa por entrada, limites de prazo e status.
- Endpoints públicos: POST `/public/booking/:slug/waitlist`, GET `.../mine`, POST `.../:id/cancel`; autenticação exigida para consulta/cancelamento e conversão. Contatos de cliente ativado não podem ser usados por terceiros.
- Endpoints do estabelecimento: GET `/booking/waitlist`, GET/POST `.../settings`, POST `.../match`. OWNER/ADMIN configuram; recepção consulta; profissional/contador sem acesso à lista de clientes. POST `/booking/requests/:id/cancel` exige operador autorizado e cancelamento prévio de comanda existente.
- Conversão: `/public/booking/:slug/requests` recebe `waitlistOpportunityId`; valida cliente, serviço, profissional, data, expiração e disponibilidade na transação existente. Confirmação registra conversão e pode encerrar a espera compatível.
- Outbox: evento OP_WAITLIST_AVAILABLE, textos por canal desativados inicialmente, link com ID não secreto e autenticação do destinatário; validado novamente antes de envio. Scheduler/worker existentes buscam oportunidades; execução manual disponível ao proprietário. Sem reserva exclusiva ou promessa de entrega. Cadastro não ativado é mantido, com orientação para ativação/consentimento.
- Prioridade FIFO entre entradas compatíveis; busca limitada às próximas 14 datas, até 100 entradas por empresa e 200 consultas de agenda/500 candidatos por lote, no máximo 50 empresas. Os limites de lote não representam homologação de escala; otimização/paginação por cursor permanece necessária para grandes volumes.
- Testes: regressão API (945 aprovações antes dos dois novos casos finais), 33 casos PostgreSQL nativo, 411 Web, builds e lint. Resultado final e DEV serão anexados após publicação, incluindo screenshots.
- Recuperação: backup DEV `booking-release-backup-Vil0DM` restaurado em cluster privado (56 tabelas, 28 migrations, 5 PaymentEvidence); alvo da migration confirmado como kalend_dev/kalend_dev_migrator. Nenhuma mudança em PROD/main ou controles administrativos.

### Homologação DEV da lista de espera — 06/11/2026

API `2692ccb`, Web `590fa30` e correção mobile `a388ca3`; pushes normais em develop, Actions `42199676885`, `42199952363` e `42201899638` aprovados. Quatro jornadas reais aprovadas: cadastro mobile sem oferta de horário ocupado; cancelamento liberando oportunidade única em duas buscas concorrentes; link autenticado convertendo para solicitação/aprovação/agenda; painel do cliente e indicadores do proprietário. Formulário também verificado aberto em 390px sem overflow. Screenshots privados: `/tmp/kalend2-waitlist-{form-mobile,public-mobile,client-mobile,owner-desktop}.png`. JSON sanitizado anexado ao diretório de evidências. Houve correções do teste para seleção por atributo e múltiplos registros de QA; o parsing do corpo pela automação de navegador foi substituído por leitura pela API autenticada, preservando submissão e mensagem de sucesso reais na interface. Nenhum envio externo foi alegado (somente Outbox/Push QA).

## Fase 2 — implementação em andamento

Confirmação opt-in por canal, antecedência, prazo e até três lembretes; links de capacidade com token aleatório de 256 bits, hash na tabela de convites, expiração e uso idempotente. O link é removido da barra após leitura e usa referrer no-referrer. Respostas: confirmar, pedir reagendamento ou cancelar. Reagendamento efetivo é feito pelo operador autorizado, valida disponibilidade e sobreposição em transação, preserva preço/duração acordados e invalida links antigos. Agendamento com comanda ativa exige tratamento no PDV.

Comparecimento registra conclusões legítimas do PDV, cancelamentos, confirmações, pedidos e mudanças de horário e revisões justificadas; histórico imutável e sem classificação punitiva. O padrão sem resposta preserva agendamento; regra de cancelar exige DELIVERED/READ e nenhuma comanda ativa, caso contrário encaminha para revisão. Configuração atual é relida na transação da regra. Push usa somente caminhos internos explicitamente permitidos; dispositivos externos não homologados nesta etapa.

Sinal antecipado: **DEPENDÊNCIA EXTERNA**. Regras por serviço/profissional em rascunho, fixo/percentual com cálculo em centavos e saldo previsto. Contrato de provedor separado de billing SaaS; ativação/cobrança indisponível até existir gateway do estabelecimento homologado. Nenhum crédito no PDV, pagamento real ou integração externa é afirmado. Homologação de cobrança, confirmação financeira, aplicação no PDV e reembolso do sinal continuam pendentes.

### Fase 2 — resultado local e escopo de publicação

953 testes unitários API, 40 testes PostgreSQL nativo e 412 Web aprovados; builds e lint aprovados. Migration aditiva `20261106130000_booking_confirmations`: BookingConfirmationSettings, BookingConfirmation, BookingConfirmationInvitation, BookingAttendanceEvent, BookingScheduleChange e BookingDepositPolicy; histórico e mudanças de horário com trigger de imutabilidade, FKs por tenant, unicidade de convite/etapa e política padrão de sinal.

Rotas Web: `/confirmar-agendamento` (capacidade temporária, sem dados pessoais ou pagamento), painéis de confirmação/comparecimento/sinal no proprietário e comparecimento na recepção. API: POST `/public/booking-confirmation/{view,respond}`; GET/POST `/booking/confirmations/settings`, POST `.../run-due`, GET `.../customers/:id/history`, POST `.../requests/:id/{review,reschedule}`; GET/POST `/booking/deposit-policies` somente OWNER/ADMIN. Reagendamento/revisão também permitem recepção, com justificativa. Histórico não é exposto a contador ou profissional indiscriminadamente.

Backup antes da publicação: `booking-release-backup-uOsX2X`, restaurado com 59 tabelas/29 migrations/5 PaymentEvidence. A fase completa ainda não está homologada: confirmação/reagendamento aguardam DEV; cobrança e aplicação/reembolso do sinal no PDV dependem de homologação de gateway do estabelecimento. Contrato e rascunhos não representam integração financeira concluída.

### Homologação da parte operacional da fase 2 — 06/11/2026

API `c6121fa`, Web `8418aec`; pushes develop/Actions `42203115311` e `42203311730` aprovados. Quatro jornadas reais DEV aprovadas: confirmação pelo link no celular (token removido da URL e referrer protegido), reagendamento transacional/idempotente invalidando o link anterior, cancelamento protegido pela comanda e histórico, rascunho de sinal que rejeita ativação e não credita pagamento. Screenshots `/tmp/kalend2-confirmation-{mobile,owner-desktop}.png`. Contrato de leitura de token exclusivamente na fixture QA foi corrigido no ensaio; tokens/credenciais não estão nas evidências. Confirmações/reagendamento estão **HOMOLOGADOS EM DEV**; cobrança de sinal continua **DEPENDÊNCIA EXTERNA**. A fase 2 completa não está declarada concluída.

## Fase 3 — contrato local de IA

Implementado localmente: settings isolados por empresa, módulo `ai_assistant` exigido no plano vigente, nome/tom/boas-vindas/informações/horário/limites/retenção; interface de provedor e implementação que recusa operação sem provedor configurado. Nenhuma chave foi criada e não há adaptador remoto habilitado.

Ferramentas autorizadas usam BookingsService e permissões existentes: catálogo público, disponibilidade, informações cadastradas, preparo de link/rascunho para solicitação, consulta de pedidos próprios somente com contexto CLIENT autenticado, encaminhamento para contato humano. Ferramentas não executam SQL recebido, pagamentos, descontos ou confirmação de agenda. A classificação do provedor só seleciona ferramentas; preços/horários são retornados pelo backend. Link de rascunho é revalidado na agenda pública e não reserva horário.

Contrato local de classificação com reserva prévia de franquia/custo, teto por chamada, prazo de 12s, limites diários e por plano, chave idempotente e retenção conservadora da reserva em falha incerta. Não armazena a mensagem original. Provedores de teste existem somente nos testes; produção permanece UNCONFIGURED. Métricas de conversas/atribuição são `null` (não disponíveis), verificações locais têm identificação TOOL_PROBE e custos ausentes não são exibidos como zero.

Models: AiAssistantSettings/AiToolAudit; migration `20261106140000_ai_assistant_contract`. API OWNER/ADMIN: GET/POST `/assistant/settings`, GET `/assistant/dashboard`, POST `/assistant/tools` com limitação de taxa. Nenhum endpoint HTTP expõe execução do provedor. Web: `/conta/configuracoes/inteligencia-artificial`; nova página `/conta/configuracoes/agenda` reutiliza componentes já implementados. Super Admin continua decidindo os direitos pelo PlanFeature existente; preços e planos comerciais não são alterados automaticamente.

**DEPENDÊNCIA EXTERNA / trabalho ainda pendente na fase 3:** adaptador remoto de IA, credenciais e homologação; ingestão de mensagens WhatsApp no assistente, consentimento/opt-out por conversa, entrega de respostas e transferência humana operacional, histórico autorizado/limpeza e atribuição de solicitações/agendamentos. O webhook Evolution atual conserva sua validação por instância e ainda não encaminha mensagens ao assistente. Referência oficial do evento [MESSAGES_UPSERT](https://github.com/evolution-foundation/evolution-docs/blob/main/docs/02-Configuration/Webhooks.md). Contrato e configuração não são atendimento por IA concluído.

Testes locais: 956 unitários API, 43 PostgreSQL nativo (incluindo ferramentas reais, isolamento, direitos de plano, prompt malicioso, quotas e idempotência), 412 Web, build/lint aprovados. DEV do contrato aguarda publicação; não existe homologação remota de IA.

### Publicação do contrato de IA — 06/11/2026

API `7355cf2`, Web `3598ed4`; Actions `42205265176` e `42205668550` aprovados. API DEV validou módulo do plano, ferramentas reais, rejeição de ativação sem provedor, rejeição de SQL/pedidos privados sem autenticação própria e isolamento dos indicadores. Interface móvel identificou overflow nas opções de configuração: correção em homologação, sem declarar o ensaio visual aprovado ainda. Plano exclusivo de QA foi criado sem alterar os planos comerciais, somente na assinatura MANUAL/SANDBOX/TRIALING da empresa `qa-booking-*`, e restaurado em seguida. IA remota e canal WhatsApp continuam pendentes; não há conversas ou custos externos homologados.

### Validação visual do contrato de IA — 06/11/2026

Correção mobile Web `d0f42ff` (Actions `42206779678` aprovado). Quatro verificações reais do contrato aprovadas: direitos e ferramentas, isolamento de uso, interface desktop/mobile sem overflow e página de configurações de agenda. Provedor continua indisponível e conversas WhatsApp NÃO HOMOLOGADAS. Plano QA novamente restaurado após o ensaio, sem mudanças nos planos comerciais. Evidências sanitizadas anexadas. Screenshots `/tmp/kalend2-ai-contract-{mobile,desktop}.png`. Commit de preservação dos testes nativos API `d891d03`, Actions `42206778038` aprovado.

## Fase 4A — pacotes de sessões

Implementado localmente: definição imutável/versionável por nova definição, serviços/quantidades, preço, validade, profissionais elegíveis e condições; produto virtual no PosProduct existente, venda atômica com cliente no PDV, liberação após pagamento integral positivo e finalização; sessões individualizadas com seleção/consumo/liberação/restauração auditados. Nenhuma sessão é consumida por solicitação de agenda. Seleção não consome; finalização exige serviço concluído e origem paga/ativa.

A utilização zera a parcela a cobrar do item e referencia o crédito pago; NÃO cria recebimento fictício nem repete receita de caixa. Comissão usa valor econômico alocado da sessão, e fidelidade só considera serviço concluído/financiado. Compra mista exclui o valor antecipado do pacote dos pontos, evitando pontuação dupla no uso. Estorno da compra suspende usos futuros e revisa proporcionalmente comissões/pontos das sessões já consumidas, preservando pagamentos e histórico. Restauração por revisão só em comanda integralmente coberta, sem recebimento de caixa; exige OWNER/ADMIN e motivo, não devolve dinheiro, revisa comissão/pontos e preserva atendimento histórico.

Models: PosPackageDefinition/Service/Professional/Wallet/Session/Use/Movement. Migration `20261106150000_customer_packages`, índices únicos por uso ativo/linha/sessão, FKs por tenant e ledger imutável. Não há migração ou substituição de dados financeiros anteriores. Direitos `packages` exigidos no plano para criação, venda e utilização; não são concedidos automaticamente.

API `/operations/packages`: GET status/definitions/wallets/mine; POST definitions, definitions/:id/deactivate, sales, lines/:id/reserve, uses/:id/release, uses/:id/restore. OWNER/ADMIN gerenciam definições/revisões; recepção vende/seleciona/libera; CLIENT lê apenas seus saldos; profissional/contador não recebem dados de outros clientes. Templates OP_PACKAGE_CREDITED/USED/RESTORED reutilizam Outbox e consentimentos, desativados inicialmente.

Interface: proprietário/recepção em Pacotes e PDV, cliente em Meus pacotes, seleção de saldo por serviço/cliente/profissional e restauração autorizada. Testes locais: 49 cenários PostgreSQL, 961 unitários API, 412 Web, builds/lint aprovados. Cobertura inclui concorrência, saldo, expiração, tenant/cliente, valores em centavos, pagamentos e comissões estornadas e prevenção de pontos duplicados. DEV da fase 4A aguarda publicação.

A fase 4 completa ainda NÃO está concluída: assinaturas/clubes do estabelecimento, ciclos e benefícios recorrentes permanecem pendentes; cobrança recorrente externa depende de gateway do estabelecimento homologado. Nenhuma assinatura SaaS Kalend é reutilizada como assinatura do cliente.

Backup para a fase 4A: `booking-release-backup-OVYNHY`, restaurado com 67 tabelas, 31 migrations e 5 PaymentEvidence; identidade kalend_dev_migrator validada. Fonte de receita de caixa permanece PosReceipt/PosRefund, sem recebimento artificial ao consumir sessão.

### Pacotes — homologação DEV 06/11/2026

API `8379140` (Action `42210319695`) e Web `f77b0cb` (Action `42210989483`), ambos aprovados. Quatro jornadas reais DEV aprovadas: venda mobile liberando cinco sessões somente após pagamento; solicitação/aprovação/atendimento consumindo uma sessão sem novo recebimento; estorno parcial da compra revisando comissão já paga e fidelidade, com SSE profissional; saldos do cliente/proprietário em mobile/desktop sem overflow. Screenshots privados `/tmp/kalend2-packages-{client-mobile,owner-mobile,owner-desktop}.png`. Plano QA exclusivo restaurado após o ensaio; planos comerciais preservados. Evidência sanitizada `evidencias/kalend2-packages-dev-2026-11-06.json`.

### Fase 4B — clubes de clientes: IMPLEMENTADA LOCALMENTE

Renovação **manual no PDV**, ciclos de calendário no fuso da empresa, antecipação paga disponível somente no período correspondente, suspensão/reativação justificada, cancelamento pelo proprietário ou próprio cliente preservando período já pago. Sem consumo de sessões na solicitação. Desconto por serviço somente com benefício financiado vigente; preço acordado preservado na solicitação. Pontos adicionais separados dos pontos sobre serviços realmente pagos, com revisão proporcional após estorno da compra do clube. Taxa de adesão não cria receita duplicada nem comissão fictícia de serviço. Eventos e histórico imutáveis, isolamento por FKs compostas e controles no backend; direitos pelo módulo `packages` existente.

Models novos: PosClientSubscription, PosClientSubscriptionCycle, PosClientSubscriptionEvent. Migration aditiva `20261106160000_client_subscription_cycles`; campos com padrão/nullable preservam pacotes anteriores. Endpoints `/operations/client-subscriptions`, `/mine`, `/:id/change`, `/:id/cancel`, `/reconcile`; ofertas e renovação reutilizam `/operations/packages/{definitions,sales}`. Contador/profissional sem acesso à lista de clientes. Recepção consulta/renova no PDV; mudanças de status somente proprietário/admin e cancelamento próprio pelo cliente. Interface nos painéis existentes. Correção relacionada: confirmação pública agora exibe o fuso do estabelecimento.

Testes locais: 965 unitários API, 55 PostgreSQL nativo, 412 Web; builds aprovados. Resultado final de lint, backup, publicação e jornadas DEV será registrado após conclusão. Cobrança recorrente externa permanece DEPENDÊNCIA EXTERNA, sem gateway de estabelecimento homologado, sem uso de credenciais SaaS. Ciclos pendentes são avisos de renovação manual, não cobranças emitidas.

Recuperação: migration aditiva testada em PostgreSQL descartável. Em falha, preservar as tabelas/histórico, desabilitar novas ofertas/cobranças e corrigir aditivamente; não executar downgrade destrutivo. Backup DEV fresco restaurado será confirmado antes do push. Nunca simular pagamento remoto nem mudar datas DEV para fingir vencimento.

Preflight da fase 4B aprovado: develop sem divergência; migration com identidade exclusiva `kalend_dev_migrator`; backup `booking-release-backup-FqkTno` restaurado em instância temporária privada (74 tabelas, 32 migrations, 5 PaymentEvidence). Lint API sem avisos; 55 testes PostgreSQL repetidos após checks finais da migration, todos aprovados.

### Clubes — homologação da operação manual em DEV

API `cd556c5` / Action `42214082726`; Web `14a1f77` / Action `42214187152`, ambas aprovadas. Quatro jornadas DEV aprovadas: ciclo creditado só após pagamento e isolamento; desconto real de 10% com pontos separados; suspensão/reativação mobile pelo proprietário; cancelamento pelo cliente mantendo período pago, seguido de estorno que reverte somente bônus financiado. A primeira execução antecipou leitura de estado do botão após a resposta; teste corrigido para aguardar renderização e repetido com sucesso. Fixtures anteriores foram canceladas/estornadas exclusivamente na empresa QA. Plano temporário restaurado. Screenshots `/tmp/kalend2-clubs-{owner-mobile,owner-desktop,client-mobile}.png`; evidência sanitizada anexa. Ledger/checksums das cinco migrations 2.0 conferidos, PaymentEvidence permanece 5 total/3 APPLIED. **Pacotes e clubes com renovação manual HOMOLOGADOS EM DEV**. Recorrência por gateway permanece DEPENDÊNCIA EXTERNA; fase 4 completa não é declarada homologada externamente.

## Fase 5 — cartão-presente: IMPLEMENTADA LOCALMENTE

Models PosGiftCard/PosGiftCardMovement; migration aditiva `20261106170000_gift_cards`, enum operacional GIFT_CARD e FKs compostas de tenant. Saldo crédito somente após compra exclusiva integral paga/finalizada. Código aleatório de 192 bits, hash para busca e cifragem AES-GCM com escopo por empresa/cartão no cofre existente; listas e Outbox não expõem código. Exibição autenticada auditada e no-store. Destinatário identificado, mensagem e validade; crédito disponível no painel do cliente. Aviso digital pela infraestrutura existente somente com cliente ativado, canal/consentimento/template habilitados, com revalidação antes de envio; link de painel autenticado, sem segredo. Sem alegação de entrega externa homologada.

API `/operations/gift-cards/{status,mine,sales}`, GET lista, POST `/:id/code`, POST `/sales/:id/redeem`. Owner/admin/recepção vendem/resgatam; cliente vê somente seus cartões/código. Contador/profissional sem acesso ao cadastro ou códigos. Direito válido `gift_cards` exigido para novas vendas/resgates; planos comerciais preservados. Comandas de compra não aceitam itens adicionais/descontos e não podem ser financiadas por outro cartão. Resgate parcial em serviços do destinatário, pagamento dividido com métodos existentes, histórico financeiro e saldo transacionais/idempotentes. Elegibilidade inicial é **somente serviços**, sem produtos/pacotes/clubes, e sem transferência entre pessoas. Regras de elegibilidade fina por serviço continuam evolução possível; não há resgate em agendamento público nesta fase.

Estorno de resgate restaura saldo, sem saque e sem prorrogar validade. Estorno da compra limitado ao saldo ainda não utilizado; para devolver financiamento já consumido é necessário restaurar os resgates correspondentes. Estorno integral encerra cartão; cancelamento de venda não paga não gera crédito. Histórico imutável. Relatório financeiro distingue recebimentos/devoluções externos dos resgates/restaurações internos, sem duplicar dinheiro. Comissões/pontos somente sobre atendimento legítimo e valor financiado; compra isolada não gera pontos de serviço.

Validação local: 967 testes unitários API, 61 PostgreSQL nativo (concorrência, isolamento, permissões, repetição, cancelamento, estorno, expiração, código e consentimento), 412 Web; builds/lint aprovados. Rotas Web reutilizam proprietário/recepção/cliente e PDV, com código ocultável e formulário de resgate. Mobile/desktop e jornadas reais aguardam DEV. Backup `booking-release-backup-zlagAb` restaurado: 77 tabelas, 33 migrations, 5 PaymentEvidence. Migrations aditivas preservam histórico. Recuperação: bloquear novas vendas/resgates e corrigir aditivamente; não remover ledger nem fazer downgrade do enum após movimentações.

### Cartão-presente — homologação DEV

API `67e89fc` / Action `42215819859`, Web `4c36572` / Action `42215822659`, ambas aprovadas. Quatro jornadas reais aprovadas: venda mobile, crédito somente após pagamento e permissões; destinatário autenticado exibe/oculta código; resgate parcial na interface com saldo em dinheiro e atendimento legítimo; estorno restaura saldo sem saque, protege financiamento já usado e relatório não duplica caixa. Screenshots sem código visível: `/tmp/kalend2-gift-cards-{client-mobile,owner-mobile,owner-desktop}.png`. Evidência sanitizada anexa. Plano QA exclusivo restaurado; ledger/checksums das seis migrations 2.0 conferidos, PaymentEvidence preservados 5/3 APPLIED. Sem entrega externa ou cobrança remota alegada.

## Fase 6 — estoque: PUBLICADO EM DEV, NÃO HOMOLOGADO INTEGRALMENTE

Cadastro PosProduct existente ampliado com ativação explícita, saldo físico e mínimo em milésimos da unidade, custo padrão, preço, categoria, código de barras e localização. Produtos antigos permanecem sem controle automático até configuração. Models novos: PosInventoryCategory/Supplier/Lot/Operation/Movement e PosServiceMaterial. Migration `20261106180000_inventory` aditiva, limites/sinais no banco, FKs compostas e histórico de operações/movimentos imutável. Cartões-presente e pacotes não são produtos físicos.

Entradas com fornecedor/lote/custo/validade; consumo interno, ajuste positivo/negativo, perda e inventário por contagem física. Devolução vinculada à saída original com limite e motivo, sem alterar custo/validade histórica. Materiais por serviço, fracionados até 0,001 unidade. Produtos vendidos e materiais são baixados uma única vez na transação de finalização; insuficiência reverte toda a finalização sem gerar comissões/pontos indevidos. FEFO usa lotes válidos por vencimento; negativo é bloqueado. Estorno financeiro não presume devolução física. Controle de unidade preservado após o primeiro lote; desativar exige saldo zero e ausência de receitas de materiais. Transferências entre unidades aguardam fase 9; não há unidade fictícia.

Endpoints `/operations/inventory`, `/references`, `/products/:id`, `/services/:id/materials`, `/movements`, `/movements/:id/restore`. Owner/admin configuram e movimentam; recepção/contador consultam, sem escrita; profissional/cliente sem acesso genérico. Direito `inventory` para novas operações/baixas. Relatório inclui saldo válido, mínimo, custo físico incluindo vencidos, lotes próximos do vencimento, histórico, custo efetivamente consumido por serviço, produtos vendidos e parados em 30 dias. Totais SQL sobre todos os dados; listagens limitadas e identificadas (500 produtos/lotes, 200 movimentos, 1.000 vínculos; rankings 100/20). Grandes volumes/paginação adicional ainda não homologados. Alertas nesta etapa são visuais no painel, sem disparo externo de estoque.

968 testes unitários API, 67 PostgreSQL nativo e 412 Web aprovados; builds/lint aprovados. Backup DEV `booking-release-backup-hZDkaw` restaurado: 79 tabelas, 34 migrations, 5 PaymentEvidence. Preflight/deploy/jornadas/screenshot DEV serão anexados. Recuperação preserva lotes e movimentos; corrigir aditivamente, sem reset/recalcular o passado, e bloquear novas operações caso necessário.

### Reconciliação pós-auditoria — estoque

A auditoria confirmou a publicação do estoque (API `e261ebd`, Web `18634eb`), mas a jornada Playwright parou no seletor de serviço; testes unitários/PG não substituem essa jornada. Consultar K-08 e E09 nos documentos de auditoria. A correção local de acessibilidade do seletor e o novo ambiente QA ainda não promovem o estoque a homologado. Nenhum novo deploy foi executado nesta implementação.

## Fase 10 — widget, implementação pós-auditoria local em 07/11/2026

Configuração real por empresa, direito `booking_widget` no plano, botão incorporável com texto/cor/posição, link e QR Code da agenda pública existente. Migration `20261107100000_booking_widget` aditiva; endpoints autenticados e públicos separados, validação tenant/role/plano, script sem HTML interpretado ou captura de dados do hospedeiro. QR local SVG; UI em `/conta/configuracoes/widget`. Botão abre o agendamento em nova aba, sem duplicar reservas ou depender de cookies em iframe.

3 casos PostgreSQL e 3 jornadas browser reais locais aprovados (QA DKOFZP); módulos de permissões/auditoria e regressões 998 unitários API/257 E2E/157 PG/419 Web no progresso pós-auditoria. Nada publicado nesta retomada, nenhum plano comercial alterado. Não promover fase a HOMOLOGADA EM DEV nem fase 2.0 inteira a concluída. Detalhes, logs e limites em IMPLEMENTACAO_POS_AUDITORIA_PROGRESSO.md.

## Fase 11 — anamnese avançada: implementação local parcial em 08/11/2026

Formulários versionados, atribuição a agendamento, respostas tipadas cifradas, consentimento explícito por profissional, retenção configurada, auditoria de acesso, documento JSON privado e retirada pessoal de consentimento implementados. Native dirigido6/6; navegador4 jornadas aprovadas no cenário full auhzNi; API1012 e Web424 aprovados. Não inclui anexos arbitrários nem assinatura certificada. Nenhuma publicação desta etapa; feature advanced_intake somente habilitada em fixtures QA. Ver progresso pós-auditoria para limites e recuperação aditiva.

## Fase 15 — monetização: ampliação local parcial

Seletor Super Admin usa códigos reais de módulos, incluindo anamnese. Criação/edição e auditoria de planos validadas em2 jornadas browser no cenário full auhzNi; demais adicionais/franquias permanecem pendentes. Nenhuma alteração em planos comerciais existentes nem deploy.
