# Plano de correção KALEND 2.0

Data: 06/11/2026. Este documento é proposta de trabalho posterior, **sem correção autorizada/executada nesta auditoria**. Base API e261ebd / Web 18634eb. Vincula-se aos [28 achados](PROBLEMAS_PRIORIZADOS_KALEND_2_0.md), à [matriz de 181 capacidades](MATRIZ_FUNCIONAL_KALEND_2_0.md) e ao [parecer de produção](PRONTIDAO_PRODUCAO_KALEND_2_0.md).

Não estimar prazo/esforço só pela contagem de linhas. Os gates abaixo são critérios verificáveis; o estado atual de cada um está no relatório. Preservar alterações anteriores e fluxo normal develop → GitHub Actions. Não introduzir deploy manual, reset, exclusão de ledger ou mudança administrativa compartilhada sem escopo e autorização próprios.

## Dependências e ordem

Etapa 1 libera base segura e ambiente de validação. Etapa 2 depende de isolamento/testes da 1. Etapa 3 pode preparar desenho/censo em paralelo, mas homologação usa contratos corrigidos da 2. Etapa 4 depende da contabilidade/autorizações da 1/2 e de credenciais sandbox/destinatários QA autorizados. Etapa 5 usa primitives estáveis da 2/4; não precisa bloquear um recorte comercial que exclua explicitamente esses módulos. Etapa 6 depende dos gates críticos das etapas anteriores no escopo comercial escolhido.

Ambiente necessário: cópia QA descartável PostgreSQL, API/Web integradas com HTTPS e origem controlada, SMTP sink e contas/devices de teste. Não reutilizar DEV/PROD como banco descartável. O runner PG já existente atende testes de domínio, mas não substitui ambiente integrado de navegador/canal/provedor.

## Etapa 1 — Correções críticas: segurança, isolamento e integridade financeira

Responsáveis sugeridos: backend/segurança, DevOps, especialista financeiro e QA. Prioridade P1, sem alegar P0 explorado nesta auditoria.

| Entrega | Dependências | Aceite objetivo |
|---|---|---|
| K-01/K-02/K-03: atualizar dependências e fechar aplicabilidade por advisory | Compatibilidade Node/Nest/Next/Prisma; changelog oficial; build isolado | Lock novo sem alertas aplicáveis pendentes; testes JSON/compressão/rawBody/webhook, SMTP, App Router e imagens; sharp e demais mitigadores atestados no artefato. |
| K-10/K-11: gates de CI e preparação de release | Runner PostgreSQL efêmero; suites corrigidas; pipeline develop preservado | Quebra de contrato impede migration/restart; build e gates antes do ponto de mudança; falhas em cada etapa têm recuperação aditiva provada em QA. |
| K-23/K-28: inventário de autorização e direitos | Matriz de papéis, lista de endpoints/queries/worker | IDs empresa/profissional/cliente trocados negados em todas as operações auditáveis; Super Admin separado; contador sem escrita; contexto comercial não burla vínculo. RLS ou outra defesa adicional só após avaliação técnica. |
| K-15/K-16: contrato financeiro explícito | Definir recorte manual versus remoto; schema/ledger | UI/relatórios distinguem manual registrado, externo autorizado, confirmado e estornado; crédito pré-pago/consumo não duplicam caixa; nenhum recurso merchant usa credencial SaaS indevidamente. |
| K-25: comprovar recuperação/isolamento do alvo | Acesso de auditoria autorizado, backup protegido, janela e recuperação verificáveis | RPO/RTO definidos e medidos em restore isolado; identidade DEV sem privilégios em PROD; segredos separados sem impressão de valores; SHA/digest/ledger e artefatos identificáveis. |

Gate de saída: nenhuma vulnerabilidade crítica/alta aplicável sem resolução; integridade financeira e tenant com testes concorrentes reais; pipeline bloqueia falhas. O PostgreSQL nativo já passa hoje, mas precisa passar novamente quando houver alteração relevante. Nenhuma sugestão exige remover transações/locks ou contornar controle para publicar.

## Etapa 2 — Correções funcionais

Responsáveis: backend, frontend, banco, financeiro e QA. Depende da etapa 1 para executar integração com efeitos.

| Área/achados | Trabalho proposto | Aceite objetivo |
|---|---|---|
| Agenda K-04/K-05/K-06 | Unificar timezone operacional, data inicial e equivalência de idempotência | Empresa America/Sao_Paulo, navegador UTC e Asia/Tokyo veem o mesmo dia/horário comercial. Mudança de dia/DST tratada; mesma chave/corpo é replay seguro e corpo diferente dá conflito. |
| Auth K-13 | Recuperar/trocar senha com prova de posse e revogação | Sem enumeração; token hash/único/expirável, proteção de força bruta/CSRF; senha atual exigida para troca; sessões antigas revogadas; transporte QA comprovado. |
| Estoque K-08 | Reparar seletor/runner e completar jornada integrada | Entrada fracionada/lote, receita, baixa FEFO única na finalização, insuficiência revertendo transação, refund sem reposição, devolução limitada/idempotente. Browser owner/contador e negativos A/B. |
| PDV/pacotes/clubes/gifts | Regressão combinada do núcleo; esclarecer manuais | Corridas de pagamento/finalização/resgate/estorno; compra/consumo sem dupla receita/ponto/comissão; sessão/ciclo/cartão expirados e plano revogado tratados. |
| Scheduler K-12/K-14/K-24 | Ativar mecanismo efetivamente supervisionado e limpeza por contrato em trabalho autorizado | Trial/graça/vencimento/reminders/retencão seguem relógio do backend; falha gera alerta; repetições são idempotentes; batches expirados não acumulam indefinidamente. |
| CRM/equipe/agenda interna K-19/K-28 | Priorizar o mínimo de operação comercial definido | Operador autorizado convida/gerencia vínculos e clientes; férias/bloqueios/criação interna se incluídos no escopo. Testes positivos/negativos por papel. |
| Exportação/volume K-20 | Paginação e exportação completa verificável | Mais de 200/500/1000 registros percorridos sem perder/duplicar; totais equivalem ao ledger; exportação avisa recortes e preserva anti-formula CSV. |
| Testes K-07/K-09 | Atualizar contratos de eventos e runner browser | Suíte E2E 100% verde; catálogo validado por conteúdo/permissão; runners isolam portas/perfis e não alcançam ambientes reais indevidamente. |

Gate de saída: jornadas de agenda → operação → caixa → comissão/carteira executadas em QA integrado, com concorrência, cancelamento, falha e recuperação. Não considerar “testes unitários verdes” suficiente para estoque ou pagamento remoto.

## Etapa 3 — Interface desktop, mobile e PWA

Responsáveis: UX/UI, frontend, acessibilidade e QA. Pode inventariar telas antes, mas a aprovação depende do contrato funcional da etapa 2.

Criar inventário de todas as rotas e painéis/details por papel e estados: vazio, carregando, sucesso, falha, indisponível por plano, acesso negado e sessão/empresa alterada. Testar em 320, 360, 375, 390, 430, 768, 1024 e desktop definido (ex.: 1440). O smoke atual do login não cobre esse inventário.

Critérios de aceite:

- Nenhum overflow horizontal involuntário, controle inacessível ou texto de ação cortado; tabelas têm estratégia mobile; modais/drawers não bloqueiam teclado nem ficam atrás de barras fixas.
- Sidebar, hambúrguer, header, bottom bar, botão de ação e atalhos apontam para conteúdo disponível ao papel; funcionalidades ausentes não se apresentam como operacionais.
- Tema claro/escuro e paletas preservam legibilidade, contraste e foco nas telas críticas; medir e guardar evidência, não apenas amostrar pixels de uma página.
- Labels/nome acessível estáveis, ordem de tabulação e retorno de foco corretos; zoom e leitor de tela verificados em jornadas essenciais.
- K-22: headers de navegador compatíveis com scripts/estilos/push, sem quebrar API/cookies nem introduzir permissões amplas desnecessárias.
- PWA instalada em Android e iOS QA: manifest, ícone, update, notificações e logout/remover dispositivo funcionam; não compartilhar cache autenticado entre contas/empresas.
- Definir explicitamente se offline faz parte do recorte: se sim, projetar sincronização/conflitos/privacidade e provar; se não, mostrar erro de rede e não prometer atendimento offline. SW atual não implementa cache offline.

Gate: matriz visual e acessível por tela/papel/estado concluída, com falhas registradas e corrigidas. Evidência deve diferenciar emulação Chromium de aparelho físico.

## Etapa 4 — Integrações externas

Responsáveis: pagamentos, mensageria/IA, backend e QA. Depende de credenciais sandbox privadas, conta de comprador de teste, destinatário e aparelho QA autorizados; não executar cobrança real nem mensagem a cliente real para homologar.

| Integração | Dependências e limites | Critério de aceite |
|---|---|---|
| SaaS PagBank/Stripe/Mercado Pago/Asaas anunciados | Configuração separada por ambiente/provedor; não exigir todos se oferta comercial usar só um | Checkout real sandbox, aprovado/negado/pendente, callback assinado/refetch, replay, valor/moeda/tenant, ativação, estorno e cancelamento. Cada provider anunciado precisa evidência própria. |
| Recorrência SaaS | Mandato, modalidade suportada e política de cancelamento de cada provedor | Novo ciclo sandbox confirmado com direito correto e sem duplicação; cancelamento/expiração/atraso/reembolso preservam histórico e bloqueio administrativo. |
| Merchant/sinal e clubes automáticos | Adapter/credencial/autorização de estabelecimento separados do billing SaaS; regras de sinal e refund | Cobrança → confirmação legítima → aplicação no PDV → cancelamento/reembolso; dinheiro/receita/credito/bonus reconciliados e idempotentes. |
| Evolution/WhatsApp | Instância DEV separada, consentimento, opt-out, templates e destinatário QA | Evento → Outbox → processamento → aceite externo → entrega/recibo quando disponível; uncertain controlado; nenhum cliente real recebe ensaio. |
| SMTP/Gmail | Sandbox/sink inicialmente e destinatário QA final autorizado | Aceite e recebimento identificados separadamente; variáveis, destinatário, bounce/falha/expiração; sem fallback silencioso live DEV. |
| Push | Subscription e permissão reais em device QA | Cadastro, entrega visível, click seguro, revogação/logout e atualização em Android/iOS; não usar ACCEPTED de transporte como prova visual. |
| IA remota | Contrato existente, adapter real, cotas/planos, ingestão e handoff autorizado | Conversa QA real consulta dados canônicos sem inventar preço/horário, respeita tenant/identidade/opt-out, teto de custo/timeouts, prompt malicioso e transferência humana observável. |

Gate: evidência por estágio com correlation IDs sanitizados, sem tokens/códigos ou PII desnecessária. Falha na integração deixa recurso explicitamente indisponível, sem criar recebimento fictício ou marcar entrega inexistente.

## Etapa 5 — Funcionalidades incompletas do KALEND 2.0

Responsáveis conforme domínio. Depende do escopo comercial acordado; expansão não deve interromper correção do núcleo nem ser declarada entregue por existir um limite de plano.

| Módulo | Dependências | Critério de aceite |
|---|---|---|
| BI/lucratividade | Custos completos, despesas e recebimentos/estornos reconciliados | Receita, custo, margem e lucro reproduzíveis no período/fuso; financiamentos pré-pagos não duplicados; insights apontam dados e limites. |
| Campanhas/UTMs | Identidade/consentimento e ledger de atribuição por conversão | Origem→pedido→atendimento→receita, com reversão por refund e sem contar múltiplos eventos como vendas distintas. Captura da landing sozinha não passa. |
| Múltiplas unidades | Entidade unidade, vínculo/permissões e política de recursos | Agenda, caixa, estoque/transferências e indicadores por unidade, sem cruzar tenant/unidade indevida; limites de plano efetivos. |
| Widget/QR/botão | Agenda pública estável, política de incorporação/origem | Widget incorporado em site QA, QR/link corretos e botão acessível no mobile; isolamento, redirects seguros e jornada sem quebra. |
| Anamnese/documentos | Modelo/formulário/armazenamento/permissões/consentimento | Histórico versionado, controle de leitura/retencão, assinatura com evidência e integridade. Termos genéricos não contam como assinatura de documento. |
| Avaliações/reputação | Atendimento elegível e política de visibilidade | Nota/comentário/histórico com autorização e antiabuso; usuário não avalia atendimento alheio nem altera reputação de outro tenant. |
| Salas/cadeiras/equipamentos | Recurso/unidade/calendário | Disponibilidade conjunta e concorrência impedem dupla alocação, inclusive reagendamento/cancelamento. |
| PWA avançada | Etapa 3 e estratégia offline | Instalação, update, cache/sincronização e privacidade comprovados nos aparelhos/estados definidos. |
| Monetização/adicionais | PlanFeature atual, entitlement, billing e catálogo | Direito, limite, compra, expiração e downgrade de adicional aplicados no backend/worker/UI, sem retirar acesso a histórico financeiro. |
| CRM/equipe/cartão profissional/campanhas de massa | Papéis, privacidade, comunicação e fluxo comercial | CRUD e convites tenant reais, cartão publicável, consentimento e opt-out por canal; envio em massa com retry/custos/limites e prova QA. |
| Resgate fidelidade/cupons públicos | Políticas de benefício e integridade financeira | Benefício financiado/limitado e idempotente, sem saldo negativo/duplo desconto/receita fictícia; explicação clara ao cliente. |

Gate por módulo: backend, frontend, banco, testes positivos/negativos/concorrência, publicação e homologação são etapas separadas na matriz. Não exigir todas as expansões para um piloto manual limitado, desde que os bloqueios de segurança/recuperação estejam resolvidos e a oferta exclua o restante.

## Etapa 6 — Homologação final e decisão comercial

Responsáveis: QA, segurança, financeiro e operação, com aceite do proprietário sobre resultado concreto. Depende das etapas 1/2/3 e integrações da etapa 4 incluídas na oferta; módulos da etapa 5 somente quando anunciados.

Sequência proposta:

1. Fixar SHAs API/Web e checksums/digest de artefatos, versões Node/dependências, schema/ledger e contrato comercial; registrar exclusões.
2. Executar suites unitárias/HTTP/PG/concorrência e testes tenant por todos os papéis. Zero falhas sem classificação; não ocultar flaky com retry infinito.
3. Executar jornada completa de Super Admin: empresa/trial/expiração/plano/checkout/pagamento/ativação/suspensão/cancelamento; merchant separado quando ofertado.
4. Executar jornadas owner/recepção/profissional/contador/cliente, combinando agendamento, serviço, pagamento, pacote/clube/gift, estoque, comissão, fidelidade, mensagens e estorno.
5. Executar matriz visual/acessível, hardware PWA e falhas: rede, provedor, sessão revogada, mudança de empresa, worker interrompido, dupla requisição e retries.
6. Medir desempenho em QA com volume/SLO e recuperar falhas: restaurar backup isolado cronometrando RPO/RTO, reprocessar Outbox sem duplicar efeitos e provar compatibilidade de schema/artefato após release falha.
7. Fazer inspeção PROD autorizada, estritamente não invasiva, para versão/digest/ledger/configuração efetiva/isolamento/monitoramento. Não simular pagamento/cadastro/envio em PROD.
8. Atualizar matriz com evidências datadas por cenário; registrar riscos residuais e restrições comerciais; emitir novo parecer explícito.

Critérios mínimos de liberação: nenhum P0/P1 impeditivo aberto; alertas críticos/altos aplicáveis resolvidos; recuperação de conta/backup operacional; tenant e finanças sem divergência; scheduler e canais necessários comprovados; métricas/alertas e responsável por incidentes; suporte e restauração definidos. Resultado “PRONTO COM RESTRIÇÕES” exige lista operacional concreta, não ressalva genérica. Nenhuma etapa foi executada como correção durante esta auditoria.
