# Operação de unidades e compatibilidade de publicação

Estado: implementação local, sem publicação DEV. Evidências técnicas e commits no documento de progresso. A homologação operacional geral é posterior e independente.

## Ativação

POST `/units/:id/state` exclusivo OWNER vigente, com estado/data esperados e motivo. Empresa vem da sessão. Uma primeira ativação exige plano/limite vigente e registro UnitScopeRelease correspondente ao artefato API em execução, protocolo1. Não há endpoint HTTP para criar essa atestação. O banco exige auditoria da própria transação; não aceita reaproveitar audit antigo ou mudar identidade/data original da unidade.

Inativação exige resolver compromissos futuros, atendimentos/caixas abertos e ocupações em curso. Não apaga agenda, estoque, recebimentos, créditos, comissões ou sessões de outras empresas. Leitura histórica autorizada continua disponível. Reativação conserva UUID e primeiro activatedAt. Unidade principal não é inativada por esse fluxo.

## Publicação e prova DEV ainda obrigatórias

1. Concluir o conjunto e a validação final; conferir alvo DEV/migrator isolados, backup e restauração exigidos pela política. Publicar pelo develop/Actions, API e Web em sequência compatível. A migration cria a tabela de atestação vazia; ela não ativa filial alguma.
2. Conferir SHA e protocolo1 do build e do health de todos os processos HTTP DEV, incluindo todos os processos de um cluster PM2. Conferir conta, diretórios reais, symlinks e início dos processos: arquivo atualizado não prova que um processo antigo foi reiniciado. Não usar a saúde de uma única instância como prova do conjunto.
3. Conferir os executáveis de worker/scheduler e o comando real do timer DEV. São invocações limitadas, sem daemon obrigatório. Não mudar timers/serviços compartilhados nem iniciar envio real para comprovar versão. O argumento `--identity` imprime somente identidade/protocolo do executável e não inicializa Nest, banco, filas ou envio; é permitido mesmo com processamento desabilitado. Uma invocação antiga ainda em execução precisa terminar antes da atestação. Rotinas futuras devem resolver o artefato DEV atual.
4. Gerar evidência privada, de fontes efetivamente observadas: host/contas/paths, SHAs API/Web, protocolo, lista completa de processos e sua idade, executáveis/timers verificados, ledger/checksums e horários. Excluir credenciais, env bruto, payloads e dados pessoais. Hash SHA256 do manifesto sanitizado acompanha o registro.
5. Somente após essas verificações, inserir UnitScopeRelease com os SHAs reais, protocolo1 e hash do manifesto, usando identidade autorizada exclusivamente no banco DEV validado. A ação operacional está condicionada à comprovação; nunca inventar manifesto ou copiar registro QA para DEV. Preservar evidência e registrar no relatório final. Se algum processo/alvo/backup não puder ser comprovado, a atestação fica ausente e novas ativações continuam indisponíveis; outros módulos independentes podem prosseguir.
6. Verificar o readiness pelo próprio perfil OWNER e executar smoke isolado com fixtures autorizadas. A presença da atestação ou um HTTP200 não é homologação comercial nem liquidação/entrega externa.

## Piso de rollback

A primeira atestação **ou** qualquer histórico operacional de filial torna permanente a exigência de artefato com protocolo1, para API e Web. Inativar todas as filiais não apaga esse piso. Preparação e rollback verificam a exigência no DEV; o health API informa unitScopeRequired sem expor quantidade, nomes ou dados de empresas.

Se não existir atestação nem histórico, a compatibilidade permite artefato legado preservado, pois nenhuma filial pôde operar. Depois do piso, recuperação deve usar artefato compatível; o script recusa restaurar código com consultas legadas sem escopo. Se o artefato corrente falhar e o anterior for incompatível, a recuperação exige correção/artefato compatível, nunca remoção da prova, do histórico ou dos guards.

## QA local

O cenário unit-lifecycle usa cluster novo marcado, processos locais vivos com UID/cwd conferidos, builds de runtime commitados e health API/Web coerentes. Somente depois registra atestação no banco efêmero e exercita as mesmas rotas/guardas de ativação. Não há parâmetro de corpo para liberar unidade, nem trigger desabilitado. Testes nativos substituem somente a identidade de arquivo e usam atestação SQL explícita, sem representar prova de fleet. Nenhuma evidência local é promovida a DEV/PROD.
