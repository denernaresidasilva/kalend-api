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
