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

## Resolução estrutural em PostgreSQL 16.15

O diff textual original foi reproduzido com o modelo de 37e8753 (58 migrations,
35 tabelas) e de 33cac29 (63 migrations, 37 tabelas). A contagem agrupa por
tabela. As categorias abaixo se sobrepõem.

| Origem | Diferença encontrada | Resolução |
| --- | --- | --- |
| Até 58 | 30 FKs com `ON UPDATE NO ACTION` no catálogo e `CASCADE` implícito no Prisma | Declarar `NoAction` no modelo e preservar as ações de exclusão já aplicadas. |
| Até 58 | 12 nomes de FKs de unidade e o índice de PaymentEvidence | Mapear para os nomes físicos existentes. |
| Até 58 | Cinco defaults de `updatedAt` e o UUID de PublicSignupConsent | Declarar os defaults já presentes no banco. |
| Até 58 | Cast explícito para `text` na expressão de data UTC de Notification | Usar a forma retornada pelo catálogo. |
| Até 58 | 11 índices parciais de unidade e `intake_current_revision_fk` deferível | Preservar os objetos SQL e verificar suas definições e estados no catálogo. O diff Prisma esperado registra apenas esses objetos. |
| 59–63 | PosLoyaltyCard apontava para exclusão em cascata no modelo | Preservar `RESTRICT` e o histórico de fidelidade. |
| 59–63 | ClientServiceGatewayConfiguration declarava exclusão restrita no modelo | Declarar `CASCADE`, como na migration 59. A configuração pertence à empresa e os vínculos restritivos dos registros financeiros permanecem. |

Executar `KALEND_PG_BIN=/caminho/pg16/bin node scripts/test-native-postgres.mjs --release-schema`
com Node 24. O ensaio aplica as primeiras 58 migrations, verifica checksums
e catálogo, aplica as cinco restantes no mesmo cluster e repete a verificação.
A saída `--report` apresenta as contagens e os digests para revisão. O CI
também compara o SQL sugerido pelo Prisma à diferença residual esperada. Ele
somente lê a saída e exige igualdade. A prova negativa desativa o trigger
financeiro numa transação revertida e exige que o comparador recuse o catálogo.

O deploy compara a estrutura esperada para o ledger real antes do DDL
e exige a estrutura candidata completa após o DDL. As definições são lidas
em uma transação somente de leitura. A checagem usa os objetos do schema
`public` e é independente dos controles de credenciais, grants, backup e
compatibilidade de artefatos.

### Compatibilidade com a API anterior

O ensaio usou código e Prisma Client gerados de 37e8753. Duas vendas manuais
e um estorno antes da atualização geraram liquidações APPROVED e REFUND_REVIEW,
com recibos, carteiras e consultas anteriores funcionando depois das
migrations. Uma terceira venda e seu estorno, executados com a API anterior
após a migration, deixaram um ciclo válido sem liquidação no novo ledger.
A API candidata recompõe essa projeção PDV antes de abrir a porta HTTP. A
regressão cobre a inclusão da liquidação ausente, a atualização de um estorno
que a API anterior deixou no estado APPROVED e a reexecução sem duplicação.
O ensaio com 37e8753 confirmou a recomposição após a terceira venda e estorno.

O piso de rollback continua exigindo um artefato compatível quando existem
carteiras sem venda, assinaturas CARD ou reservas condicionadas.
Nenhuma migration histórica foi editada.

O CI executa PostgreSQL 16.16. A comparação em 16.15 e 16.16 confirmou que
as mesmas constraints podem aparecer em ordens diferentes quando dois tipos
compartilham um nome truncado pelo PostgreSQL. A definição completa
desempata a ordenação sem descartar nenhuma constraint. Os catálogos das
duas versões geraram os mesmos digests para as duas etapas.
