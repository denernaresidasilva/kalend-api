# Multiunidades — sequência local de implementação

Estado: PARCIAL, somente fundação testada. Este documento orienta a continuidade; não é aprovação comercial, evidência DEV nem promessa de integração concluída. Equipe encerrada localmente: API8229774/Web3aa6c23. Não fazer push/publicação parcial.

## Evidência existente

BusinessUnit principal automática, drafts inativos, limites/auditoria/gestão OWNER e UI reais. Native6 dirigido, completo206/206, browser3 em boazBK. Adicionais bloqueados por trigger e sem endpoint de ativação; readiness=false é intencional até completar o escopo operacional. Ver registro18 no progresso.

## Próxima etapa concreta — identidade e escopo

1. Migration aditiva para unidade na sessão, modo de acesso ALL/SELECTED na Membership e vínculos compostos MembershipUnitAccess. OWNER conserva acesso total; conta pessoal e sessões de outras empresas continuam independentes. Trocar empresa limpa seleção de unidade. Revalidar permissão de unidade no backend após alterações de equipe.
2. Representação canônica: unitId NULL nos registros legados significa a unidade principal da própria companyId. Novas unidades usam UUID; nunca usar undefined em filtro Prisma como se significasse principal. Normalizar UUID explícito da principal para NULL no banco e nos helpers. Não executar backfill UPDATE em ledgers imutáveis.
3. Propagar contexto explícito pelo operador/controller/serviço. Chaves de UI/cache e proteção contra troca de contexto em outra aba devem incluir unidade. O cliente continua consultando apenas seus próprios registros, inclusive entre unidades; controles pessoais de consentimento não dependem de plano pago.

## Etapas operacionais obrigatórias

- Pais operacionais: BookingRequest, PosSale, PosCashSession, PosInventoryLot/Operation, BusinessExpense e SharedResource recebem escopo aditivo/imutável. Filhos financeiros derivam do pai, sem reescrever o passado. FKs compostas e checks transacionais impedem recebimento de uma unidade em caixa indevido. Índice de caixa aberto passa a considerar unidade canônica.
- Catálogo de serviços/profissionais pode ser compartilhado pela empresa, com vínculos por unidade e disponibilidade por unidade. Reservas do mesmo profissional continuam conflitando entre unidades. Recursos físicos pertencem a uma unidade; snapshots antigos permanecem válidos. Preparar compatibilidade de criação legada para principal sem vincular silenciosamente novos cadastros de outra filial à principal.
- Agenda pública escolhe unidade ativa explicitamente; slug da empresa sem unidade continua principal. Pedido, disponibilidade, aprovação, reagendamento, bloqueios, espera, confirmações, workers e ferramentas IA precisam carregar o mesmo escopo. Não aceitar companyId/unitId forjados.
- Caixa/PDV/estoque: entradas/FEFO/saldos por unidade, catálogo de produto compartilhado quando apropriado. Transferência física exige acesso às duas unidades, movimentos imutáveis e transação única; não gera faturamento. Estorno financeiro continua distinto de reposição física.
- Prepagos são da empresa: financiamento pertence à unidade que recebeu e consumo ao atendimento da unidade correspondente, sem duplicar dinheiro/comissão/pontos. Não misturar assinatura SaaS com clubes de clientes.
- BI/campanhas/financeiro: consultas e SQL explícitos por unidade. Consolidação somente com autorização sobre o conjunto abrangido; contador permanece leitura. Recebimentos/estornos seguem caixa; contribuição/atribuição seguem atendimento e suas reversões. Exportações devem manter paginação completa.
- Anamnese, avaliações, notificações, documentos e eventos não podem usar cache da outra unidade. Acesso profissional clínico continua exigindo consentimento/designação/vínculo atuais. Histórico de pessoa e permissões globais não são recriados.

## Regras de transição e aceite

Separar nova operação de cumprimento de obrigações antigas: mudança de plano/unidade inativa não pode apagar histórico ou inviabilizar correções financeiras autorizadas. Novas reservas/vendas em adicional exigem unidade ativa e direitos/limites vigentes. Definir o fluxo de inativação com agenda/caixa pendentes antes de disponibilizá-lo.

Somente após todos os caminhos estarem escopados substituir a proteção SQL de draft, adicionar ativação real e alterar readiness. Validar duas unidades da mesma empresa + empresaB: agenda concorrente, profissional compartilhado, caixa, lotes, transferências, pacote/gift/clube, comissões, reembolsos, campanhas/BI/export, permissões revogadas e sessões. Repetir regressões relevantes, manter evidências sanitizadas e commits locais. A publicação DEV permanece reservada ao conjunto final validado.

## Decisões de integração a implementar (não concluídas)

- Unidades são partições operacionais da mesma empresa, não novos tenants. Catálogo de produtos/serviços, cadastro de clientes e benefícios pré-pagos podem ser compartilhados conforme o papel. Agenda/atendimentos, caixa/estoque, indicadores e conteúdo clínico respeitam unidade; acesso clínico mantém consentimento. Não expor financiamento de outra unidade só para consultar saldo pré-pago da empresa.
- Unidade da sessão será exposta canonicamente como UUID adicional ou NULL principal. Operações exigirão contexto esperado no header para impedir formulário antigo gravar silenciosamente na nova unidade após troca. Chamadas legadas sem contexto devem representar principal ou falhar fechadas em filial. tenantApi deverá comparar empresa+unidade sob lock; migrar componentes e chaves de estado/caches para a unidade capturada no render.
- Company switch limpa unidade; unit switch não revoga sessões de outras empresas. Páginas pessoais (exportação/revogação de consentimento, histórico próprio) continuam por propriedade, sem serem escondidas por unidade da sessão ou módulo pago.
- Novas reservas/vendas adicionais exigem unidade ativa e direitos/limites vigentes. Obrigações existentes e correções financeiras autorizadas continuam disponíveis quando uma filial estiver inativa; não implementar arquivamento de unidade que já operou sem definir caixa/agenda pendentes.
- Idempotência continua por empresa: mesma chave em outra unidade deve falhar, sem devolver dados da primeira. Hash da principal preserva contrato legado; somente adicionais acrescentam identidade de unidade ao hash. Não reescrever hashes antigos.
- Próximo DDL: unitId nullable/FKs compostas nos pais BookingRequest, PosSale, PosCashSession, lotes/operações de estoque, BusinessExpense, SharedResource, disponibilidade e WaitlistEntry. Normalização de UUID da principal para NULL; unidade do pai imutável. Trocar índice de caixa aberto por principal NULL e adicionais por UUID, evitando dois caixas da principal com aliases. Filhos derivam unidade do pai e recebem checks de coerência.
- Serviços/profissionais precisarão de vínculos por unidade e horários por unidade, com conflitos do profissional ainda globais na empresa. Compatibilidade de novos cadastros legados deve ir à principal; cadastros intencionais de filial não podem vazar automaticamente para principal.

## Escopo operacional parcial já ligado (registro20)

Migration local `20261108150000_unit_operational_parents` adiciona9 pais e constraints sem reescrever ledger legado; principalNULL. PDV/caixa/comissão, lotes/movimentos/devolução FEFO, relatório/exportação/cursor, BI/despesas/contribuição e métricas de campanha agora filtram unidade. Saldo PosProduct continua agregado, apresentação deriva lotes da unidade. Replays por empresa rejeitam outra unidade. Recursos filtram salas/bloqueios/links, preservando atribuições em outras unidades; ocupação deriva da venda e reserva deriva do pedido. Contexto HTTP UnitGuard e Web tenantApi verificam unidade esperada contra sessão atual.

Isso não conclui multiunidades: manter adicionais DRAFT com trigger SQL bloqueante. Agenda principal recebeu filtro de unidade e grade independente, mas ainda faltam seleção pública, serviços/profissionais por unidade, SSE, confirmação/espera/reagendamento, clínica/reputação/IA/workers, pré-pagos e componentes/caches. Transferências/consolidação e gestão SELECTED também pendentes. Testes atuais com registros draft verificam armazenamento/rejeições, não homologação de operação entre filiais ativas. Evidências e contagens no progresso.

## Catálogo e rotas públicas — preparação adicional local

`20261108160000_unit_catalog_links` cria UnitService/UnitProfessional, backfill de metadados na principal e bootstrap de novos cadastros legados. OWNER configura vínculos por unidade com auditoria, paginação e proteção de compromissos futuros. Catálogo/novas solicitações/PDV/reagendamento respeitam vínculos e permissão vigente do profissional. Interface possui persistência real e rollback de checkbox em falha.

Agenda pública aceita slug de unidade e o propaga por catálogo, disponibilidade, carrinho, solicitação e espera. Principal explícita preserva idempotência legada; DRAFT não é listado nem aceito. Testes atuais: PostgreSQL225 completo e smoke real5cenários+base7, registro22. Esses positivos ainda são da principal: a proteção SQL de ativação adicional não foi removida. Faltam fluxo positivo entre2unidades ativas após todo escopo, SSE, clínica/reputação/IA/workers/benefícios, transferências/consolidação e UI operacional por unidade. Não declarar o módulo concluído.
