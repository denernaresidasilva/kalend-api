# Problemas priorizados KALEND 2.0

Data: 06/11/2026. Nenhuma correção executada. Prioridade P0 = exploração crítica/violação imediata comprovada; P1 = bloqueio alto de release; P2 = médio; P3 = baixo. Severidade técnica de advisory não equivale a exploração confirmada. Não foi demonstrado vazamento entre empresas, perda financeira ou RCE. Isso não certifica sua ausência.

28 achados: P0=0, P1=12, P2=14, P3=2. Incluem defeitos, lacunas e riscos; não são 28 vulnerabilidades exploradas.

| ID | Módulo | Prioridade | Severidade | Natureza |
|---|---|---|---|---|
| K-01 | Segurança/API — body-parser em versão afetada por DoS | P1 | ALTA | DEPENDÊNCIA AFETADA COMPROVADA; exploração não executada |
| K-02 | Segurança/Web — Next tem alertas críticos na faixa instalada | P1 | CRÍTICA (advisory); risco aplicado condicionado | ALERTA COMPROVADO; RCE NÃO COMPROVADA |
| K-03 | Segurança/dependências API — Outros cinco pacotes sinalizados no audit de produção | P1 | ALTA/MÉDIA | ALERTAS COMPROVADOS; alcance variável |
| K-04 | Agenda/UX — Solicitações do operador exibem fuso do navegador | P1 | ALTA funcional | DEFEITO COMPROVADO POR CÓDIGO |
| K-05 | Agenda/UX — Dia inicial depende do navegador | P2 | MÉDIA | DEFEITO COMPROVADO POR CÓDIGO |
| K-06 | Agenda/API — Idempotência ignora mudança de payload | P2 | MÉDIA | DEFEITO COMPROVADO POR CÓDIGO |
| K-07 | QA/E2E — Suíte HTTP API não está verde | P2 | MÉDIA | FALHA DE TESTE COMPROVADA AGORA |
| K-08 | QA/Estoque — Homologação parou no seletor exato do serviço | P2 | MÉDIA | DEFEITO DE AUTOMAÇÃO COMPROVADO; FLUXO DEV NÃO HOMOLOGADO |
| K-09 | QA/browser — Scripts browser antigos não rodam como suíte concorrente | P2 | MÉDIA | FALHA DO ENSAIO COMPROVADA; CAUSA COMPLETA NÃO ISOLADA |
| K-10 | DevOps/CI — Deploy não depende de testes/lint/audit | P1 | ALTA | LACUNA COMPROVADA NO WORKFLOW |
| K-11 | DevOps/deploy — Migration antecede build e deploy trabalha no diretório ativo | P1 | ALTA operacional | RISCO COMPROVADO NA SEQUÊNCIA; INCIDENTE NÃO REPRODUZIDO |
| K-12 | Operação temporal — Scheduler financeiro permanente não comprovado | P1 | ALTA | LACUNA OPERACIONAL; NÃO É PROVA DE EXPIRAÇÃO INCORRETA |
| K-13 | Autenticação — Recuperação e troca de senha indisponíveis | P1 | ALTA operacional | LACUNA FUNCIONAL COMPROVADA |
| K-14 | Autenticação/DB — Buckets vencidos não são removidos | P2 | MÉDIA | LACUNA COMPROVADA; CRESCIMENTO MEDIDO |
| K-15 | Financeiro externo — Recebimentos manuais não comprovam liquidação | P1 | ALTA se vendidos como automático | LIMITE FUNCIONAL COMPROVADO; FRAUDE NÃO DEMONSTRADA |
| K-16 | Billing SaaS — Checkout não tem homologação completa de pagamento/callback | P1 | ALTA | LACUNA DE HOMOLOGAÇÃO EXTERNA |
| K-17 | Comunicação — Aceite de provedor sem prova de entrega externa | P1 | ALTA operacional | LACUNA DE EVIDÊNCIA EXTERNA |
| K-18 | IA e sinais/recorrência — Contrato local não implementa integrações anunciadas | P2 | MÉDIA funcional | LACUNA COMPROVADA |
| K-19 | Plano 2.0 — Módulos restantes sem implementação completa | P2 | MÉDIA | LACUNAS DE ESCOPO COMPROVADAS NO INVENTÁRIO |
| K-20 | Escalabilidade/exports — Recortes limitados e serialização por empresa | P2 | MÉDIA | RISCO DE ESCALA + LIMITE FUNCIONAL COMPROVADO |
| K-21 | UX/UI e PWA — Cobertura visual e instalação incompletas | P2 | MÉDIA | LACUNA DE HOMOLOGAÇÃO |
| K-22 | Segurança/headers — HSTS e CSP geral não observados no smoke | P2 | MÉDIA | CONFIGURAÇÃO OBSERVADA; SEM EXPLORAÇÃO |
| K-23 | Dados e segurança — Isolamento depende da aplicação sem RLS | P2 | MÉDIA | RISCO DE DEFESA EM PROFUNDIDADE; VAZAMENTO NÃO DEMONSTRADO |
| K-24 | Privacidade e auditoria — Retenção e trilha geral incompletas | P2 | MÉDIA | LACUNA COMPROVADA + RISCO DE ACESSO INTERNO |
| K-25 | Operação/PROD — Versão PROD, recuperação e isolamento integral não atestados | P1 | ALTA operacional | BLOQUEIO DE EVIDÊNCIA; FALHA DE PROD NÃO AFIRMADA |
| K-26 | Arquitetura/manutenção — Controllers/domínios concentram muitas responsabilidades | P3 | BAIXA/MÉDIA | DÍVIDA COMPROVADA; BUG NÃO INFERIDO |
| K-27 | Documentação — Resumo de progresso diverge da evidência detalhada | P3 | BAIXA | DEFEITO DOCUMENTAL COMPROVADO |
| K-28 | Permissões/gestão — Papéis fixos e gestão tenant incompleta | P2 | MÉDIA | LACUNA FUNCIONAL COMPROVADA |

## K-01 — body-parser em versão afetada por DoS

- **ID:** K-01.
- **Módulo:** Segurança/API.
- **Descrição:** body-parser em versão afetada por DoS.
- **Severidade:** ALTA; natureza: DEPENDÊNCIA AFETADA COMPROVADA; exploração não executada.
- **Arquivo:** `src/main.ts:6; package-lock.json → body-parser 2.3.0`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** src/main.ts:6; package-lock.json → body-parser 2.3.0; números se referem à base auditada.
- **Evidência:** E14; versão 2.3.0 também lida em DEV; GHSA-27r3-jxmh-p828.
- **Impacto:** Requisição comprimida malformada pode derrubar parser/processo segundo advisory.
- **Causa provável:** NestFactory usa parser padrão; lock anterior ao patch.
- **Correção recomendada:** Atualizar árvore para versão corrigida compatível; considerar mitigação de compressão conforme necessidade.
- **Teste necessário:** Regressão isolada de corpo comprimido, JSON, rawBody/webhooks e limite de tamanho; processo permanece vivo.
- **Prioridade:** P1.


## K-02 — Next tem alertas críticos na faixa instalada

- **ID:** K-02.
- **Módulo:** Segurança/Web.
- **Descrição:** Next tem alertas críticos na faixa instalada.
- **Severidade:** CRÍTICA (advisory); risco aplicado condicionado; natureza: ALERTA COMPROVADO; RCE NÃO COMPROVADA.
- **Arquivo:** `package-lock.json → next 16.3.8; next.config.ts`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** package-lock.json → next 16.3.8; next.config.ts; números se referem à base auditada.
- **Evidência:** E14: next crítico; sharp 0.35.5 local/DEV mitiga advisory de imagens; sem use cache encontrado.
- **Impacto:** Não autorizar release com alertas críticos sem fechar aplicabilidade e mitigação de todos os advisories.
- **Causa provável:** Versão Next anterior à correção; scanner agrega três advisories.
- **Correção recomendada:** Migrar para versão corrigida oficialmente e repetir contratos; documentar por advisory quais precondições existem.
- **Teste necessário:** Scanner sem alerta aplicável; validar sharp, App Router, actions, imagens e produção build em ambiente isolado.
- **Prioridade:** P1.


## K-03 — Outros cinco pacotes sinalizados no audit de produção

- **ID:** K-03.
- **Módulo:** Segurança/dependências API.
- **Descrição:** Outros cinco pacotes sinalizados no audit de produção.
- **Severidade:** ALTA/MÉDIA; natureza: ALERTAS COMPROVADOS; alcance variável.
- **Arquivo:** `package-lock.json; @nestjs/platform-express/multer/nodemailer/fast-uri/qs`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** package-lock.json; @nestjs/platform-express/multer/nodemailer/fast-uri/qs; números se referem à base auditada.
- **Evidência:** E14: 6 pacotes API no total; multer 2.4.0 e nodemailer 10.0.12 presentes em DEV.
- **Impacto:** DoS e parsing de destinatários conforme caminhos exercidos; presença não prova exploração.
- **Causa provável:** Locks desatualizados; multer não tem rota de upload identificada.
- **Correção recomendada:** Atualizar dependências e analisar uso por advisory, incluindo transporte e-mail; não executar npm audit fix cegamente.
- **Teste necessário:** Audit resolvido/justificado; destinatários, SMTP e validações preservados; uploads continuam controlados se adicionados.
- **Prioridade:** P1.


## K-04 — Solicitações do operador exibem fuso do navegador

- **ID:** K-04.
- **Módulo:** Agenda/UX.
- **Descrição:** Solicitações do operador exibem fuso do navegador.
- **Severidade:** ALTA funcional; natureza: DEFEITO COMPROVADO POR CÓDIGO.
- **Arquivo:** `kalend-web/components/bookings/tenant-operations.tsx:147`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** kalend-web/components/bookings/tenant-operations.tsx:147; números se referem à base auditada.
- **Evidência:** E17: Intl.DateTimeFormat sem timeZone; cliente e TenantAgenda usam timezone da empresa.
- **Impacto:** Mesmo instante pode ser apresentado em horas/dias distintos ao proprietário, recepção e cliente.
- **Causa provável:** Formatação isolada sem contrato de timezone no retorno de requests.
- **Correção recomendada:** Propagar timezone da empresa e centralizar formato operacional.
- **Teste necessário:** Empresa America/Sao_Paulo e navegador UTC/Asia/Tokyo mostram o mesmo horário comercial em todos os painéis, inclusive mudança de dia.
- **Prioridade:** P1.


## K-05 — Dia inicial depende do navegador

- **ID:** K-05.
- **Módulo:** Agenda/UX.
- **Descrição:** Dia inicial depende do navegador.
- **Severidade:** MÉDIA; natureza: DEFEITO COMPROVADO POR CÓDIGO.
- **Arquivo:** `kalend-web/components/bookings/tenant-agenda.tsx:11; public-booking.tsx (data inicial)`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** kalend-web/components/bookings/tenant-agenda.tsx:11; public-booking.tsx (data inicial); números se referem à base auditada.
- **Evidência:** E17: inicializador Intl.DateTimeFormat(en-CA) sem timezone em TenantAgenda.
- **Impacto:** Na virada de dia, painel pode abrir agenda de data diferente da empresa.
- **Causa provável:** Data inicial é calculada antes de obter o timezone.
- **Correção recomendada:** Definir data inicial pela empresa após carregar contexto; revisar min de data pública.
- **Teste necessário:** Teste em instantes perto de 00h com zonas divergentes; data inicial e mínimo seguem a empresa.
- **Prioridade:** P2.


## K-06 — Idempotência ignora mudança de payload

- **ID:** K-06.
- **Módulo:** Agenda/API.
- **Descrição:** Idempotência ignora mudança de payload.
- **Severidade:** MÉDIA; natureza: DEFEITO COMPROVADO POR CÓDIGO.
- **Arquivo:** `src/bookings/bookings.service.ts:109 (request; retorno existing e duplicate)`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** src/bookings/bookings.service.ts:109 (request; retorno existing e duplicate); números se referem à base auditada.
- **Evidência:** E17: companyId/idempotencyKey retorna request existente sem hash de cliente/itens.
- **Impacto:** Cliente pode receber sucesso de pedido antigo após modificar carrinho e repetir chave; integridade da intenção prejudicada. Não foi demonstrado acesso entre tenants.
- **Causa provável:** Chave de deduplicação sem contrato de equivalência do corpo, diferente do PDV.
- **Correção recomendada:** Persistir hash canônico e rejeitar repetição divergente com conflito.
- **Teste necessário:** Mesmo payload/chave retorna mesmo pedido; cliente/horário/itens diferentes com a mesma chave falham sem alterar registros.
- **Prioridade:** P2.


## K-07 — Suíte HTTP API não está verde

- **ID:** K-07.
- **Módulo:** QA/E2E.
- **Descrição:** Suíte HTTP API não está verde.
- **Severidade:** MÉDIA; natureza: FALHA DE TESTE COMPROVADA AGORA.
- **Arquivo:** `test/auth.e2e-spec.ts:430`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** test/auth.e2e-spec.ts:430; números se referem à base auditada.
- **Evidência:** E11: expected length 13, recebeu 33; 252 PASS/1 FAIL.
- **Impacto:** Falso sinal de regressão ou pipeline verde sem executar suíte. Não prova defeito do endpoint.
- **Causa provável:** Fixture/assert estático anterior aos 20 eventos operacionais.
- **Correção recomendada:** Atualizar teste para contrato atual e checar também permissões por evento, sem apenas trocar número.
- **Teste necessário:** Todos os 253 casos passam e acesso tenant continua negado ao catálogo global.
- **Prioridade:** P2.


## K-08 — Homologação parou no seletor exato do serviço

- **ID:** K-08.
- **Módulo:** QA/Estoque.
- **Descrição:** Homologação parou no seletor exato do serviço.
- **Severidade:** MÉDIA; natureza: DEFEITO DE AUTOMAÇÃO COMPROVADO; FLUXO DEV NÃO HOMOLOGADO.
- **Arquivo:** `kalend-web/homologacao/scripts/inventory-dev.mjs:3; components/bookings/inventory-panel.tsx:557`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** kalend-web/homologacao/scripts/inventory-dev.mjs:3; components/bookings/inventory-panel.tsx:557; números se referem à base auditada.
- **Evidência:** E09: timeout selectOption; reprodução HTML isolada exactLabelMatches=0, partial=1, select visível.
- **Impacto:** Não se pode atestar materiais/baixa/devolução pela interface DEV.
- **Causa provável:** Label envolve select e opções; seletor exact:true não corresponde ao texto calculado. Alterações locais anteriores tentaram escopo/espera.
- **Correção recomendada:** Ajustar automação robusta em etapa posterior e executar jornada completa em QA isolado; avaliar aria-label/id estável se necessário.
- **Teste necessário:** Browser comprova entrada, receita, finalização, uma baixa, estorno sem reposição e devolução física, mobile/desktop/contador; sem mocks no ensaio integrado.
- **Prioridade:** P2.


## K-09 — Scripts browser antigos não rodam como suíte concorrente

- **ID:** K-09.
- **Módulo:** QA/browser.
- **Descrição:** Scripts browser antigos não rodam como suíte concorrente.
- **Severidade:** MÉDIA; natureza: FALHA DO ENSAIO COMPROVADA; CAUSA COMPLETA NÃO ISOLADA.
- **Arquivo:** `kalend-web/tests/*.browser.cjs; design-system.browser.cjs:6–7`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** kalend-web/tests/*.browser.cjs; design-system.browser.cjs:6–7; números se referem à base auditada.
- **Evidência:** E11: tentativa com node --test: 6 arquivos, 2 falhas, 4 cancelados; portas/perfis fixos em runners.
- **Impacto:** Esta tentativa não valida interface; possível colisão de recursos e dependência de build/fixtures.
- **Causa provável:** Scripts autônomos iniciam Next/Chrome e usam portas/perfis fixos; não há coordenação nessa invocação.
- **Correção recomendada:** Definir runner sequencial/configuração isolada por teste e build de fixture; impedir tráfego externo.
- **Teste necessário:** Executar scripts documentadamente em ambiente isolado com relatórios e sem colisões; separar falha de runner/aplicação.
- **Prioridade:** P2.


## K-10 — Deploy não depende de testes/lint/audit

- **ID:** K-10.
- **Módulo:** DevOps/CI.
- **Descrição:** Deploy não depende de testes/lint/audit.
- **Severidade:** ALTA; natureza: LACUNA COMPROVADA NO WORKFLOW.
- **Arquivo:** `API e Web .github/workflows/deploy-dev.yml`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** API e Web .github/workflows/deploy-dev.yml; números se referem à base auditada.
- **Evidência:** E15: push develop instala, migra/compila e reinicia; não há job de qualidade nem needs para testes.
- **Impacto:** Código com regressão pode ser publicado mesmo com E2E falhando.
- **Causa provável:** Pipeline trata deploy/build como verificação suficiente.
- **Correção recomendada:** Adicionar gates de qualidade mantendo develop e Actions; usar PostgreSQL efêmero em CI.
- **Teste necessário:** Commit que quebra contrato falha antes de migration/restart; commit íntegro segue pipeline DEV existente.
- **Prioridade:** P1.


## K-11 — Migration antecede build e deploy trabalha no diretório ativo

- **ID:** K-11.
- **Módulo:** DevOps/deploy.
- **Descrição:** Migration antecede build e deploy trabalha no diretório ativo.
- **Severidade:** ALTA operacional; natureza: RISCO COMPROVADO NA SEQUÊNCIA; INCIDENTE NÃO REPRODUZIDO.
- **Arquivo:** `kalend-api/.github/workflows/deploy-dev.yml (Prisma Migrations → Build)`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** kalend-api/.github/workflows/deploy-dev.yml (Prisma Migrations → Build); números se referem à base auditada.
- **Evidência:** E15: git merge/npm ci/migrate/build no app ativo; concurrency cancel-in-progress=true.
- **Impacto:** Build falho/cancelamento pode deixar schema e dependências adiantados, com processo antigo.
- **Causa provável:** Sem artefato imutável preparado e ativação atômica.
- **Correção recomendada:** Preparar/validar artefatos antes do ponto de mudança; definir recuperação aditiva e estratégia de cancelamento.
- **Teste necessário:** Falhas injetadas em cópia QA após cada fase preservam serviço/esquema compatível; recuperação comprovada sem restore destrutivo.
- **Prioridade:** P1.


## K-12 — Scheduler financeiro permanente não comprovado

- **ID:** K-12.
- **Módulo:** Operação temporal.
- **Descrição:** Scheduler financeiro permanente não comprovado.
- **Severidade:** ALTA; natureza: LACUNA OPERACIONAL; NÃO É PROVA DE EXPIRAÇÃO INCORRETA.
- **Arquivo:** `src/communication/scheduler.ts:23–30; worker.ts`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** src/communication/scheduler.ts:23–30; worker.ts; números se referem à base auditada.
- **Evidência:** E16: .env scheduler=false; worker=true; timer worker ativo e último resultado 0; worker não chama LifecycleService.reconcile.
- **Impacto:** Status persistidos, limpezas e eventos de vencimento podem ficar atrasados sem runner alternativo. Entitlements em leitura ainda pode negar acesso por data.
- **Causa provável:** Worker e scheduler dividem tarefas; leitura do .env não comprova overrides do serviço.
- **Correção recomendada:** Atestar configuração efetiva do timer/runner e supervisionar tarefas financeiras/limpeza sem alterar serviço compartilhado nesta auditoria.
- **Teste necessário:** Cópia QA atravessa trial/graça/renovação sem clique manual e com registros/alertas; comprovar unidade e ambiente efetivos.
- **Prioridade:** P1.


## K-13 — Recuperação e troca de senha indisponíveis

- **ID:** K-13.
- **Módulo:** Autenticação.
- **Descrição:** Recuperação e troca de senha indisponíveis.
- **Severidade:** ALTA operacional; natureza: LACUNA FUNCIONAL COMPROVADA.
- **Arquivo:** `src/auth/auth.controller.ts; kalend-web/components/account-security.tsx:11`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** src/auth/auth.controller.ts; kalend-web/components/account-security.tsx:11; números se referem à base auditada.
- **Evidência:** E17: sem endpoints de reset/change; UI declara ausência.
- **Impacto:** Cliente que esquece senha depende de intervenção; não há fluxo self-service de recuperação segura.
- **Causa provável:** Jornada não implementada; credentialHash só invalida sessão quando senha muda por outro meio.
- **Correção recomendada:** Implementar recuperação e troca autenticada com tokens únicos/expiração e revogação.
- **Teste necessário:** Não enumerar usuário; token único/expirado/replay; proteção CSRF/rate limit; revogar sessões; homologar transporte QA.
- **Prioridade:** P1.


## K-14 — Buckets vencidos não são removidos

- **ID:** K-14.
- **Módulo:** Autenticação/DB.
- **Descrição:** Buckets vencidos não são removidos.
- **Severidade:** MÉDIA; natureza: LACUNA COMPROVADA; CRESCIMENTO MEDIDO.
- **Arquivo:** `src/auth/auth-rate-limit.service.ts:22; scheduler.ts`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** src/auth/auth-rate-limit.service.ts:22; scheduler.ts; números se referem à base auditada.
- **Evidência:** E10/E17: 1178 registros, 1176 vencidos; busca não encontrou rotina AuthRateLimit.deleteMany.
- **Impacto:** Tabela cresce por identidade/janela; pressão de storage e índices ao longo do tempo.
- **Causa provável:** expiresAt é gravado mas não consumido por limpeza identificada.
- **Correção recomendada:** Limpeza paginada com retenção e métricas em scheduler.
- **Teste necessário:** Expirados removidos em lotes; bucket vigente e concorrência/rate limit continuam corretos.
- **Prioridade:** P2.


## K-15 — Recebimentos manuais não comprovam liquidação

- **ID:** K-15.
- **Módulo:** Financeiro externo.
- **Descrição:** Recebimentos manuais não comprovam liquidação.
- **Severidade:** ALTA se vendidos como automático; natureza: LIMITE FUNCIONAL COMPROVADO; FRAUDE NÃO DEMONSTRADA.
- **Arquivo:** `src/operations/operations.service.ts:184 (receive/refund); deposit-contract.ts`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** src/operations/operations.service.ts:184 (receive/refund); deposit-contract.ts; números se referem à base auditada.
- **Evidência:** E05/E17: confirmed=true e referência humana; sem chamada a adquirente merchant.
- **Impacto:** Serviço comercial que prometa PIX/cartão automático ou sinal pode aceitar apenas atestado humano.
- **Causa provável:** PDV deliberadamente separado de gateways SaaS; provider merchant indisponível.
- **Correção recomendada:** Manter comunicação explícita de operação manual; integrar gateway merchant somente em etapa homologada.
- **Teste necessário:** UI/relatórios distinguem manual/autorizado/confirmado/estornado; callback legítimo com valor/moeda/tenant e reconciliação independente.
- **Prioridade:** P1.


## K-16 — Checkout não tem homologação completa de pagamento/callback

- **ID:** K-16.
- **Módulo:** Billing SaaS.
- **Descrição:** Checkout não tem homologação completa de pagamento/callback.
- **Severidade:** ALTA; natureza: LACUNA DE HOMOLOGAÇÃO EXTERNA.
- **Arquivo:** `docs/homologacao/GATEWAYS_REVISAO_2026-10-25.md; billing/adapters/`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** docs/homologacao/GATEWAYS_REVISAO_2026-10-25.md; billing/adapters/; números se referem à base auditada.
- **Evidência:** E03: PagBank checkout PENDING histórico; configuração DEV atual só PAGBANK SANDBOX.
- **Impacto:** Conversão de pagante para assinatura ativa, duplicatas e estornos remotos não demonstrados ponta a ponta.
- **Causa provável:** Instrumentos/credenciais sandbox e callbacks legítimos pendentes.
- **Correção recomendada:** Homologar cada gateway anunciado com comprador sandbox e reconciliação sem cobranças reais.
- **Teste necessário:** Aprovação/negação/pendência/replay/estorno/cancelamento/ciclo recorrente e bloqueio administrativo preservados.
- **Prioridade:** P1.


## K-17 — Aceite de provedor sem prova de entrega externa

- **ID:** K-17.
- **Módulo:** Comunicação.
- **Descrição:** Aceite de provedor sem prova de entrega externa.
- **Severidade:** ALTA operacional; natureza: LACUNA DE EVIDÊNCIA EXTERNA.
- **Arquivo:** `src/communication/engine.ts; contracts.ts; docs de comunicação`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** src/communication/engine.ts; contracts.ts; docs de comunicação; números se referem à base auditada.
- **Evidência:** E10: 64 ACCEPTED, 101 UNSENDABLE, 1 FAILED; sem DELIVERED/READ no agregado observado.
- **Impacto:** Lembrete, confirmação e opt-out podem não chegar; não afirmar entrega ou cancelamento automático seguro.
- **Causa provável:** Configuração/consentimento/templates/dispositivo/provedor dependentes; agregado não identifica origem de cada envio.
- **Correção recomendada:** Homologar destinatário/dispositivo QA por canal e correlação entre evento, tentativa, aceite e recibo.
- **Teste necessário:** Cada estado tem evidência própria; retry/uncertain não duplica envio; sem resposta só cancela sob pré-condições reais.
- **Prioridade:** P1.


## K-18 — Contrato local não implementa integrações anunciadas

- **ID:** K-18.
- **Módulo:** IA e sinais/recorrência.
- **Descrição:** Contrato local não implementa integrações anunciadas.
- **Severidade:** MÉDIA funcional; natureza: LACUNA COMPROVADA.
- **Arquivo:** `src/assistant/assistant.module.ts; provider.ts; bookings/deposit-contract.ts`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** src/assistant/assistant.module.ts; provider.ts; bookings/deposit-contract.ts; números se referem à base auditada.
- **Evidência:** E07/E17: UnconfiguredAiProvider e UnavailableMerchantDepositProvider; webhook sem ponte de IA.
- **Impacto:** Atendimento IA remoto, sinal e recorrência de clube não disponíveis; não podem constar como concluídos.
- **Causa provável:** Implementações locais foram deliberadamente limitadas a contratos/probes e operação manual.
- **Correção recomendada:** Implementar adapters autorizados/consentimento/hand-off/contabilidade separados do SaaS; ou retirar oferta comercial desses recursos.
- **Teste necessário:** Mensagens QA reais, limites de custo e tenant, callback, ledger e reembolso; erro remoto falha fechado.
- **Prioridade:** P2.


## K-19 — Módulos restantes sem implementação completa

- **ID:** K-19.
- **Módulo:** Plano 2.0.
- **Descrição:** Módulos restantes sem implementação completa.
- **Severidade:** MÉDIA; natureza: LACUNAS DE ESCOPO COMPROVADAS NO INVENTÁRIO.
- **Arquivo:** `prisma/schema.prisma; src/app.module.ts; Web app/ e components/`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** prisma/schema.prisma; src/app.module.ts; Web app/ e components/; números se referem à base auditada.
- **Evidência:** E17 e matriz: BI, atribuição financeira, unidades, widget completo, anamnese, avaliações, recursos, add-ons, offline ausentes.
- **Impacto:** Produto não entrega toda a promessa 2.0; planejar recorte comercial explícito.
- **Causa provável:** Fases 7–16 do progresso ainda não realizadas; primitives existentes não formam módulo completo.
- **Correção recomendada:** Planejar módulos por dependência e critérios da etapa 5 do plano.
- **Teste necessário:** Jornadas completas por papel/tenant, modelo/rotas/UI/negativos/escala e documentação comercial compatível.
- **Prioridade:** P2.


## K-20 — Recortes limitados e serialização por empresa

- **ID:** K-20.
- **Módulo:** Escalabilidade/exports.
- **Descrição:** Recortes limitados e serialização por empresa.
- **Severidade:** MÉDIA; natureza: RISCO DE ESCALA + LIMITE FUNCIONAL COMPROVADO.
- **Arquivo:** `operations.service.ts:30,56; financial-report.service.ts; waitlist.service.ts; inventory.service.ts`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** operations.service.ts:30,56; financial-report.service.ts; waitlist.service.ts; inventory.service.ts; números se referem à base auditada.
- **Evidência:** E17: advisory lock operations por empresa; 100 comandas/pedidos; relatório 200 por tipo; espera 50 empresas; estoque 500/200/1000.
- **Impacto:** Histórico/CSV incompleto em volume; contenção e atraso de lote. Não foi medido limite de capacidade.
- **Causa provável:** Transações de consistência amplas e listagens sem navegação integral uniforme.
- **Correção recomendada:** Paginação/cursor e jobs justos; medir lock wait e otimizar mantendo atomicidade financeira.
- **Teste necessário:** Massa QA acima dos limites percorre todos os registros sem duplicar/pular; benchmark isolado com p95/SLO definido.
- **Prioridade:** P2.


## K-21 — Cobertura visual e instalação incompletas

- **ID:** K-21.
- **Módulo:** UX/UI e PWA.
- **Descrição:** Cobertura visual e instalação incompletas.
- **Severidade:** MÉDIA; natureza: LACUNA DE HOMOLOGAÇÃO.
- **Arquivo:** `kalend-web/app/; public/sw.js; homologacao/`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** kalend-web/app/; public/sw.js; homologacao/; números se referem à base auditada.
- **Evidência:** E12 cobre só login nas oito larguras; históricos cobrem jornadas 390/desktop; sem hardware real.
- **Impacto:** Não garantir todas as telas 320–desktop, teclado, iOS, offline ou atualização instalada.
- **Causa provável:** Baterias históricas seletivas e emulação Chromium; SW sem fetch/cache.
- **Correção recomendada:** Matriz por tela/papel/tema/largura e aparelhos; definir comportamento offline antes de prometer suporte.
- **Teste necessário:** Sem overflow/campos inacessíveis; teclado/foco/contraste; instalação/update/logout em Android/iOS e privacidade do cache.
- **Prioridade:** P2.


## K-22 — HSTS e CSP geral não observados no smoke

- **ID:** K-22.
- **Módulo:** Segurança/headers.
- **Descrição:** HSTS e CSP geral não observados no smoke.
- **Severidade:** MÉDIA; natureza: CONFIGURAÇÃO OBSERVADA; SEM EXPLORAÇÃO.
- **Arquivo:** `src/main.ts; kalend-web/next.config.ts; resposta DEV /`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** src/main.ts; kalend-web/next.config.ts; resposta DEV /; números se referem à base auditada.
- **Evidência:** E12: HTTPS válido, nosniff/SAMEORIGIN/referrer; sem HSTS/CSP/Permissions-Policy no GET testado; CSP apenas sw.js em código.
- **Impacto:** Menor defesa de navegador contra injeção/framing/políticas; ausência de CSP não prova XSS.
- **Causa provável:** Headers gerais dependem do proxy e não estão uniformes no app.
- **Correção recomendada:** Definir CSP compatível com bootstrap inline e política HTTPS; avaliar proxy com escopo próprio futuro.
- **Teste necessário:** Headers validados em 200/erro/autenticado; app/push/assets e login funcionam; CSP sem fontes amplas desnecessárias.
- **Prioridade:** P2.


## K-23 — Isolamento depende da aplicação sem RLS

- **ID:** K-23.
- **Módulo:** Dados e segurança.
- **Descrição:** Isolamento depende da aplicação sem RLS.
- **Severidade:** MÉDIA; natureza: RISCO DE DEFESA EM PROFUNDIDADE; VAZAMENTO NÃO DEMONSTRADO.
- **Arquivo:** `src/prisma/prisma.service.ts; prisma/schema.prisma`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** src/prisma/prisma.service.ts; prisma/schema.prisma; números se referem à base auditada.
- **Evidência:** E10: 0/85 tabelas com RLS; PrismaService sem filtro tenant global; guards/FKs/testes A/B positivos.
- **Impacto:** Uma futura consulta sem escopo pode cruzar empresas; FK composta impede referência errada, não SELECT amplo.
- **Causa provável:** Tenant é responsabilidade dos serviços; é arquitetura válida que requer revisão sistemática.
- **Correção recomendada:** Inventariar acesso por modelo e testes negativos; avaliar RLS/repositórios tenant sem presumir que RLS seja requisito único.
- **Teste necessário:** Todos os endpoints/worker/cache/arquivos com A/B e IDs trocados; contextos globais explicitamente administrativos.
- **Prioridade:** P2.


## K-24 — Retenção e trilha geral incompletas

- **ID:** K-24.
- **Módulo:** Privacidade e auditoria.
- **Descrição:** Retenção e trilha geral incompletas.
- **Severidade:** MÉDIA; natureza: LACUNA COMPROVADA + RISCO DE ACESSO INTERNO.
- **Arquivo:** `assistant.service.ts:126; confirmations.service.ts:515; users.service.ts; companies.service.ts`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** assistant.service.ts:126; confirmations.service.ts:515; users.service.ts; companies.service.ts; números se referem à base auditada.
- **Evidência:** E17: retentionDays configurável sem limpeza de AiToolAudit encontrada; URL com token de confirmação persiste nas variáveis da Outbox.
- **Impacto:** Retenção sem execução e leitura interna de capacidade ainda válida; edições administrativas sem trilha uniforme. Não houve extração de tokens.
- **Causa provável:** Settings e transporte precisam persistir estado; ausência de política técnica transversal.
- **Correção recomendada:** Aplicar retenção por categoria, proteção/minimização das capacidades em filas e trilha de mudanças administrativas.
- **Teste necessário:** Limpeza preserva ledger exigido; tokens expirados/revogados não funcionam; listagens/logs não expõem capacidades; alterações têm ator/razão.
- **Prioridade:** P2.


## K-25 — Versão PROD, recuperação e isolamento integral não atestados

- **ID:** K-25.
- **Módulo:** Operação/PROD.
- **Descrição:** Versão PROD, recuperação e isolamento integral não atestados.
- **Severidade:** ALTA operacional; natureza: BLOQUEIO DE EVIDÊNCIA; FALHA DE PROD NÃO AFIRMADA.
- **Arquivo:** `docs/homologacao/; .github/workflows/; evidências E10/E13/E16`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** docs/homologacao/; .github/workflows/; evidências E10/E13/E16; números se referem à base auditada.
- **Evidência:** PROD não acessado; main inicial não é SHA em execução; restore apenas histórico; sem atestação atual de permissões/rede/alertas/RPO/RTO.
- **Impacto:** Impossível liberar comercialmente com segurança e recuperação não comprovadas para o alvo real.
- **Causa provável:** Escopo somente leitura DEV; acesso/pipeline de produção e evidências operacionais insuficientes.
- **Correção recomendada:** Preparar auditoria específica autorizada de PROD e ensaio de restauração isolada, preservando serviços compartilhados.
- **Teste necessário:** SHA/digest/ledger PROD conhecidos; runtime sem acesso cruzado; backup recuperável e RPO/RTO cronometrados; alerta/rollback testados.
- **Prioridade:** P1.


## K-26 — Controllers/domínios concentram muitas responsabilidades

- **ID:** K-26.
- **Módulo:** Arquitetura/manutenção.
- **Descrição:** Controllers/domínios concentram muitas responsabilidades.
- **Severidade:** BAIXA/MÉDIA; natureza: DÍVIDA COMPROVADA; BUG NÃO INFERIDO.
- **Arquivo:** `src/operations/operations.module.ts; operations.service.ts; kalend-web/components/bookings/tenant-operations.tsx`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** src/operations/operations.module.ts; operations.service.ts; kalend-web/components/bookings/tenant-operations.tsx; números se referem à base auditada.
- **Evidência:** E17: module declara múltiplos controllers; finalize integra estoque/pacotes/gift/comissões/fidelidade/outbox no mesmo serviço/transação.
- **Impacto:** Mudança pequena pode afetar domínios financeiros; legibilidade e revisão difíceis em trechos comprimidos.
- **Causa provável:** Expansão incremental do núcleo operacional.
- **Correção recomendada:** Separar contratos/controllers e políticas de domínio mantendo unidade transacional, sem refatoração ampla sem testes.
- **Teste necessário:** Transações/locks e efeitos econômicos idênticos; testes de concorrência e invariantes mantidos.
- **Prioridade:** P3.


## K-27 — Resumo de progresso diverge da evidência detalhada

- **ID:** K-27.
- **Módulo:** Documentação.
- **Descrição:** Resumo de progresso diverge da evidência detalhada.
- **Severidade:** BAIXA; natureza: DEFEITO DOCUMENTAL COMPROVADO.
- **Arquivo:** `docs/homologacao/KALEND_2_0_PROGRESSO.md (tabela inicial e fase 6)`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** docs/homologacao/KALEND_2_0_PROGRESSO.md (tabela inicial e fase 6); números se referem à base auditada.
- **Evidência:** E06–E10: confirmações operacionais homologadas no corpo, tabela diz publicada; estoque diz local, checkout/banco já publicados.
- **Impacto:** Leitor confunde implementação/publicação/homologação; relatório antigo afirma módulos concluídos sem recorte.
- **Causa provável:** Atualização parcial do índice e relatórios em datas distintas.
- **Correção recomendada:** Sincronizar resumo e artefatos de evidência; preservar histórico e declarar escopo comercial.
- **Teste necessário:** Cada status aponta SHA, ambiente, jornada e limite; matriz e contagens recalculáveis.
- **Prioridade:** P3.


## K-28 — Papéis fixos e gestão tenant incompleta

- **ID:** K-28.
- **Módulo:** Permissões/gestão.
- **Descrição:** Papéis fixos e gestão tenant incompleta.
- **Severidade:** MÉDIA; natureza: LACUNA FUNCIONAL COMPROVADA.
- **Arquivo:** `auth/tenant.guard.ts; operations/operations.module.ts; bookings/bookings.controller.ts`. Caminhos sem prefixo Web são relativos à API.
- **Linha/função:** auth/tenant.guard.ts; operations/operations.module.ts; bookings/bookings.controller.ts; números se referem à base auditada.
- **Evidência:** E17: enum OWNER/ADMIN/PROFESSIONAL/RECEPTIONIST/ACCOUNTANT/CLIENT; sem direitos granulares por usuário/CRM tenant completo.
- **Impacto:** Recepcionista com papel recebe caixa/PDV integralmente; equipe depende de vínculo provisionado por fluxo global.
- **Causa provável:** RBAC fixo; ADMIN corresponde ao administrador/gerente, não há MANAGER separado.
- **Correção recomendada:** Definir matriz comercial de funções e fluxo de convite tenant; só implementar granularidade se exigida pelo produto.
- **Teste necessário:** Contador só leitura; profissional só próprio; recepção configurável quando contratado; nenhuma escalada via companyId/role no corpo.
- **Prioridade:** P2.
