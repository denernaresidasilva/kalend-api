# Preflight local da API DEV em 12/12/2026

**Publicação interrompida antes do push.** Em PostgreSQL 16 isolado, aplicamos
a cadeia da revisão 37e8753 e depois as cinco migrations até 62c3798. O status
e os checksums do ledger passaram nas duas etapas. A comparação de cada banco
com o respectivo modelo Prisma retornou código 2 em ambas. Não houve leitura
do banco DEV. Os números abaixo descrevem a reprodução local.

| Relação com Company | SQL confirmado no catálogo | Prisma da candidata |
| --- | --- | --- |
| PosLoyaltyCard | ON DELETE RESTRICT | ON DELETE CASCADE |
| ClientServiceGatewayConfiguration | ON DELETE CASCADE | ON DELETE RESTRICT |

A primeira divergência vem de alteração no modelo. A segunda acompanha a
migration do gateway. Não aplicar o SQL sugerido pelo diff automaticamente.
Revisar a política de exclusão, preservar os checksums e reconciliar também
as 35 diferenças anteriores, incluindo índices e nomes de constraints.

## Revisão das cinco migrations

Não encontramos DROP TABLE, DROP COLUMN, TRUNCATE ou exclusão de registros.
Isso não comprova compatibilidade com dados reais ou com leitores antigos.

| Migration | Efeito e risco |
| --- | --- |
| client_service_gateway_configuration | Cria configuração com exclusão em cascata ao excluir a empresa. Diverge do modelo. |
| club_payments | Permite carteira sem venda, exige origem exclusiva e importa ciclos do PDV. Revisar valores, datas e unicidade antes do preenchimento. A versão anterior espera venda obrigatória. |
| club_agreement | Substitui a restrição de renovação manual para aceitar CARD. O código anterior desconhece esse modo. |
| club_booking | Acrescenta condição de renovação inicialmente falsa e lista vazia. A versão anterior ignora a condição quando ativa. |
| club_refunds | Inicializa estornos integrais para REFUNDED e impõe limites e trigger. Revisar qualquer escrita da versão anterior. |

O script recusa rollback para artefato sem suporte aos novos dados quando
detecta carteiras sem venda, CARD ou reservas condicionais. É preciso provar
o retorno seguro antes de publicar. A exceção de backup não libera esse risco.

## Diferenças herdadas

As 35 tabelas abaixo tiveram diffs idênticos nas duas comparações.

AiToolAudit, AuthSession, BookingAttribution, BookingRequest, BookingResourceReservation, BookingWidgetSettings, BusinessExpense, BusinessUnit, Campaign, GlobalCommunicationOutbox, IntakeAssignment, IntakeForm, IntakeResponse, IntakeResponseAccess, IntakeResponsePayload, IntakeRevision, Notification, PasswordRecovery, PaymentEvidence, PosCashSession, PosInventoryLot, PosInventoryOperation, PosSale, PosSaleLine, ProfessionalAvailability, PublicSignupConsent, ResourceBlock, ResourceUse, ReviewSettings, ReviewVisibility, ServiceResourceLink, SharedResource, TeamInvitation, VerifiedReview, WaitlistEntry.
