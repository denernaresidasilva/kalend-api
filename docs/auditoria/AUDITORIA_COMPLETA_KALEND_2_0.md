# Auditoria completa KALEND 2.0

## Parecer executivo

**NÃO PRONTO para disponibilização comercial geral.** Há um núcleo operacional substancial, com jornadas históricas verificáveis em DEV e testes locais de integridade aprovados agora. A decisão negativa decorre dos bloqueios específicos abaixo, não da ausência dos módulos opcionais do roadmap.

- Dependências em versões afetadas, incluindo body-parser 2.3.0 em DEV e alertas críticos agregados em Next 16.3.8. O advisory de imagens tem mitigação por sharp 0.35.5; não foi demonstrada RCE nem se pode tratar todo alerta como exploração confirmada.
- Senha esquecida e troca de senha não têm fluxo implementado; fuso de solicitações e data inicial da agenda divergem entre dispositivos.
- Qualidade não é gate do deploy; a suíte E2E API atual tem uma falha. Pipeline migra antes do build e altera diretório ativo.
- Não há homologação financeira externa completa para o SaaS; PDV é registro manual conferido. Sinal e recorrência merchant/clubes não estão implementados. IA é contrato local sem provedor remoto.
- Entregas externas e instalação física da PWA não estão homologadas. Estoque está publicado, com teste de interface interrompido por seletor.
- Versão PROD, atestação do artefato ativo, backup/restore atual, RPO/RTO, isolamento operacional integral e monitoramento comercial não foram comprovados nesta auditoria.

Não foi identificado nestes ensaios um vazamento tenant, desvio de saldo, recebimento duplicado ou comprometimento em curso. A auditoria não é pentest exaustivo nem certificado de ausência de vulnerabilidades.

### Contagens e significado

Foram encontrados **15 módulos importados por AppModule** (incluindo infraestrutura como Prisma/Auth), **84 models Prisma**, **35 migrations** e **33 grupos funcionais de auditoria**. Os 33 grupos incluem áreas solicitadas sem módulo próprio no código. A matriz contém **181 capacidades**:

| Estado | Quantidade |
|---|---:|
| HOMOLOGADO, no escopo delimitado e datado | 70 |
| PUBLICADO NÃO HOMOLOGADO | 32 |
| IMPLEMENTADO LOCALMENTE, exclusivamente | 0 |
| PARCIAL | 22 |
| NÃO IMPLEMENTADO | 34 |
| COM DEFEITO | 6 |
| NÃO VERIFICADO | 17 |
| **Total** | **181** |

As 6 linhas com defeito representam 3 capacidades da aplicação (formatação/data/idempotência), 2 baterias de teste e a homologação de estoque bloqueada por automação. Não são seis módulos operacionais comprovadamente quebrados. “Homologado” preserva somente o cenário comprovado, predominantemente em 02/11 e 06/11, sem reexecutar mutações DEV agora. Nenhuma integração financeira externa foi promovida com base apenas em mocks. Existem **28 achados priorizados: 0 P0 comprovados, 12 P1, 14 P2 e 2 P3**. O alerta crítico do scanner é explicitado separadamente de exploração aplicada.

Pendências de desenvolvimento = 34 capacidades não implementadas; outras 22 são parciais. Pendência de prova = 32 publicadas sem homologação suficiente e 17 não verificadas. Esses totais são estados mutuamente exclusivos por linha, não estimativa de esforço ou porcentagem de produto concluído.

### Entregáveis

- [Matriz completa por capacidade](MATRIZ_FUNCIONAL_KALEND_2_0.md).
- [Análise de segurança](SEGURANCA_KALEND_2_0.md).
- [28 achados, com evidência e teste de aceite](PROBLEMAS_PRIORIZADOS_KALEND_2_0.md).
- [Plano de correção em seis etapas](PLANO_CORRECAO_KALEND_2_0.md).
- [Parecer de prontidão](PRONTIDAO_PRODUCAO_KALEND_2_0.md).

## Método, base e preservação

Data: **06/11/2026**, America/Sao_Paulo; leituras de runtime DEV aproximadamente 18h–18h15 (21h–21h15 UTC). Os horários exatos dos ensaios estão no catálogo abaixo. Foram lidas as políticas do workspace, a política permanente da API e AGENTS da Web. O pedido atual restringe explicitamente o trabalho a auditoria; ele prevaleceu sobre a autorização permanente de desenvolvimento/deploy DEV.

API: `e261ebd87b5c8a71c98b932860390cff9b8b07b6`.
Web: `18634eb60d2fa12125689ce7d97c8a6a6c0b5cc6`.
Ambas em develop; `git ls-remote` conferiu os mesmos SHAs sem fetch/push/alteração de branch. Os checkouts DEV foram conferidos por SSH nas contas e diretórios DEV correspondentes. Isso não constitui atestação criptográfica de que todo byte carregado em memória ou bundle servido veio do mesmo commit.

A API já tinha arquivos históricos e caches Python não rastreados. A Web já tinha `homologacao/scripts/inventory-dev.mjs` modificado e `inspect-inventory-dom.private.mjs` não rastreado. Foram preservados; não atribuir essas alterações à auditoria. Apenas os seis documentos em `docs/auditoria/` foram criados no repositório. Scripts/logs auxiliares ficaram em /tmp; nenhum segredo foi incorporado aos entregáveis.

Não houve commit, push, deploy, execução de migration em DEV/PROD, mudança de configuração, criação de sessão/conta/fixture DEV, envio, cobrança ou alteração do banco DEV. A inspeção SQL usou explicitamente **BEGIN READ ONLY**, com alvo validado como kalend_dev e timeout por consulta. Os testes com escrita usaram PostgreSQL 16 temporário novo ou bancos de teste/mocks locais, sem DATABASE_URL de aplicação. Aplicar SQL de migrations no cluster efêmero serviu somente à construção do ambiente QA autorizado pelo pedido, não à migração do sistema.

PROD não recebeu acesso HTTP/SSH/SQL nesta sessão. A autorização condicional para verificações não invasivas não foi usada para inferir acesso administrativo. `main` foi consultada como referência remota: API `fbbf7032e7ee02d4adf40103c604be942740f2b4`, Web `40af7be551052a358d16832f04101d2a9c4eb347`. **Não são declarados SHAs em execução em PROD.**

## Histórico confrontado com o código

O histórico contém evolução coerente da agenda, operação de 02/11 e expansões 2.0 em 06/11: espera `2692ccb`, confirmações `c6121fa`, IA `7355cf2`, pacotes `8379140`, clubes `cd556c5`, gift cards `67e89fc` e estoque `e261ebd`. Os commits correspondentes Web culminam em `18634eb`. Os models/migrations/rotas/componentes associados existem e as migrations estão no ledger DEV.

Os relatórios operacionais de 02/11 foram localizados na raiz do workspace, não presumidos na API. Seus JSONs contêm checks de jornadas individuais. O relatório de continuidade anterior lista PDV/comissões como pendentes; o relatório operacional posterior e seus JSONs demonstram avanço. Portanto, aquela lista de pendências não descreve o estado final atual. Por outro lado, a frase “módulos operacionais concluídos” não inclui pagamentos remotos, CRM completo, férias, autoagendamento interno e todas as telas/dispositivos.

O índice de `KALEND_2_0_PROGRESSO.md` diz confirmações publicadas e estoque em desenvolvimento; o corpo contém jornadas aprovadas de confirmação operacional e commits de estoque já publicados. A matriz desta auditoria usa código, ledger e JSONs por cenário para resolver a inconsistência, preservando sinal como não implementado e estoque como publicado sem homologação completa.

## Arquitetura e qualidade de implementação

A API é um monólito modular NestJS: autenticação/tenant, comercial SaaS, cadastros globais, agenda, operação financeira, comunicação, notificações e assistente. PrismaPg usa PostgreSQL; a infraestrutura de filas é Outbox/Delivery em PostgreSQL. Não foi identificado Redis/BullMQ como dependência ou condição necessária do desenho atual. PostgreSQL é também barramento LISTEN/NOTIFY da agenda e storage dos limites de taxa. Isso simplifica atomicidade, mas concentra disponibilidade e carga no banco.

Os controllers globais usam AdminGuard. Os tenant controllers operacionais combinam TenantGuard, ProductAccessGuard e TenantRoles. Não há ValidationPipe global, mas isso não significa entradas sem validação: `common/validation.ts` rejeita campos desconhecidos, valida inteiros/UUID/strings e os serviços conferem preço, pertença e estados. Valores de dinheiro são centavos inteiros; percentuais em bps, materiais em milésimos e custos acumulados em BigInt. Testes de arredondamento/limites e concorrência são relevantes; não houve processamento de dinheiro externo nesta auditoria.

`OperationsService.change` revalida vínculo e direito dentro de transação Serializable com lock advisory por empresa. Esse lock protege finalização/recebimento/estoque/carteiras simultâneos, mas serializa mutações de uma empresa. `finalize` coordena estoque, pacote, gift card, comissão, fidelidade, follow-up e evento no mesmo commit. Consistência é uma vantagem; acoplamento e duração de transação são riscos de manutenção/escala. Controllers de vários domínios residem em operations.module.ts, e há trechos extensos comprimidos que dificultam revisão.

A Web usa App Router, componentes cliente, AuthProvider e helpers `api/tenantApi`. As chamadas usam credentials include/no-store; empresa/usuário são verificados antes da chamada tenant. Web Locks serializa seleção/chamadas entre abas, BroadcastChannel invalida contexto e respostas antigas são descartadas em componentes. O backend continua sendo a autoridade, sem confiar em `companyId` de payload. Não há um store genérico que centralize todos os dados; múltiplos painéis podem disparar leituras próprias.

SSE carrega sinal de refresh e revalida sessão/vínculo/direitos a cada ciclo, não transmite diretamente carteira de outro profissional. Há reconexão e polling. As notificações PG não são duráveis; o estado canônico continua no banco e a reconexão força reload. O limite de 3 conexões por sessão é em memória da instância, não global por cluster. Backend e frontend não têm timeout uniforme de ponta a ponta: transport Web depende do fetch/AbortSignal do chamador; transports externos têm timeouts e tamanho máximo definidos.

Não foi demonstrado serviço morto removível, duplicação funcional danosa ou incompatibilidade de dependência em Node 24.21.0. Existem helpers de moeda/formatação e políticas espalhados; a inconsistência de timezone comprova custo dessa dispersão. A primeira tentativa no Node padrão 18 falhou no carregamento de `node:util.styleText`; todas as suítes principais foram repetidas no Node 24.21.0 instalado, igual à versão do deploy. Esse erro inicial é do ambiente de execução local, não da aplicação em DEV.

## Multiempresa e papéis

A chave de seleção vem da sessão do servidor e precisa de Membership ativa. Usuário pode ter uma Membership por empresa; seleção é validada. Perfil profissional e cliente carregam companyId; as relações operacionais usam FKs compostas id/companyId. Guard não aceita elevar papel pela entrada. Super Admin é privilégio global do usuário; ADMIN é administrador/gerente do tenant, não outro Super Admin. O enum atual não tem MANAGER distinto nem visitante como membership; visitante é contexto público limitado.

Os testes de A/B e profissionais cobrem agenda, PDV, carteiras, estoque, relatórios e ferramentas IA em escopos definidos; as jornadas históricas demonstram negativas de acesso. SQL bruto financeiro/estoque revisado usa parâmetros template e companyId; a única ocorrência de executeRawUnsafe identificada no runtime é SQL constante de transação somente leitura em QA simulation. Não foi encontrado SQL dinâmico derivado do usuário nesses caminhos.

Não há RLS ativa em nenhuma das 85 tabelas DEV nem extensão Prisma impondo tenant global. A estratégia depende da disciplina dos serviços e guards; FKs não filtram SELECTs. Registrar risco de defesa em profundidade, sem inventar IDOR. Cache Web autenticado é no-store e SW não guarda páginas/API. Seleção de empresa por sessão exige cuidado com chamadas diretas fora dos helpers e clientes que não usam Web Locks; não foi demonstrado cruzamento de dados por corrida nesta auditoria.

Papéis fixos: OWNER/ADMIN gerem, RECEPTIONIST opera agenda/PDV/caixa, PROFESSIONAL vê e executa próprio, ACCOUNTANT consulta operacional/estoque sem escrita, CLIENT vê seu histórico/carteiras. Não há permissões individuais configuráveis para autorizar caixa a apenas parte da recepção. Cadastro completo de equipe/CRM tenant não foi encontrado; perfis profissionais dependem de vínculos preexistentes. Mais detalhes por capacidade estão na matriz e K-28.

## Banco e integridade

Inspeção DEV: 84 models de negócio mais `_prisma_migrations` = 85 tabelas; 35 migrations concluídas, nenhuma rolled_back e todas com checksum SHA-256 igual ao arquivo no checkout DEV. As 893 colunas escalares/enums declaradas no schema foram comparadas por tabela/nome: zero ausentes e zero extras nos models. Essa comparação não cobre defaults/tipos/índices/triggers integralmente; não declarar drift estrutural zero só por isso.

Metadados públicos: 148 FKs, 51 CHECKs, 85 PKs; catálogo pg_constraint reportou 1 constraint de unicidade, mas há também **índices únicos**, usados pelo Prisma. O número de constraints `u` isoladamente não mede unicidade. Não foram encontrados índices inválidos no recorte public. Migrations de carteiras/estoque definem checks de sinal/limites e triggers imutáveis. As suítes nativas aplicaram o conjunto completo em PostgreSQL 16 novo, exercitando SQL/triggers/locks reais.

Três invariantes agregados DEV, sem ler nomes/contatos: zero produtos controlados com stockMilli diferente da soma de lotes; zero gift cards com saldo diferente da soma de movimentos; zero comandas em PAID cujo total difere de recebimentos menos refunds. São checks direcionados, não conciliação bancária nem prova de que cada registro é legítimo. PaymentEvidence: 5 registros, 3 APPLIED e 2 REVOKED, preservando agregado histórico. Não houve alteração para “corrigir” divergências.

Não se identificou migração pendente no ledger lido; drift de todos os índices, planos de execução e órfãos históricos de cada tabela não foi certificado. Soft delete não é universal: ativos/status são usados em vários cadastros; company/user têm caminhos de exclusão condicionados e cascatas/restrições. Histórico financeiro/carteiras possui proteções no serviço e banco. Retenção geral de PII, trilha administrativa uniforme e purge de buckets/IA permanecem lacunas. Não foi declarada tabela sem uso apenas por não haver registros: cada model representa contrato/teste ou funcionalidade.

## Super Admin e comercial SaaS

Dashboard, empresas, usuários, planos, assinaturas, finanças SaaS, gateways, eventos webhook, comunicação e configurações têm páginas/componentes e contratos API reais. Auth/AdminGuard protege consultas globais. Criação manual e trial público têm transações e validações; testes locais não criaram empresa em DEV nesta sessão. Direitos administrativos e evidência de pagamento são separados, e bloqueio administrativo não deve ser revertido por pagamento.

Fluxo cadastro → trial → expiração → plano → checkout → pagamento → ativação: contrato implementado e testado em partes. Cadastro/trial/acesso local foram exercitados; criação/abertura idempotente de checkout PagBank SANDBOX tem prova histórica. Pagamento aprovado, callback legítimo e ativação externa completa não têm prova suficiente. Estado de gateway “CONNECTED” é configuração/teste de conectividade, não venda liquidada. Recorrência SaaS tem adapters; não foi homologada remotamente. Scheduler financeiro é uma dependência operacional a atestar.

DEV tem somente GatewayConfiguration PAGBANK, SANDBOX, CONNECTED e enabled. Stripe/Mercado Pago/Asaas têm adapters mas nenhuma configuração observada nesse inventário. Segurança de webhooks inclui rawBody/assinatura, ambiente e consulta autenticada conforme provedor; persistência/reprocessamento/idempotência são cobertos localmente. Nenhum callback foi enviado a DEV para auditar. As configurações de gateways tiveram smoke histórico de interface em 390/1440; isso não homologa finanças externas.

## Painéis e jornada cliente

O proprietário tem painel real consolidando agenda, solicitações, catálogo/equipe profissional, operação PDV, comissões, automações, fidelidade, espera, confirmações, pacotes, clubes, gift cards e estoque. Não há uma página de menu independente para cada item do roadmap: várias áreas são painéis/details na mesma rota. Não tratar presença de painel como CRUD completo. Dashboard de lucratividade, CRM completo, campanhas em massa, marca da empresa e permissões granulares continuam parciais/ausentes.

O profissional usa TenantOperations no modo de papel, com agenda e comissões próprias e execução de atendimentos; não possui criação interna de agendamento nem cartão público dedicado completo. Recepção aprova/recusa/reagenda e opera PDV/caixa conforme papel fixo. Contador tem relatório operacional e CSV sem finanças SaaS; despesas gerais/contas a pagar não têm modelo implementado. CSV já previne fórmulas por prefixo, mas exporta somente o recorte retornado.

Cliente tem convite/ativação, login, histórico, pacotes, clubes, gift cards, fidelidade/indicações, espera e consentimentos próprios. Identidade ativada exige autenticação ao usar seus contatos. Cancelamento pode ser feito pelo link de capacidade; pedido de reagendamento depende de operador para efetivar. Não há uma jornada completa de autoatendimento de reagendamento nem cupom no checkout público. Perfil/foto e alteração de senha na conta explicitamente indisponíveis são lacunas reais, não botões falsamente funcionais. Não foram enumeradas ações sem comportamento onde não houve evidência.

## Agenda, espera e confirmações

A jornada catálogo/serviço/profissional/data/horário/carrinho/identificação/solicitação/aprovação possui código conectado e evidência DEV histórica. Há até oito serviços, snapshots de preço/duração, retenção temporária de pedidos, verificação de sobreposição profissional/cliente e locks em ordem estável. Aprovação revalida disponibilidade. Conclusão operacional ocorre no PDV, preservando estado/histórico do agendamento. A criação de comanda avulsa não insere compromisso na agenda.

Faltam bloqueios/férias/exceções por data, alocação de salas/equipamentos e criação interna de agendamento dedicada. Grade semanal é editável. Reagendamento preserva snapshots, revalida disponibilidade em transação e invalida links antigos. A empresa governa regras backend e exibição no cliente/agenda, mas requests no operador e dia inicial usam fuso local: K-04/K-05. Repetição de idempotencyKey com corpo diferente devolve pedido existente sem conflito: K-06.

Espera mantém preferências/FIFO, oportunidades temporárias que não reservam exclusivamente, valida consentimento e usa agenda canônica na conversão. Dois clientes não ganham uma reserva só por receber oportunidade; concorrência é revalidada. Limites de busca e lote não equivalem a fairness/escala homologada. Envio real continua não comprovado.

Confirmações usam token aleatório de 256 bits, hash no convite, prazo e uso/replay controlados; Web remove token da barra e define no-referrer. O token ainda precisa compor URL na Outbox para transporte; reduzir acesso/retê-lo indefinidamente seria risco interno. Histórico de comparecimento/mudança é persistido com imutabilidade. Falta de resposta preserva agendamento por padrão; cancelamento automático exige entrega/READ e sem comanda ativa. Não existe prova atual de entrega para validar todas as regras automáticas. Sinal é rascunho que recusa enabled; não cobra, não credita PDV nem devolve dinheiro.

## PDV, caixa e finanças

Comandas/recebimentos/estornos usam centavos e idempotência com comparação de payload, locks/transações e trilha de auditoria. Finalização exige serviços concluídos e cobertura integral; caixa precisa estar aberto; devolução em dinheiro verifica saldo. Produtos e serviços vêm do catálogo, não de preço arbitrário do navegador. Comissão/fidelidade/prepago são reconciliados por eventos/ledger. Testes PG exercitaram concorrência de recebimentos, dupla finalização, estorno e saldos.

**Payment SaaS**, **PosReceipt manual**, **crédito pré-pago** e **PosRefund manual** são entidades distintas. PIX/cartão no PDV são métodos registrados pelo operador, com confirmação e referência; não houve autorização/adquirência automática. Não é correto afirmar “PIX confirmado pelo banco”. Relatório exclui resgate/restauração gift card dos totais de caixa externo; recebimento externo no nome do relatório significa entrada fora da carteira interna, não prova bancária. Comissões pagas são registros conferidos, sem transferência bancária automática.

Pacote é produto virtual financiado, com sessões individualizadas; compra e consumo não geram receita/pontos duplicados. Reserva de sessão não é consumo; só finalização legítima consome. Estorno suspende usos futuros e revisa comissão/pontos proporcionalmente. Clube do cliente tem ciclos de calendário da empresa, renovação manual, suspensão/cancelamento e benefícios financiados; não é assinatura SaaS. Gift card tem código aleatório/hash/cifragem por contexto, destinatário fixo, saldo financiado e resgate parcial somente em serviços; não é transferível nem resgatável em produtos/agenda pública neste escopo.

## Estoque e falha Playwright investigada

Código publicado permite ativar controle de produto existente, categoria/fornecedor/lote/validade, quantidades fracionadas, custo, mínimos, entrada/ajuste/perda/inventário, FEFO e material por serviço. Baixa ocorre na finalização da comanda, na mesma transação; insuficiência reverte finalização. Refund financeiro não repõe material fisicamente. Devolução vinculada limita quantidade ao que saiu, com motivo e idempotência. Produtos antigos não passam a controlar estoque silenciosamente. Transferência entre unidades não existe.

A evidência `/tmp/kalend2-inventory-dev.json`, encontrada antes dos testes desta auditoria, tem **1 PASS** para entrada mobile/permissão contador/tenant e **1 FAIL**: timeout no getByLabel exato “Serviço a configurar”. A automação ainda chama login/tenant e cria/muda dados DEV; por isso não foi reexecutada sob este pedido. O PASS anterior e o ponto de parada afastam “falha de login” como explicação daquele timeout, sem certificar a sessão em todas as tentativas.

Foi reproduzido o DOM relevante em Chromium **local sem rede**: label envolvendo select e options. `getByLabel(...,{exact:true}).count()` retornou 0, seletor parcial 1 e select visível true. Isso comprova uma causa de seletor suficiente para explicar o erro, não um defeito de estoque. Os ajustes locais anteriores só mudam escopo/espera e mantêm exact:true; não há artefato PASS completo posterior localizado. Não foi provado que o módulo inteiro falhe, nem que autenticação/navegação estejam universalmente corretas. **Estoque publicado não homologado**; QA de estoque com defeito de automação. Teste unitário/PG verde não muda esse status.

## IA, comunicação e módulos restantes

IA registra UnconfiguredAiProvider no módulo; settings/ferramentas consultam serviços/agenda e aplicam entitlement/quotas/escopo de cliente. Não executa SQL recebido nem confirma preço/pagamento do modelo. Testes de prompt malicioso cobrem contrato local com provedor de teste, não segurança de um futuro modelo remoto. Não há ponte WhatsApp → provedor → resposta nem handoff operacional/histórico autorizado completo. Métricas remotas ausentes não são receita/conversa/custo zero.

Comunicação usa templates por canal, consentimento por empresa/cliente, Outbox/Delivery, claim/retry/uncertain e transports existentes (Evolution, SMTP/Gmail, Web Push/Meta conforme contrato). Falha após aceite pode exigir estado incerto, não retry cego. Eventos criados, expandidos, processados e aceitos são estados diferentes de entregue/lido. Agregado DEV: 64 ACCEPTED, 101 UNSENDABLE, 1 FAILED; não informa destinatário nem permite atribuir cada causa. Não há DELIVERED/READ nesse recorte; isso não prova que nada chegou, apenas falta comprovação no ledger consultado.

Follow-up por serviço tem jornada histórica de fila única e consentimento; aniversários/campanhas de massa não foram encontrados. Gift card/espera podem criar aviso sem expor segredo de código, mas entrega externa permanece pendente. Canais exigem autorização/consentimento/template/configuração válidos; worker habilitado não torna canal homologado.

Os demais módulos foram pesquisados em models, módulos Nest, rotas e componentes: BI tem somente indicadores financeiros/custo parcial, UTMs existem na landing mas não atribuição financeira operacional, maxUnits é limite de plano sem entidade de unidade, link de agendamento existe sem widget/QR/botão incorporável completo, termos/consentimentos não são anamnese/documentos/assinatura eletrônica. Avaliações e recursos compartilhados não possuem módulo próprio. PlanFeature e assertFeature cobrem monetização de módulos existentes; adicionais/compras de add-ons não existem. Paletas já foram implementadas apesar de expansão visual no roadmap ainda não concluída.

## PWA, UX e acessibilidade

Manifest, ícones, registro/update de SW, Push e roteamento seguro de notificationclick existem. `public/sw.js` explicitamente não tem fetch handler/Cache Storage. Isso evita cache de dados tenant, mas significa **ausência de operação offline/sincronização**, não offline homologado. Instalação em aparelho físico, iOS/Android e atualização instalada não foram exercitados agora.

Login DEV foi aberto sem cookies em Chromium, com bloqueio local de todas as chamadas API e de qualquer método que não fosse GET/HEAD de assets Web. Nas larguras **320, 360, 375, 390, 430, 768, 1024 e 1440**, houve 1 campo email e 1 senha, nenhum overflow horizontal e nenhum pageerror. Isso verifica layout/login público, não autenticação nem tabelas/modais de todos os painéis.

Os JSONs históricos cobrem paletas (40 combinações), painéis cliente/proprietário/profissional/contador/recepção e componentes recentes em 390 e desktop, com ajustes reais de overflow. Foram encontrados labels, loading, vazios, erros e botões de retry em código; AccountSecurity/AccountProfile declaram recursos indisponíveis. Não foi realizado censo manual interativo de cada botão de todas as telas em todos os breakpoints; matriz marca isso NÃO VERIFICADO. Navegação por teclado completa, leitor de tela, zoom, contraste medido de todas as combinações/telas e menus sobrepostos ainda exigem bateria específica. Não registrar como defeito visual o que não foi observado.

Uma tentativa adicional de `node --test tests/*.browser.cjs` não produziu homologação: 6 arquivos, 2 falhas/4 cancelados. Esses runners autônomos iniciam servidores/Chrome com recursos fixos e pressupostos de build/fixtures. Erros de elementos null/pendências no event loop foram registrados. Não executar isso como prova de defeito do produto; exigir runner isolado e execução documentada. Não houve envio/cadastro/pagamento por esses scripts; são fixtures locais, e a tentativa não certifica qualquer viewport.

## Testes executados nesta auditoria

| Bateria | Resultado agora | Natureza e limites |
|---|---|---|
| API npm test, Node 24.21.0 | **968/968**, 70 arquivos | Unitários/contratos; parte mockada. ~18,18s. |
| API npm run test:e2e | **252 PASS / 1 FAIL**, 15 arquivos | HTTP local; mocks e/ou PGlite conforme suite; não DEV real. ~106,98s. |
| PostgreSQL 16 npm run test:native | **136/136**, 5 arquivos | Cluster efêmero privado novo, migrations/locks reais; ~72,28s; cluster parado no finally. |
| Web npm test, Node 24.21.0 | **412/412** | Node/DOM/testes de contrato, não 412 jornadas reais DEV; ~21,26s. |
| API lint | PASS | oxlint com tipos, sem correção de arquivo. |
| Web lint | PASS | eslint, sem --fix. |
| API/Web tsc --noEmit --incremental false | PASS | Sem gerar build/tsbuildinfo. |
| Browser scripts antigos | **2 FAIL / 4 cancelados**, 6 arquivos | Runner não homologado nessa invocação; K-09. |
| Reprodução seletor estoque | PASS do diagnóstico | HTML isolado, select visível e seletor exato sem correspondência; não jornada integrada. |
| Login público responsivo | **8 larguras aprovadas** | API bloqueada, nenhuma submissão. |
| npm audit --omit=dev | API 6 pacotes, Web 1 pacote | Metadados atuais do registry; contagem por pacote, não por CVE. |

Testes existentes não executados: Playwright homologacao completo, scripts de jornadas DEV que criam fixtures/sessões/recebimentos, testes com provedores externos e hardware. Builds API/Web têm logs históricos da release; **não foram refeitos** nesta auditoria para preservar artefatos do workspace e evitar confundir build com homologação. Typecheck/lint atuais e builds históricos são evidências distintas. Cobertura percentual não foi medida; número de testes não mede cobertura de rotas/estados/papéis. Nenhum teste novo foi adicionado ao sistema.

A suíte nativa contém testes de concorrência real (lock-evidence: dois backendPids distintos, blocked=true, poolMax=6). PIDs não foram usados como prova de ambiente real DEV. Testes usam guardas de alvo efêmero, nome aleatório, diretório /tmp e checagem de data_directory antes de DROP/TRUNCATE no cluster de QA. Não rodaram com credenciais DEV/PROD.

## Desempenho e escalabilidade

Foram feitas amostras leves, sem carga: Web DEV / respondeu 200 em ~0,388s, API health 200 em ~0,173s; endpoints protegidos anônimos responderam 401 em ~0,059–0,286s. Esses números incluem rede de um cliente e não são p95/SLO nem tempo de jornada autenticada. Sem EXPLAIN ANALYZE de consultas de negócio, profiler, bundle analyzer, teste de carga ou benchmark financeiro. Não foi demonstrada lentidão comercial.

Gargalos prováveis por código: consulta de disponibilidade varre intervalos do dia e gera slots em loops; espera pode consultar disponibilidade repetidamente para candidatos e usa lotes limitados; lock por empresa serializa todo PDV/carteiras/estoque; várias consultas por item de agenda podem formar N+1 limitado aos oito serviços; painéis puxam cadastros sem paginação uniforme; SSE/polling e AuthService adicionam consultas de sessão/entitlement. Relatório financeiro usa agregações sobre todos os lançamentos, mas detalhe/CSV só 200 por categoria. Estoque tem limites anunciados, mas arrays auxiliares de categorias/fornecedores/serviços não têm limite uniforme. Não remover proteções transacionais para “otimizar” sem medir.

Índices de agenda (company/professional/time), status e identidades/idempotência existem em schema/migrations. A adequação para grande volume e o plano de execução específico precisam de massa isolada. Ausência de testes de carga é lacuna de evidência, não prova de incapacidade. Métricas a definir: p95 disponibilidade/solicitação/finalização, espera de lock, idade da Outbox, latência de scheduler, reconexão SSE e tamanho do bundle.

## Infraestrutura, DEV e PROD

Workflows só disparam push em develop e conferem conta/hostname/diretório DEV. API tem `check-dev-migration.mjs` e prisma.dev.config.mjs, que exigem 127.0.0.1/kalend_dev/kalend_dev_migrator; o runtime lido em DEV foi kalend_dev_runtime, sem superuser/createdb/createrole/bypassrls. Isso é evidência positiva, não inspeção integral de pg_hba/firewall/PROD. A inspeção sudo -n -l foi somente leitura; sua acessibilidade não foi interpretada como prova de root nem de isolamento completo. Nenhuma ação sudo administrativa foi executada.

O timer `kalend-communication-worker-dev.timer` estava active/waiting, com último disparo em 06/11 21:08:31 UTC; service User=kalend-api-dev, Result=success, ExecMainStatus=0, inactive entre execuções. Flags do .env lido: worker=true, scheduler=false, QA=false. Isso não prova env efetivo do processo systemd nem todos os runners; precisa esclarecer scheduler financeiro/limpezas. Health comprovou API e banco online, não estabilidade prolongada ou supervisão de todos os processos.

Consulta de GitHub por connector disponível retornou statuses vazios e runs vazios: o wrapper de runs filtra eventos PR, mas estes workflows são push. Fallback REST somente leitura recebeu 401 sem expor credencial. **Não foi possível confirmar a execução mais recente de Actions do estoque.** IDs históricos dos documentos permanecem evidência histórica, não validação atual por API GitHub. Não foram disparadas novas execuções.

Riscos objetivos do pipeline: nenhum gate de testes/lint/audit; migrations antes do build; dependências e checkout alterados no diretório ativo; cancel-in-progress pode interromper sequência; Web não faz health final no workflow. O conjunto não fornece publicação atômica ou recuperação comprovada de qualquer ponto. Manter Actions/develop, mas endurecer sequência em trabalho futuro autorizado.

HTTPS validou na leitura padrão. Respostas 200 públicas têm nosniff, SAMEORIGIN e referrer-policy; faltam HSTS/CSP geral/Permissions-Policy nos endpoints amostrados. X-Powered-By expõe Express/Next. Não houve varredura de portas, brute force, probe destrutivo, leitura de dados pessoais ou teste de SSRF/XSS em DEV. Logs operacionais integrais não foram despejados para não coletar PII/secrets. Backup de estoque tem registro histórico de restore de 79 tabelas/34 migrations antes da migration de estoque; DEV atual tem 85/35. Isso é coerente com backup pré-expansão, mas não comprova backup atual recuperável nem RPO/RTO de PROD.

## Catálogo verificável de evidências

E01 — `src/auth/{auth.controller,auth.service,auth.guard,tenant.guard,auth.http,auth.config,auth-rate-limit.service}.ts`; `test/auth.e2e-spec.ts`; Web `lib/{api,company-selection}.ts`. Leitura atual + execução local; sem sessão DEV criada.

E02 — `src/{companies,users,plans,subscriptions,dashboard,finance}/`; `src/billing/`; Web `app/super-admin/`; `docs/homologacao/SUPER_ADMIN_MATRIZ_2026-10-21.md`. Documento antigo usado como roteiro, não certificado atual.

E03 — [Revisão de gateways](../homologacao/GATEWAYS_REVISAO_2026-10-25.md), [smoke sanitizado](../homologacao/evidencias/2026-10-25-gateways/release-smoke.json), `pagbank-callback-resume.json` no mesmo diretório. Histórico com limites externos explícitos.

E04 — workspace `RELATORIO_CONTINUIDADE_KALEND_2026-11-02.{md,json}`. JSON contém 49 checks por cenário, incluindo catálogo, profissionais, carrinho, tenant, convite, SSE e interface. Não todas as features do produto.

E05 — workspace `RELATORIO_OPERACIONAL_KALEND_2026-11-02.md` e `EVIDENCIAS_OPERACIONAIS_KALEND_2026-11-02.json`: PDV, comissões, contador, automações/fidelidade e paletas; 57 checks históricos, sem liquidação/entrega externa.

E06 — [Espera](../homologacao/evidencias/kalend2-waitlist-dev-2026-11-06.json) e [confirmações](../homologacao/evidencias/kalend2-confirmation-dev-2026-11-06.json). Quatro grupos PASS em cada um; confirmar no JSON o escopo, sem promover sinal financeiro.

E07 — [Contrato IA](../homologacao/evidencias/kalend2-ai-contract-dev-2026-11-06.json), [pacotes](../homologacao/evidencias/kalend2-packages-dev-2026-11-06.json), [clubes](../homologacao/evidencias/kalend2-clubs-dev-2026-11-06.json). Contrato IA, carteira financiada e ciclo manual, não provedores remotos.

E08 — [Gift cards](../homologacao/evidencias/kalend2-gift-cards-dev-2026-11-06.json): quatro grupos PASS, incluindo privacidade, resgate/caixa e estorno.

E09 — `/tmp/kalend2-inventory-dev.json` histórico: 1 PASS e timeout de seletor (transcrito na seção estoque). Código `homologacao/scripts/inventory-dev.mjs` e `inventory-panel.tsx:557`. Reprodução local nesta sessão: exactLabelMatches=0, partial=1, selectVisible=true, sem rede. Artefato temporário pode desaparecer; este documento preserva o resultado sanitizado necessário à retomada.

E10 — consultas SQL DEV READ ONLY preservadas no resumo abaixo: ledger 35 aplicado/checksums iguais; 85 tabelas; 893 colunas escalares sem discrepância de nomes; 0 índices inválidos; 0 RLS; 148 FKs e 51 checks; invariantes direcionados zero; PaymentEvidence 3 APPLIED/2 REVOKED; AuthRateLimit 1178/1176 vencidos; provider PagBank sandbox. Sem SELECT de contatos/códigos/segredos.

E11 — logs atuais em `/tmp/kalend-auditoria-{api-unit,api-e2e,native,web-test24,web-browser,api-lint,web-lint,api-types,web-types}.log`; resultados consolidados na tabela de testes. Logs não foram copiados integralmente para Git. Abaixo ficam hashes para identificação, não promessa de retenção de /tmp.

E12 — HTTP GET anônimo DEV e Chromium com API bloqueada; resultados/tempos na seção testes/UX. Headers observados e oito larguras registrados neste documento. Screenshot público `/tmp/kalend-auditoria-public-desktop.png` é auxiliar, não condição para reconstruir o parecer.

E13 — `git log`, `branch -avv`, `ls-remote`; leitura SSH de rev-parse HEAD em ambos os diretórios DEV; hashes completos no início. GitHub connector com filtro PR sem runs úteis; REST 401. Não atesta último Actions ou artefato carregado em memória.

E14 — npm audit --omit=dev --json em ambos os repos, sem instalação/fix, em 06/11. API: 6 pacotes (3 high, 3 moderate), Web: 1 pacote critical; transitivas e advisories podem se sobrepor. Versões DEV lidas: body-parser 2.3.0, multer 2.4.0, nodemailer 10.0.12, next 16.3.8, sharp 0.35.5. Fontes primárias listadas no relatório de segurança.

E15 — `.github/workflows/deploy-dev.yml` de API/Web; `prisma.dev.config.mjs`; `scripts/ops/{check-dev-migration,dev-migration-target}.mjs`; leitura estática atual, nenhuma execução de deploy/migration.

E16 — systemctl show somente leitura do timer/service de comunicação DEV e flags booleanas do .env sem divulgar valores secretos. Worker/scheduler e LifecycleService lidos no código. Restore/backup apenas histórico nos documentos de progresso; não novo teste de restauração de DEV/PROD.

E17 — inventário `rg --files` de src/app/components/tests/migrations e buscas por domínio/rotas, SQL bruto, upload, use cache/server, dados de usuário, retention/cleanup. Ausência de correspondência é limitada aos caminhos e base auditados. São referências de código, não evidência dinâmica universal.

## Limitações e continuidade objetiva

A auditoria percorreu todos os grupos solicitados por inventário, código e evidências disponíveis; não deixou um módulo omitido silenciosamente. Continuam não verificados: jornadas autenticadas atuais de todos os painéis em todas as larguras, integrações externas reais, hardware, desempenho de escala, SHA/digest/ledger/recuperação PROD e último Actions. Testes DEV existentes escrevem; não foram executados em desacordo com a missão. Não há ambiente integrado HTTPS/API/Web/QA completo já pronto equivalente a DEV para repetir todas as jornadas sem provisionamento; o cluster efêmero foi suficiente para as suítes nativas, não para certificar toda a UX integrada.

Retomada: partir dos seis documentos e bases completas, preservar dirty files anteriores e obter acesso somente leitura apropriado ao run atual/atestado de artefato. As próximas ações propostas estão no plano, com dependências e testes de aceite. Não interpretar a entrega dos documentos como autorização para corrigir, publicar ou modificar bancos. Todos os resultados não testados permanecem explicitamente não verificados.

## Impressões digitais das evidências locais

| Fonte | SHA-256 |
|---|---|
| `kalend-api/src/main.ts` | `c42325223dbf1112a07225f3aae7d6bf7632fbbaee59cd53bd6c198ecb0a8a25` |
| `kalend-api/src/auth/tenant.guard.ts` | `2b5b79477ca16894b6eb7b3a8fb90da499c7bf644e6271933c9f5f7f28c96d03` |
| `kalend-api/src/bookings/bookings.service.ts` | `1ed1ef47fc87ff7e48040c47af8206d79318b0c5e2ce9fc1e63324b764727617` |
| `kalend-api/src/operations/operations.service.ts` | `d6f2793d03a5428a0056518d9d6c1f6dff5cc21d8d98195d310885c42f95d941` |
| `kalend-api/src/operations/inventory.service.ts` | `f9f256c900aeb1cf83535365e5cb4fc4394820310cc9646f624c0648a517b633` |
| `kalend-api/prisma/schema.prisma` | `77c4fc1c1d6ea4d1d0d7bf370b8c0d52e4443d3748d4126600ed810112662b68` |
| `kalend-api/package-lock.json` | `c3c77279550652ad88e068fd6f30175a370dcc507029d27188ed0322f39c2f54` |
| `kalend-api/.github/workflows/deploy-dev.yml` | `f41c1c3cc2c038f5b9b9a8ecc06d28e49287a21331c4bb70f9c30f4eb446536c` |
| `kalend-web/package-lock.json` | `3ee33ac80b4d2a9b2d14b4bc41b189dd2fa37bf8152545be23f8c9e16c697ec9` |
| `kalend-web/.github/workflows/deploy-dev.yml` | `26f3f8578e5823d74e86fb4be6e4b8b6dde2dc62fb416c3b1b23ace13e983a18` |
| `kalend-web/components/bookings/tenant-agenda.tsx` | `e147b1738d8356a26e5f912402037f1dacdfd549c50bcf0318ff967fd026c4a5` |
| `kalend-web/components/bookings/tenant-operations.tsx` | `096d840b3b6c14b33dc60583aeb8ad2e78807e5de8985d74fc6628c80b4168ce` |
| `kalend-web/components/bookings/inventory-panel.tsx` | `9a4cefce242a22167e5944520f4822380aa48a4db0bcf7c0991ea740aa06c403` |
| `/tmp/kalend-auditoria-api-unit.log` | `69fc867263385962e5df009073d2414cea647f266701c3ff06a4ea1154108435` |
| `/tmp/kalend-auditoria-api-e2e.log` | `d3c70ed70cbcfb8dcde77dc4ce179ad6179b53b3c7b21a76919286126d7e1d95` |
| `/tmp/kalend-auditoria-native.log` | `3065d95895dc0d36314507951e2c8f1f4409a93e7c14bd77ee57d7af1412a41c` |
| `/tmp/kalend-auditoria-web-test24.log` | `57c1ea3080e38d8d0f271ade023b6c45d4f4055699817c2d227c19660b6884dc` |
| `/tmp/kalend-auditoria-api-lint.log` | `446a624125c007bd86ca76cea27e7091baac3f0cf58fcd356e0220994869a0e4` |
| `/tmp/kalend-auditoria-web-lint.log` | `512a354192846decc252fb835cb91ae806d86878436a197cb81c2f8f97e39b8e` |
| `/tmp/kalend-auditoria-api-types.log` | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `/tmp/kalend-auditoria-web-types.log` | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `/tmp/kalend-auditoria-public-ux.json` | `39c7a2d60bb43533de958a55aa173ab27ca86f2029be329449d70148637273c8` |

## Inventário de páginas Web examinadas por estrutura

Foram encontradas **53 páginas** no App Router. A tabela identifica presença e conexão de componentes, não certifica interação completa. Rotas protegidas têm guardas de layout/conta e continuam dependendo da autorização da API. Configurações podem ter ações deliberadamente indisponíveis, como senha e perfil.

| Rota | Componente/imports locais ou página | Verificação atual |
|---|---|---|
| `/agendar/[slug]` | `@/components/bookings/public-booking` | Leitura estrutural; jornada não reexecutada |
| `/ativar-cliente` | `@/lib/api`, `@/components/bookings/public-booking.module.css` | Leitura estrutural; jornada não reexecutada |
| `/confirmar-agendamento` | `@/lib/api`, `@/components/ui/card`, `@/components/ui/alert` | Leitura estrutural; jornada não reexecutada |
| `/conta/comunicacao` | `app/conta/comunicacao/page.tsx` | Leitura estrutural; jornada não reexecutada |
| `/conta/configuracoes/agenda` | `@/components/account-settings` | Leitura estrutural; jornada não reexecutada |
| `/conta/configuracoes/aparencia` | `@/components/account-settings` | Leitura estrutural; jornada não reexecutada |
| `/conta/configuracoes/email` | `@/components/account-settings` | Leitura estrutural; jornada não reexecutada |
| `/conta/configuracoes/inteligencia-artificial` | `@/components/account-settings` | Leitura estrutural; jornada não reexecutada |
| `/conta/configuracoes/notificacoes` | `@/components/account-settings` | Leitura estrutural; jornada não reexecutada |
| `/conta/configuracoes` | `@/components/account-settings` | Leitura estrutural; jornada não reexecutada |
| `/conta/configuracoes/push` | `@/components/account-settings` | Leitura estrutural; jornada não reexecutada |
| `/conta/configuracoes/seguranca` | `@/components/account-settings` | Leitura estrutural; jornada não reexecutada |
| `/conta/configuracoes/whatsapp` | `@/components/account-settings` | Leitura estrutural; jornada não reexecutada |
| `/conta/notificacoes` | `@/components/auth-provider`, `@/components/account-content`, `@/components/ui/loading` | Leitura estrutural; jornada não reexecutada |
| `/conta` | `@/components/auth-provider`, `@/components/account-content`, `@/components/ui/loading` | Leitura estrutural; jornada não reexecutada |
| `/conta/planos` | `@/components/plans/billing-page` | Leitura estrutural; jornada não reexecutada |
| `/conta/regularizar` | `@/components/plans/billing-page` | Leitura estrutural; jornada não reexecutada |
| `/lp` | `@/components/landing/landing-page` | Leitura estrutural; jornada não reexecutada |
| `/onboarding` | `@/components/auth-provider` | Leitura estrutural; jornada não reexecutada |
| `/` | `@/components/kalend-logo`, `@/components/theme/theme-control`, `@/components/auth-provider` | Smoke visual 8 larguras, API bloqueada |
| `/painel/cliente` | `@/components/bookings/client-bookings` | Leitura estrutural; jornada não reexecutada |
| `/painel/contador` | `@/components/bookings/financial-report` | Leitura estrutural; jornada não reexecutada |
| `/painel/profissional` | `@/components/bookings/tenant-operations` | Leitura estrutural; jornada não reexecutada |
| `/painel/proprietario` | `@/components/bookings/tenant-operations` | Leitura estrutural; jornada não reexecutada |
| `/painel/recepcionista` | `@/components/bookings/tenant-operations` | Leitura estrutural; jornada não reexecutada |
| `/planos` | `@/components/plans/public-plans` | Leitura estrutural; jornada não reexecutada |
| `/privacidade` | `app/privacidade/page.tsx` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/assinaturas/[id]` | `@/components/admin-section`, `@/lib/api`, `@/lib/contracts` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/assinaturas` | `@/lib/api` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/comunicacao` | `@/components/communication-page` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/configuracoes/aparencia` | `@/components/settings-section` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/configuracoes/email` | `@/components/settings-section` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/configuracoes/integracoes` | `@/components/settings-section` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/configuracoes/notificacoes` | `@/components/settings-section` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/configuracoes/pagamentos/[gateway]` | `@/components/gateway-settings-page` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/configuracoes/pagamentos` | `@/components/admin-section`, `@/components/gateway-cards`, `@/lib/api` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/configuracoes` | `@/components/ui/page-header`, `@/components/ui/card`, `@/lib/settings` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/configuracoes/push` | `@/components/settings-section` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/configuracoes/seguranca` | `@/components/settings-section` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/configuracoes/webhooks/[gateway]` | `@/components/gateway-settings-page` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/configuracoes/webhooks` | `@/components/settings-section` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/configuracoes/whatsapp` | `@/components/settings-section` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/empresas/nova` | `@/lib/api` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/empresas` | `@/lib/api` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/financeiro` | `@/components/reconcile-action`, `@/lib/api` | Leitura estrutural; jornada não reexecutada |
| `/super-admin` | `@/components/dashboard-summary`, `@/components/dashboard-operations` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/planos/[id]` | `@/lib/plan-values`, `@/lib/api` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/planos/novo` | `@/lib/plan-values`, `@/lib/api` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/planos` | `@/lib/api` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/usuarios` | `@/lib/api` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/webhooks/[id]` | `@/components/admin-section`, `@/lib/api`, `@/lib/contracts` | Leitura estrutural; jornada não reexecutada |
| `/super-admin/webhooks` | `@/lib/api` | Leitura estrutural; jornada não reexecutada |
| `/termos` | `app/termos/page.tsx` | Leitura estrutural; jornada não reexecutada |
