# Política de execução KALEND — fluxo automático DEV

Atualização do proprietário em 24/10/2026. Esta política sucede os gates gerais
anteriores; a versão anterior está preservada em
[histórico](homologacao/POLITICA_EXECUCAO_2026-10-24_ANTES_SIMPLIFICACAO.md).

## Autonomia e publicação

Executar desenvolvimento, testes, correções, builds, commits, Git e preparação
local autonomamente, preservando trabalho anterior. Publicação DEV, migration,
deploy e reinícios dos serviços DEV necessários já estão autorizados.
Não pedir confirmação rotineira nem comandos Git manuais ao proprietário.

Fluxo: Codex → Git local → push normal em develop → GitHub Actions → deploy DEV.
Manter workflows ativos e automáticos; não trocar por publicação manual. Alterar
somente o necessário para corrigir um risco técnico demonstrado.

## Controles indispensáveis da release

Antes de publicar, revisar commits/arquivos e confirmar fetch sem divergência
inesperada, destino SSH, conta e diretórios DEV, comandos efetivos, banco efetivo
da migration e backup recuperável atualizado de kalend_dev. Não imprimir secrets.
Migration deve utilizar identidade sem privilégios em PROD e alvo kalend_dev
validado antes do DDL. Credencial compartilhada não pode executar a migration.
A existência de sudo amplo é risco histórico a registrar; sua substituição por
toda uma arquitetura de isolamento não é pré-condição automática desta release.
Não executar wrappers administrativos ou código de aplicação como root.

Não exigir nova autorização para o que já foi permitido. Não exigir console
independente para tarefas sem alteração de SSH, sudoers ou autenticação
administrativa. Mudanças nesses mecanismos e em configurações compartilhadas
exigem escopo específico, impacto/rollback verificados e recuperação adequada.
Regras SQL limitadas exclusivamente a uma nova identidade DEV não autorizam
alterar regras das identidades administrativas ou de outros sistemas.

## Exceção temporária de backup restaurado da API DEV

A autorização KALEND-API-DEV-20261212 dispensa a comprovação de backup
restaurado, mesmo se não houver evidência válida. Vale exclusivamente no
workflow de push em develop, conta kalend-api-dev, banco kalend_dev, desde
12/12/2026 UTC até antes de 12/01/2027 às 03h UTC. Os dados de teste não
têm garantia de recuperação. O log registra a dispensa antes da migration
e novamente após confirmação do SHA. Não há autorização para criar backups.

A política em scripts/ops/dev-backup-policy.json limita o ledger às 58
migrations de 37e8753 ou às 63 de 62c3798 e a candidata às 63 verificadas.
Para revogar, versionar exception igual a null. Fora da janela ou do conjunto
autorizado, exige-se restauração de até seis horas, dump íntegro e ledger
correspondente. Identidade, permissões, checksums, schema, multiunidades e
rollback continuam obrigatórios. A exceção não se aplica à Web, main ou PROD.
O backup obrigatório de PROD permanece inalterado.

Cada tentativa usa diretório exclusivo. Preservar tentativas anteriores para
inspeção. Se houver ponteiro interrompido ou a revisão já estiver ativa,
interromper e conferir o ponteiro, o SHA e o histórico antes de intervir.
Nunca reutilizar ou apagar candidatos por presunção.

## Backup automático para a migration 64 em DEV

A autorização específica para retomar o lote SaaS cobre a captura no workflow
da API DEV da cadeia revisada de 63 migrations imediatamente antes da
migration 64. O par de checksums é verificado pelo gate. A exceção de backup
das 63 migrations continua com seu escopo original.

O workflow usa a conta `kalend-api-dev`, a identidade `kalend_dev_runtime`
e uma transação somente de leitura. Cada tentativa guarda o dump e sua prova
em um subdiretório privado da release, fora do checkout servido. A restauração
usa PostgreSQL 16 temporário, socket privado, TCP desativado e usuário SQL sem
superprivilégios. Depois da comparação de catálogo, ledger, contagens e
conteúdo de todas as tabelas, o cluster é encerrado. A prova verifica ainda
a integridade SHA-256 do arquivo. A prova do backup anterior permanece
preservada. Fora do par autorizado, segue o caminho normal de evidência
existente do gate.

O ensaio de CI exige recusa quando uma tabela está fora das permissões da
identidade de leitura e valida a aplicação da migration sobre a base testada.
O comparador da restauração exige o catálogo esperado do round-trip. Algumas
expressões CHECK passam a ter outro agrupamento textual de AND, e a assinatura
revisada do catálogo restaurado é exigida exatamente. Os checksums da origem e
da candidata continuam sendo verificados pelo comparador normal.
[Snapshot do pg_dump](https://www.postgresql.org/docs/16/app-pgdump.html) ·
[Restauração em transação](https://www.postgresql.org/docs/16/app-pgrestore.html)

## Backup automático para a migration 65 em DEV

O proprietário autorizou a captura e restauração verificadas pelo GitHub Actions
para o par de ledgers revisados 64 → 65 de `kalend_dev`. A captura usa o mesmo
procedimento privado e precede qualquer migration no banco DEV. O gate exige
uma prova correspondente ao ledger 64 e conserva as verificações de identidade,
integridade, catálogo e compatibilidade. Os checksums do par estão fixados em
`scripts/ops/dev-backup-policy.mjs`.

## Backup automático para a migration 66 em DEV

O proprietário autorizou a captura e restauração verificadas pelo Actions
exclusivamente para o par revisado de ledgers 65 → 66 em `kalend_dev`.
A identidade de captura continua restrita à leitura. O gate exige a prova
restaurada do ledger 65 e compara integridade, catálogo e checksums antes
da migration. A autorização por checksum não cobre mudanças posteriores.

## Backup automático para a Secretária IA em DEV

A tarefa de concluir a Secretária IA inclui a captura e a restauração verificadas
pelo GitHub Actions para o par revisado de ledgers 66 → 71 de `kalend_dev`.
A captura usa a identidade de leitura e o procedimento privado das transições
anteriores. Os dois checksums estão fixados no gate. A migration só pode começar
depois da restauração verificada do ledger 66. A autorização se limita à
candidata com os cinco arquivos aditivos revisados.

## Backup automático da correção de identidade em DEV

A publicação da correção de e-mail usa o procedimento verificável de captura e
restauração do par exato 71 → 72 em `kalend_dev`. O workflow captura o ledger
71 com a identidade de leitura, restaura em cluster isolado e verifica
catálogo, ledger e conteúdo antes do DDL. O par está fixado por SHA-256. Esse
procedimento atende à publicação da correção e não libera limpeza de QA.
A limpeza exige inventário atual, autorização por registro e prova de backup
própria para a janela da operação.

## Limites e verificação

Não modificar PROD, main, outros sistemas, serviços globais ou backups existentes.
Não usar force push, prisma migrate reset, reset destrutivo local, nem remover
controles de autenticação, permissões ou backup para forçar publicação.
PROD sem uso comercial não modifica esses limites.

Após push API e Web, acompanhar Actions; conferir SHAs, ledger/checksum, schema e
backfill PaymentEvidence, serviços DEV e jornadas reais com fixtures QA e
provedores sandbox. HTTP 200 ou ensaio local não são homologação real.
Sem cobranças reais ou mensagens a clientes reais sem autorização específica.
Não repetir auditorias/baterias aprovadas sem mudança relevante.

Prioridade: release DEV e homologação Super Admin; depois gateways e painéis.
Evidências e propostas antigas são históricas, não gates cumulativos do fluxo atual.
