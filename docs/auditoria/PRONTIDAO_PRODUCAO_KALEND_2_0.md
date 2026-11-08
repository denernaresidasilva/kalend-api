# Prontidão de produção KALEND 2.0

**Classificação atual: NÃO PRONTO para operação comercial geral.** Data: 06/11/2026. Base API `e261ebd` / Web `18634eb`. O parecer é sobre a evidência disponível do sistema e da release; não afirma incidente em produção, que não foi acessada nesta auditoria.

## Evidências favoráveis e bloqueios

| Dimensão | Evidência favorável | Bloqueio/limitação para liberação |
|---|---|---|
| Segurança | Cookies/Origin, guards, validação, cifragem e testes negativos | body-parser afetado por DoS; Next com alertas críticos agregados e aplicabilidade a fechar; outros alertas. RCE não comprovada, sharp mitiga o advisory de imagens. |
| Multiempresa | Membership por empresa, FKs compostas, filtros próprios, A/B em testes/jornadas | Ausência de RLS não invalida desenho, mas escopo total endpoint/worker/cache precisa atestação; isolamento operacional DEV/PROD incompleto. |
| Agendamento | Jornada pública→aprovação→agenda e concorrência PG; reagendamento transacional | Fuso inconsistente no operador, data inicial local e idempotência sem equivalência de corpo. Bloqueios/férias/criação interna ausentes se incluídos na oferta. |
| Financeiro operacional | 136 testes PG; recebimentos/estornos/carteiras com transações; três invariantes DEV sem discrepância | Registros são manuais, não liquidação bancária; gateway merchant/sinal e recorrência cliente indisponíveis. Não ofertar como automático. |
| Assinatura SaaS | Adapters, entitlements, evidência financeira e checkout sandbox | Sem pagamento/callback legítimo completo homologado, sem recorrência externa comprovada e scheduler financeiro efetivo não atestado. |
| Estoque | Models/migration e testes nativos; saldo físico/lotes consistente no recorte | Browser interrompido por seletor exato, sem jornada completa posterior; não está homologado. |
| Conta e dados pessoais | Sessão/revogação e convite único; consulta limitada por papel | Recuperação/troca de senha não implementadas; retenção/trilha geral de mudanças incompletas. |
| Comunicação | Outbox/retry/consentimento e follow-up enfileirado histórico | ACCEPTED não prova entrega; destinatário/aparelho/callback externo sem homologação suficiente. |
| IA e expansões | Contrato fail-closed; módulos existentes testados | Provedor IA e ponte WhatsApp ausentes; vários módulos do roadmap não desenvolvidos. Podem ficar fora de recorte limitado, nunca vendidos como concluídos. |
| Interface e PWA | 412 Web testes, paletas/jornadas históricas; login em 8 larguras agora | Todas as telas/temas/teclado/aparelhos não certificadas; offline não implementado. |
| Estabilidade/CI | Suítes unitária/nativa/Web aprovadas; health DEV online | E2E 1 falha; runner browser 2 falhas/4 cancelados; deploy sem gate de testes e migration antes de build. |
| Infra/recuperação | Runtime PG DEV sem poderes administrativos, migrations/checksums conferidos; restore histórico | SHA/digest/ledger PROD, backup atual/RPO/RTO, isolamento global, observabilidade e plano de incidente não atestados. |

## O que se pode afirmar hoje

DEV tem checkouts API/Web iguais ao develop remoto lido, API/banco online e 35 migrations aplicadas com fontes iguais. As 893 colunas escalares/enums comparadas não mostraram divergência de nomes. Não foi certificado todo tipo/default/índice/trigger nem o digest do processo ativo. O último run Actions da release de estoque não pôde ser confirmado por API de GitHub; checkouts não substituem esse registro.

As jornadas históricas documentam agenda, operação PDV/comissão/contador/fidelidade/automação, espera, confirmações operacionais, pacotes, clubes manuais e gift cards em escopos específicos. Os JSONs foram lidos e confrontados com código/banco; as mutações DEV não foram repetidas. Homologação histórica de um caminho não garante ausência de regressão de todas as combinações atuais.

O agregado DEV dos três checks examinados não revelou divergência de estoque/lotes, gift/soma de movimentos ou vendas PAID/recebimentos líquidos. Isso não constitui conciliação com extrato bancário nem prova de legitimidade de cada pagamento manual. Não houve cobrança real, criação de sessão/fixture DEV ou entrega comercial durante a auditoria.

PROD: versão em execução e prontidão **NÃO VERIFICADAS**. Branch main inicial não é evidência de deploy, saúde, dados, backups ou segurança de produção. Nenhuma inferência de “PROD está antigo” ou “PROD está seguro” é suportada pelas leituras desta sessão.

## Condições para reclassificar

Para **PRONTO COM RESTRIÇÕES**, no mínimo:

1. Resolver dependências críticas/altas aplicáveis e discrepâncias de agenda; gates de CI verdes e release recuperável.
2. Implementar recuperação/troca de senha segura e comprovar suporte, isolamento, backup/restore e observabilidade do alvo real.
3. Homologar núcleo financeiro/tenant/agenda integrado e estoque se fizer parte da oferta; repetir após mudanças relevantes, não apenas confiar em números de testes.
4. Comprovar scheduler temporal e entrega dos canais necessários. Canal não homologado precisa ficar explicitamente fora da promessa operacional.
5. Se o recorte for **PDV manual**, contratos/UI deixam claro atestado humano e ausência de liquidação automática. Não anunciar sinal, IA WhatsApp, recorrência merchant, offline, unidades ou outros módulos ausentes.
6. Cobrança SaaS deve ter fluxo financeiro comprovado para o gateway efetivamente anunciado; qualquer alternativa administrativa/manual precisa política e prova de concessão/revogação, sem simular PaymentEvidence.
7. Emitir matriz de aceite datada por papel/jornada, responsável por incidentes, procedimento de reconciliação/recuperação e riscos residuais aceitos de forma explícita.

Para **PRONTO** no escopo integral KALEND 2.0, além disso, concluir e homologar as expansões anunciadas e as integrações externas, com desempenho e dispositivos definidos. Não é necessário implementar módulos não ofertados para liberar um recorte comercial honesto; é necessário fechar os bloqueios de segurança e operação desse recorte.

## Riscos de liberar agora

Indisponibilidade por dependências/parser; atendimento marcado em horário interpretado incorretamente; conta sem recuperação; release falha após migration; cliente pagante sem ativação externa comprovada; lembrete/confirmacão aceito mas não entregue; promessa de IA/sinal/recorrência/offline inexistente; incidente sem restauração/atestado de produção suficientes. São riscos sustentados por código/limites de evidência, não previsão de que todos ocorrerão.

A contagem geral é 181 capacidades em 33 grupos: 70 homologadas com recorte, 32 publicadas não homologadas, 22 parciais, 34 não implementadas, 6 linhas com defeito e 17 não verificadas; nenhuma exclusiva local. Os [28 achados](PROBLEMAS_PRIORIZADOS_KALEND_2_0.md) incluem 12 P1, 14 P2 e 2 P3; nenhum P0 explorado foi comprovado. Não usar 70/181 como índice de prontidão financeira ou segurança.

As ações de saída estão no [plano em seis etapas](PLANO_CORRECAO_KALEND_2_0.md). Este parecer não autoriza correção, deploy ou alteração de banco. Os seis documentos são o resultado da etapa de auditoria solicitada.
