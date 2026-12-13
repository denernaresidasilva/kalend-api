# Homologação da Secretária IA do KALEND 2.0

## 13/12/2026 — Texto no WhatsApp

A API reutiliza a conexão Evolution da empresa e seu webhook autentificado. O
evento de conversa direta entra na fila PostgreSQL com escopo de empresa e
unidade principal. A fila ignora mensagens próprias, grupos, status, mídias,
destinos fora do escopo QA e mensagens expiradas. Ela guarda conteúdo cifrado
durante o processamento, deduplica eventos e libera uma mensagem por conversa
de cada vez. Um resultado incerto de envio é terminal e exige conferência
operacional para evitar duplicidade. O estado e o direito do plano são
reavaliados antes da interpretação e imediatamente antes do envio textual.

A classificação usa o contrato do assistente, com reserva por empresa e
ferramentas públicas limitadas a catálogo, informações, disponibilidade e
orientação humana. O adaptador OpenAI usa um modelo fixado, tempo limite,
contagem de tokens informada pelo provedor e custo estimado com câmbio
operacional. A resposta é montada pela API com os dados oficiais. O código do
Evolution 2.3.7 documenta o evento individual e o retorno de QR independente do
envio de base64 de mídia. O preparo da conexão QA registra o novo evento no
webhook existente e mantém os eventos de QR e conexão.

- [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)
- [Modelo e preços OpenAI](https://developers.openai.com/api/docs/models/gpt-5.4-mini)
- [Evolution 2.3.7](https://github.com/EvolutionAPI/evolution-api/blob/2.3.7/src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts)

### Evidência local

- 131 unitários dirigidos da API passaram, incluindo o adaptador com transporte
  simulado, o parser de mensagens e regressões de webhook Evolution.
- PostgreSQL 16 efêmero aplicou o histórico e a migration aditiva
  `20261213190000_assistant_whatsapp_inbox`. Passaram três ensaios dirigidos,
  incluindo segredo e instância incorretos, duplicatas concorrentes, isolamento,
  retorno do catálogo real em texto, contabilização e desativação após enfileirar.
- Nenhuma chamada externa de IA nem envio de WhatsApp foi usado nos ensaios.

### Critérios de homologação externa

A configuração requer DEV com a empresa QA em quarentena, telefone QA
autorizado nas allowlists existentes e conexão Evolution QA já pareada. O
runtime precisa de `KALEND_AI_WHATSAPP_QA_ENABLED=true`,
`KALEND_AI_OPENAI_ENABLED=true`, credencial de projeto
`KALEND_AI_OPENAI_API_KEY` e câmbio operacional
`KALEND_AI_USD_BRL_CENTS`. A credencial fica exclusivamente no backend. O dono
ativo da empresa QA deve habilitar o atendimento explicitamente e o preparo da
conexão existente deve atualizar a inscrição no webhook. Confirmar isolamento
DEV e prova de restauração do ledger anterior no gate de release.

Cenários reais ainda pendentes: resposta da instância QA, pausa após
desativação, concorrência com transporte externo e custo da conta de teste.
Áudio, transferência efetiva, configuração por unidade adicional, criação de
solicitação e gestão central ainda aguardam seus lotes. Base DEV de referência:
API `9093f04`, Web `ad1c767`. A referência acima é anterior à publicação registrada no final deste relatório.

## Treinamento e catálogo

O treinamento padrão tem versão registrada. A proprietária pode editar
preferências por unidade e restaurar o padrão. As preferências seguem como dados
da empresa para a classificação, com as regras internas em mensagem de
sistema. Serviços e produtos têm publicação explícita de conhecimento para IA,
campos estruturados e FAQ. O catálogo operacional continua fornecendo os preços
e a agenda continua fornecendo disponibilidade. A edição dos campos do catálogo
compartilhado usa o contexto da unidade principal.

O ensaio em PostgreSQL 16 verificou configuração padrão, restauração, recusa
entre empresas, resposta da FAQ e leitura do preço alterado após a edição
do conhecimento. O Web passou na verificação TypeScript.

## Áudio, unidades e controles

A empresa pode vincular sua conexão existente a uma unidade ativa por vez.
As regras operacionais, o treinamento e os estados de atendimento ficam no
escopo da unidade. As cotas financeiras permanecem no escopo da empresa.
Exclusões e transferências podem ser revertidas. Desativação, roteamento e
controles de conversa usam o mesmo lock que protege o envio de respostas.

Quando habilitado em QA, o áudio Ogg Opus é buscado pelo ID da mensagem, na
instância autenticada. A API valida MIME, tamanho e duração antes de transcrever,
com reserva de custo e registro de duração faturável separado. O adaptador
envia texto para o restante do fluxo e não grava bytes de áudio no banco.
A habilitação exige `KALEND_AI_WHATSAPP_AUDIO_ENABLED=true`.
[API de transcrição](https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create).

## Solicitações, aprovação e gestão central

A consulta pode apresentar opções numeradas com código de uso restrito à
conversa e validade de dez minutos. A cliente lê os termos e a política de
privacidade e confirma por texto, com o próprio nome. Áudio não autoriza a
criação. A rota existente de solicitação continua responsável pela
revalidação, conflitos, idempotência e janela de reserva. Contas que exigem
autenticação continuam usando a agenda autenticada.

A decisão usa os endpoints existentes. A proprietária habilita explicitamente
a atribuição à profissional. A API confere empresa, unidade, vínculo ativo
e titularidade de todos os itens. O resultado usa a mesma conexão e se limita
ao consentimento daquela solicitação. Para pedidos recusados, a mensagem
oferece a agenda para procurar outros horários. Os demais eventos
transacionais seguem as regras existentes.

O Super Admin configura a ativação do provedor, orçamento global, teto por
empresa e franquias mensais por plano. O painel mostra uso por provedor e
unidade, tokens em cache, segundos de áudio e custos medidos ou reservados. A
margem exibida usa o preço mensal do plano menos o custo estimado de IA e não
corresponde a faturamento líquido. Os limites são aplicados antes da chamada
externa. A Central de Logs exporta somente campos operacionais, sem telefone,
conversa ou credencial. O simulador consulta catálogo e agenda: não envia
mensagens nem consome o provedor.

### Evidências da candidata

- 1.069 unitários da API, 261 HTTP E2E na rodada completa e 88 casos PostgreSQL
  da suíte operacional, incluindo orçamento concorrente e solicitação da IA.
  A rodada completa final do PostgreSQL passou com 304 testes em 19 suítes.
- 461 testes Web, sete testes de release Web, 20 testes de release da API,
  TypeScript, lint e builds.
- Restauração efêmera do ledger DEV 66, com 129 tabelas. As cinco migrations
  aditivas chegaram ao ledger 71 com esquema e checksums revisados. A captura
  real de kalend_dev ocorre no Actions antes do DDL, usando a conta e o papel DEV.
- Commits iniciais API `662ac66`, `112ba08`, `7ac206b` e `32f38f4`.
  Web `52d3bb9` e `b1dfb57`. A homologação operacional externa permanece
  pendente de configuração autorizada da conta, instância e contatos QA.

## Validação integrada e publicação

O smoke isolado validou sete jornadas técnicas e quatro cenários próprios da
Secretária IA. O navegador salvou e restaurou o treinamento, conferiu preços do
catálogo atual, verificou as permissões entre empresas e exercitou oito
larguras de tela. A primeira rodada detectou overflow de um botão a 320 px.
A correção `492e210` foi revalidada na execução final, sem falhas no cenário da IA.

A API `096ade39e1b4688b7305063ae2571516080d9bbb` foi enviada a `develop` e
ativada em DEV pelo workflow oficial. O gate exigiu a restauração do backup
do ledger 66 antes do DDL e confirmou o ledger 71 após a migration. O health
público retornou o SHA e banco conectado. Os endpoints de configuração da
empresa e de gestão central devolveram HTTP 401 em verificação sem sessão.
[Actions API DEV](https://github.com/denernaresidasilva/kalend-api/actions/runs/49177305009).

O encaminhamento do WhatsApp usa a conexão Evolution já pareada da empresa.
Há uma unidade de destino ativa por conexão. Cada unidade conserva sua
configuração e dados de conversa quando a proprietária altera o vínculo.

A homologação operacional externa exige credencial OpenAI provisionada no
backend, orçamento e provedor habilitados no Super Admin, uma empresa e
instância Evolution QA em quarentena, contatos explicitamente autorizados,
inscrição do webhook existente e ativação na unidade QA. Para áudio, o controle
de transcrição precisa ser habilitado. A publicação por si só preserva o
atendimento externo desativado. Os ensaios utilizaram provedores e transporte
controlados.

O Web `492e210d278f5ee5f5d0899946d3ae5f7e1cfd17` foi enviado a `develop` após
a verificação da API. O workflow concluiu qualidade e deploy. O health público
do Web confirmou o SHA publicado e o contrato de unidades. Essa publicação
entrega o menu por plano, o treinamento, os controles de conversa, a agenda,
o painel do Super Admin e a Central de Logs.
[Actions Web DEV](https://github.com/denernaresidasilva/kalend-web/actions/runs/49178031802).
