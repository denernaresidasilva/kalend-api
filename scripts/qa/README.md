# QA local isolado pós-auditoria

Esta infraestrutura prepara testes técnicos e a próxima homologação independente. Não publica em DEV, não usa `kalend_dev`/PROD e não certifica integrações externas.

## Pré-requisitos

Node 24.21.0, dependências API/Web instaladas, binários PostgreSQL **16**, Python 3, OpenSSL e Chrome em `/usr/bin/google-chrome`. Indicar os binários pelo `KALEND_PG_BIN`. Os testes recusam execução root. Não usar credenciais de DEV/PROD nos comandos.

```bash
export PATH=/home/guest/.nvm/versions/node/v24.21.0/bin:$PATH
export KALEND_PG_BIN=/tmp/kalend-pg16-tools/root/usr/lib/postgresql/16/bin
# Ajustar o caminho dos binários conforme a instalação local.
env -u DATABASE_URL DOTENV_CONFIG_PATH=/dev/null npm run test:native
env -u DATABASE_URL DOTENV_CONFIG_PATH=/dev/null npm run qa:smoke
```

`test-native-postgres.mjs` cria um cluster novo em `/tmp/kalend-native-pg-*`, com nome aleatório `kalend_audit_ephemeral_*`, papel próprio e marcador de propriedade. Confere `data_directory`; aplica migrations somente nesse banco. O cluster é parado ao terminar; seus arquivos não são apagados automaticamente. Não reutiliza bancos anteriores e não executa `migrate reset`.

`qa:smoke` compila a API e uma cópia privada da Web sem `.env`/arquivos privados, sobe serviços em loopback e origens HTTPS distintas. Seeds usam serviços reais: duas empresas fictícias; proprietário, profissional, recepcionista, contador, cliente e Super Admin; serviços, estoque/lotes/materiais, caixa, pacotes, clube manual, gift cards, fidelidade, agendamento e comanda. As identidades são exclusivas desse banco. Não representam liquidação externa.

O smoke atual entra pelo formulário Web em seis perfis, confirma identidade e painel, captura screenshots/traces/storage states e falhas de console/rede. Exercita solicitação de recuperação, worker, captura SMTP local, reset pela Web e revogação de sessões. Registra `officialHomologation:false`. **Não cobre ainda todas as jornadas financeiras, estoque, resoluções ou módulos 2.0.**

## Sessão reutilizável

```bash
env -u DATABASE_URL DOTENV_CONFIG_PATH=/dev/null npm run qa:serve
```

O terminal informa apenas raiz privada e URL local. A raiz `/tmp/kalend-qa-integrated-*` contém `identities.private.json`, `runtime.private.json`, `recipients.private.json`, logs e artefatos privados. Diretório 0700 e arquivos 0600. Não publicar esses arquivos nem copiá-los para relatórios/commits. Storage states autenticados devem ser tratados como credenciais. A sessão serve até SIGINT/SIGTERM; então os serviços e o cluster próprio são encerrados. Não copiar states entre clusters/empresas.

O navegador deve usar as identidades pelo formulário de login em `/`, ou states gerados após essa autenticação. Um HTTP 200 de API não substitui essa prova. TLS autossinado e exceção de certificado existem somente no navegador local QA.

## Transportes

SMTP de captura fica exclusivamente em `127.0.0.1:1025`, aceita apenas a lista fictícia criada no cluster e mantém MIME privado em `smtp/`. O worker de recuperação usa o mesmo serviço de produção, com destino loopback imposto pelo ambiente QA. Aceite SMTP não comprova entrega externa. WhatsApp QA/device Push/provedor IA e gateways sandbox precisam de configuração/autorização de destinatários próprios; **não estão homologados por este harness**. Não usar contatos reais.

## Relógio virtual

A API QA usa preload `clock.cjs`, condicionado ao marcador do cluster novo e ao caminho privado. O arquivo `clock.private.json` aceita `{"mode":"realtime"}` ou `{"now":"2026-11-07T12:00:00.000Z"}`. Alterar somente esse arquivo na sessão QA. Não mudar o relógio da VPS. Date/Date.now da aplicação avançam; timers reais e PostgreSQL `CURRENT_TIMESTAMP` **não** avançam. Cenários baseados em SQL precisam fixtures com datas apropriadas; essa limitação impede declarar testes de tempo completos apenas movendo esse relógio.

## Runners visuais antigos

Na Web, `npm run test:browser` prepara cópia temporária sem `.env`, build com `https://api.kalend.invalid` e executa scripts antigos serialmente, com lock e prazo. São fixtures de apresentação, não substituem autenticação real, testes financeiros ou homologação DEV. Saída fica em `/tmp/kalend-web-fixture-*`. Não executar os scripts antigos diretamente contra um build apontando para DEV/PROD.

## Continuidade

Resultados técnicos ficam em `smoke.json` (resumo) ou `failure.json` e logs privados. Corrigir a causa de cada falha; não ignorar erros para promover homologação. Após a publicação integrada, iniciar uma rodada independente com matriz de jornadas/papéis/resoluções e destinatários QA autorizados. Este README não anuncia publicação nem prontidão comercial.

## Regressão técnica do estoque

Com uma sessão `qa:serve` em execução, usar a raiz privada informada por ela:

```bash
KALEND_QA_ROOT=/tmp/kalend-qa-integrated-XXXXXX npm run qa:inventory
```

O runner recusa raízes sem marcador e origens que não sejam localhost. Autentica pelo formulário Web os proprietários A/B, contador e profissional; valida identidade, empresa e painel. Usa a interface para entrada de lote e materiais; chama APIs reais do mesmo cluster para atender/finalizar/estornar/devolver, conferindo saldos e idempotência. O preço pago segue o total real com benefício do clube fictício, sem fixar o preço de tabela. Verifica permissões, isolamento e overflow do proprietário/contador em 320, 360, 375, 390, 430, 768, 1024 e 1366px. Guarda screenshots/traces privados e `inventory-smoke.json`; relatórios de falha preservam o ponto interrompido. Ao terminar, sai das sessões e retira somente os materiais criados pelo próprio ensaio. Não limpa o histórico financeiro QA nem altera serviços compartilhados. As operações de PDV pela API não substituem a futura jornada completa do PDV pela interface. Não chamar esta regressão local de homologação DEV.

## Equipe, auditoria e widget — 07/11/2026

`qa:smoke` também executa `team.mjs` e `widget.mjs` no mesmo cluster novo, com navegação autenticada real. A feature `booking_widget` é incluída somente no plano fictício criado para QA. A rotina de equipe altera e restaura restrições da recepção, prova acesso entre empresas negado e mostra o histórico como Super Admin. A rotina do widget salva pelo formulário, verifica QR carregado, incorpora o script em um documento separado, abre o catálogo real em nova aba, testa texto com HTML literal, isolamento e desativação. Estados e traces continuam privados; resumos em `team-smoke.json`/`widget-smoke.json`. Os sete cenários base permanecem separados desses quatro e três cenários novos. Nenhuma dessas rotinas é homologação oficial, prova de entrega externa ou aprovação comercial.

A incorporação deve ser compatibilizada com a política de conteúdo do site hospedeiro. O runner prova a incorporação em um site QA separado, sem afirmar suporte irrestrito a qualquer CSP/host ou leitura óptica em todos os dispositivos. O widget usa a agenda pública existente; não executa reservas em um iframe autenticado.

### Ensaio dirigido de planos

`KALEND_QA_SCENARIO=plan-modules npm run qa:smoke` mantém o cluster efêmero,
TLS, builds e jornadas base de autenticação/recuperação, executando somente o
helper adicional de planos. O JSON registra explicitamente o recorte. Não é
substituto do ensaio integrado completo: na validação final usar o cenário padrão
`full` sem a variável de recorte. Nenhum destes ensaios equivale à QA oficial.

### Anamnese e atualização PWA

Recortes `KALEND_QA_SCENARIO=intake` e `pwa-update` preservam builds/banco/TLS/base real e executam somente o helper indicado. `full` inclui ambos e os demais módulos. Estados privados de login Web do mesmo cluster são reutilizados com checagem de página/identidade para respeitar rate limiting; perfis sem estado entram pelo formulário. Nunca transportar states entre clusters.

`pwa-update.mjs` modifica temporariamente apenas sw.js na cópia Web privada, restaura no finally e prova cancelamento por formulário editado, gravação real entre abas, reload confirmado e offline/cache público. Não modifica sw.js do repositório nem configurações compartilhadas. Não representa instalação em Android/iOS ou entrega Push.

### Convites de equipe

Recorte `KALEND_QA_SCENARIO=team-invitations` usa empresas reservadas, endereço novo previamente autorizado em AMBAS as listas de transporte/sink e login Web real. SMTP aceita capabilities somente no mailbox local privado. Prova novo acesso profissional, senha existente preservada, dois papéis em empresas distintas, escolha de empresa, revogação e replay. `full` inclui esse helper; recuperação seleciona somente o MIME de recuperação entre as mensagens do sink.

Diagnóstico opcional `KALEND_QA_KEEP_FAILURE=true` mantém serviços loopback da execução marcada após falha para investigação. Não conta como teste aprovado. Encerrar somente o processo integrated correspondente por SIGTERM para cleanup normal e parada do cluster; verificar UID, cmdline, ambiente e marcador antes de sinalizar. O padrão continua limpar imediatamente. Nenhum servidor/SMTP compartilhado deve ser encerrado.

Após reboot, o cache de ferramentas pode ficar fora de /tmp: `KALEND_PG_BIN=/home/guest/.cache/kalend-qa/postgresql-16.15/root/usr/lib/postgresql/16/bin`. São pacotes oficiais bookworm extraídos localmente com SHA256 conferido; nenhum serviço PostgreSQL do sistema foi instalado. Clusters e dados seguem novos/isolados, não reutilizar DEV/PROD.

O recorte team-invitations inclui desativação/reativação: proprietário revoga vínculo A, a sessão Web A perde acesso, uma sessão independente do mesmo usuário em B continua, e reativação exige novo login sem recuperar o refresh revogado. Não altera identidade global nem cancela agendamentos/financeiro.

### Fundação de unidades (parcial)

`KALEND_QA_SCENARIO=unit-foundation npm run qa:smoke` prova cadastro/rename/archive de unidades inativas, limite real, oito larguras e tenant/perfis. O plano fictício tem multi_units/maxUnits3. O JSON declara operationalMultiUnitModuleComplete=false; não comprova agenda/caixa/estoque por filial. A ativação adicional continua bloqueada pelo banco até integração completa. `full` inclui este recorte sem substituir a futura homologação operacional multiunidades.

### Contrato local de IA por unidade

`KALEND_QA_SCENARIO=assistant` mantém banco efêmero, builds, TLS e base7; executa o formulário real da configuração de IA, a verificação do catálogo canônico, as negações de ativação sem provedor/perfil/empresa e oito larguras. `full` também inclui o helper. O artefato `assistant-smoke.json` declara `externalAiHomologated:false`: nenhuma conversa remota/WhatsApp, custo externo ou entrega real é homologada por esse recorte. Limites de mensagens/custo permanecem por empresa, apesar da separação dos indicadores por unidade.

## Preflight oficial de DEV sem transações

Execute `node scripts/qa/official-readiness.mjs` para consultar os health checks e a proteção das rotas de status. A sonda usa apenas requisições GET aos domínios fixos de DEV e recusa redirecionamentos. Com acesso autorizado, a sessão de Super Admin pode ser fornecida ao processo em `KALEND_QA_ADMIN_ACCESS`; a sessão de proprietário QA em `KALEND_QA_OWNER_ACCESS` junto de `KALEND_QA_COMPANY_ID`. Use apenas o valor do cookie de acesso, por meio seguro fora do repositório. O proprietário precisa estar selecionado na empresa indicada e usar a identidade de QA provisionada. Evite colar os valores em logs, histórico ou relatórios.

A saída mostra somente booleanos e status para os provedores. A presença de variáveis se refere ao processo que roda a sonda. Ela não lê variáveis da instância remota, não valida credenciais no provedor e não confirma entrega de webhook. Os ensaios de regressão da própria sonda rodam com `node --test scripts/tests/official-qa-readiness.test.mjs`.
