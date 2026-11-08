# Segurança KALEND 2.0

Data: 06/11/2026. Base API `e261ebd`, Web `18634eb`. Auditoria de código, dependências, testes isolados e metadados DEV somente leitura. Nenhum ataque ou escrita foi realizado em DEV/PROD. Consulte o [catálogo de evidências](AUDITORIA_COMPLETA_KALEND_2_0.md) e os [achados completos](PROBLEMAS_PRIORIZADOS_KALEND_2_0.md).

## Conclusão e níveis de certeza

Não há evidência suficiente para aprovar segurança comercial. Existe **alerta CRÍTICO no pacote Next**, com precondições e mitigação de parte do conjunto, e **dependência body-parser afetada por DoS de severidade ALTA**. Não foi demonstrada RCE, invasão, IDOR ou perda financeira. Testes positivos de isolamento não cobrem todo o produto em todas as condições.

Separar três fatos: versão vulnerável instalada é observável; precondição de execução depende da aplicação/configuração; exploração real exige reprodução segura em ambiente isolado. Esta auditoria provou presença/configurações e revisou aplicabilidade, sem enviar payload de exploração a ambientes existentes. Ausência de prova de ataque não reduz automaticamente severidade do advisory; presença do pacote não prova exploração de todos os advisories.

## Dependências de produção: consulta atual

`npm audit --omit=dev --json` executado em ambos os lockfiles, sem `npm install`, `audit fix` ou mudança de dependência. API: **6 pacotes afetados, 3 high e 3 moderate**; Web: **1 pacote critical**. São sete entradas de pacote no total, com múltiplos advisories e propagação de uma vulnerabilidade para pacote pai; não são sete CVEs independentes.

| Dependência | Severidade no scanner | Evidência aplicada | Avaliação/recomendação |
|---|---|---|---|
| body-parser 2.3.0 | ALTA | Versão local e DEV; NestFactory usa parsing padrão | GHSA-27r3-jxmh-p828: DoS no tratamento de corpo comprimido. Prioridade K-01; atualizar para árvore corrigida e testar rawBody/webhooks. Não reproduzido contra DEV. |
| next 16.3.8 | CRÍTICA agregada | Versão local/DEV | Três advisories na faixa instalada. K-02 exige resolver aplicabilidade e atualizar com regressão; não declarar RCE confirmada. |
| sharp 0.35.5 | Mitigação, não entrada afetada nesse audit | Local e DEV Web | Atende workaround publicado para advisory de imagens do Next. Não elimina outros advisories do Next. |
| multer 2.4.0 | ALTA | Local/DEV, transitiva de platform-express | Advisory de DoS; não foi encontrado FileInterceptor/FilesInterceptor/upload acessível no src revisado. Risco aplicado depende de uso; atualizar transitiva. |
| @nestjs/platform-express | ALTA propagada | Dependency pai de multer | Não contar como segunda exploração distinta de multer. |
| nodemailer 10.0.12 | MÉDIA | Local/DEV; SMTP efetivamente implementado | Alertas de parsing de endereço e regex AUTH. App valida destinatários antes de transporte; isso não substitui correção da biblioteca. |
| fast-uri | MÉDIA | Lock/audit | Quatro alertas de normalização/esquema/host; não demonstrado uso em URL tenant controlável. Atualizar e mapear caminho transitivo. |
| qs | MÉDIA | Lock/audit | Stringify/comma com valor toString inadequado; não demonstrada exploração pela entrada HTTP atual. Atualizar e revisar uso. |

Fontes primárias verificadas em 06/11/2026:

- [Advisory do mantenedor body-parser — GHSA-27r3-jxmh-p828](https://github.com/expressjs/body-parser/security/advisories/GHSA-27r3-jxmh-p828): versão corrigida 2.4.0; opção `inflate:false` é workaround quando compressão não é necessária.
- [Advisory do mantenedor Next — imagens GHSA-2464-fhr4-w9xw](https://github.com/vercel/next.js/security/advisories/GHSA-2464-fhr4-w9xw): mitigação sharp ≥0.35.5; faixa Next 16 corrigida em 16.4.1.
- [Advisory Next — use cache GHSA-673q-mjm6-r5xr](https://github.com/vercel/next.js/security/advisories/GHSA-673q-mjm6-r5xr): alerta de execução de código sob funcionalidade específica. Busca não encontrou `use cache` na aplicação; alcance não demonstrado.
- [Advisory Next — App Router/Server Actions GHSA-p3m5-59mp-jv5r](https://github.com/vercel/next.js/security/advisories/GHSA-p3m5-59mp-jv5r): DoS, não RCE. Há App Router; não foram encontradas funções `use server` nos caminhos app/components/lib. Confirmar alcance em cópia isolada.
- Demais IDs retornados pelo registry: [multer GHSA-q7qp-rjg7-q26m](https://github.com/advisories/GHSA-q7qp-rjg7-q26m), [qs GHSA-6pq8-jhm2-2vcw](https://github.com/advisories/GHSA-6pq8-jhm2-2vcw), [fast-uri GHSA-w74x-v6f9-j3xg](https://github.com/advisories/GHSA-w74x-v6f9-j3xg), [nodemailer GHSA-4ffr-jq9g-5ffx](https://github.com/advisories/GHSA-4ffr-jq9g-5ffx). Estes últimos foram identificados pelo audit; não houve ensaio específico de exploração.

Não prescrever upgrade cego de Nest/Next/Prisma. Compatibilidade, formatos de webhook e build devem ser comprovados no ambiente isolado antes de release. Dependências dev não foram incluídas nesse número, e não há parecer de cadeia de suprimentos integral nem scan completo de todo histórico Git.

## Autenticação, sessão e recuperação

| Controle | Evidência | Estado e limite |
|---|---|---|
| Credenciais | bcrypt, comparação com dummy hash, validação de email/senha | Testes locais aprovados; nenhum login DEV criado agora. |
| Sessão | JWT de acesso vinculado a AuthSession/usuário e credentialHash | Estado ativo, expiração e vínculo consultados; senha alterada por outro fluxo invalida hash. |
| Expiração | Acesso 600s; refresh 7 dias; limite de sessão 30 dias em auth.config.ts | Refresh rotativo/replay e revogação testados; comportamento de hardware/browser específico não certificado. |
| Cookies | `__Host-`, Secure, HttpOnly, SameSite strict, Path=/ | Proteções corretas em código; não foram emitidos cookies DEV nesta auditoria para medir browser. |
| Logout | Sessão atual e global; também revoga por access se refresh ausente | Contratos locais cobertos. |
| Brute force | AuthRateLimit em upsert PG, identidade HMAC | Compartilhado entre réplicas; buckets fixos e expiração sem limpeza encontrada, K-14. Não houve brute force remoto. |
| Recuperação | Ausência de endpoints reset/change; UI de senha indisponível | Lacuna alta operacional K-13. Revogar por credentialHash não implementa recuperação. |
| Primeiro acesso cliente | Token único/hash, validade, vínculo por empresa | Histórico DEV de uso/replay E04; não usar dados de terceiros para testes. |

A API não aceita Authorization bearer como mecanismo normal do AuthGuard; sessão vem de cookie. O allowedHeader Authorization no CORS não cria bypass. Nenhum segredo foi extraído de .env para relatório, nenhum token/cookie foi versionado. As chaves SSH existentes foram usadas apenas por referência ao arquivo e sem leitura de seu conteúdo.

## Autorização e isolamento multi-tenant

- AdminGuard revalida sessão e exige `user.isSuperAdmin`. Não confundir ADMIN da empresa com Super Admin.
- TenantGuard obtém selectedCompanyId da sessão e Membership ativa; TenantRoles restringe papel, ProductAccessGuard/direitos controlam produto/assinatura.
- Mutações operacionais revalidam vínculo dentro de transação. FKs compostas impedem associar serviço, cliente, comanda, sessão, lote e carteira de outra empresa nos caminhos modelados.
- Profissional recebe somente itens/agenda/comissões próprios e sem contatos/finanças amplas. Cliente recebe somente carteira/histórico de seu userId. Contador tem leitura operacional; não finanças SaaS ou mutação. Recepção opera caixa/PDV por papel fixo; direitos individuais ainda ausentes.
- Serviços e SQL de estoque/relatórios amostrados explicitam companyId. Contextos globais são administrativos; outbox/providers têm escopo explícito em seus contratos.
- Testes A/B e IDs estrangeiros passam em conjuntos locais/nativos e jornadas históricas. Não foi feita exploração HTTP de todos os endpoints autenticados em DEV por ausência de sessão read-only que não exigisse escrita.

**Risco MÉDIO de defesa em profundidade, K-23:** RLS=0/85 e PrismaService não impõe escopo global. FKs não impedem SELECT sem filtro. Isso demanda disciplina de revisão e testes por endpoint; não é evidência de vazamento atual nem imposição de uma mudança arquitetural específica. Alternância entre empresas está implementada e testada localmente; não foi repetida agora porque selecioná-la atualiza sessão no banco DEV.

## Classes de ataque e tratamento de dados

| Classe | O que foi revisado | Conclusão limitada |
|---|---|---|
| SQL injection | Prisma e SQL template parametrizado; busca por Unsafe | Não encontrada entrada dinâmica concatenada nos caminhos revisados. executeRawUnsafe de QA usa comando constante READ ONLY. Não é pentest completo. |
| XSS | React, templates/escape/allowlist e dangerouslySetInnerHTML | Único uso app encontrado é bootstrap estático de tema/paleta; controles de preferências têm testes. Nenhum XSS comprovado; CSP geral ausente reduz defesa. |
| CSRF | Origin obrigatório em mutações autenticadas e entrada pública sensível; cookies strict | Contratos locais cobertos. CORS credencial com lista de origens configuradas; sem wildcard em código. Não foi salvo dado em DEV para demonstrar rejeição de CSRF. |
| SSRF | communication/network.ts e secure-http.ts | IP público validado, DNS resolvido/pinado, TLS e limites; redirects não seguidos. Allowlist por serviço. Não houve chamada a rede privada para testar. |
| Upload | Busca por interceptors/rotas de arquivo | Upload genérico não encontrado; avatar ainda indisponível. Não declarar upload seguro universalmente ou vulnerabilidade inexistente. |
| Links de confirmação | Capacidade 256 bits/hash/expiração/invalidação, referrer protegido | Histórico/testes cobrem fluxo; URL bruta precisa transitar e é persistida na Outbox. Acesso interno/retencão exigem revisão K-24. |
| Gift codes | Aleatório 192 bits, hash e AES-GCM com contexto tenant/cartão | Endpoints autenticados/no-store e registro de exibição; não expõe código em listagens/Outbox. Nenhum código lido nesta auditoria. |
| Cache | fetch no-store; SW sem cache de páginas/API; invalidar contexto entre abas | Nenhum cache compartilhado de dados tenant demonstrado; browser/preferências locais não são dados bancários. |
| Exportação | CSV financeiro escapa aspas e prefixa fórmulas | Proteção presente; recorte de 200 não é exportação integral. |
| Logs/PII | Seletores públicos restritos, logs amostrados em código, snapshots de metadados | Não houve dump de logs/usuários/contatos. Retenção e acesso a logs integrais não certificados. |

## Webhooks e integrações financeiras

Stripe autentica bytes e timestamp/ambiente; Mercado Pago vincula assinatura a ID e reconsulta; Asaas usa token separado e consulta atual; PagBank possui verificação de autenticidade conforme modalidade. Processor valida correspondência de pagamento/company/ambiente e usa idempotência/reprocessamento. Contratos e negativas locais não equivalem a callback legítimo de cada provedor.

Evolution tem validação por instância/segredo e ambiente/contexto; não existe ingestão de conversa no assistente IA. IA usa ferramentas allowlisted, backend calcula preço/horário e não executa SQL/pagamento sugerido. Provider permanece UNCONFIGURED; segurança contra prompt injection de um futuro adaptador não está homologada por testes do contrato local.

Manuais do PDV não são prova financeira externa. Para operar comercialmente com cobrança automática, exigir callback legítimo, consulta independente, replay, concorrência, moeda/valor/tenant, refund e reconciliação. Pacotes/gift/clubes com pagamentos manuais têm invariantes locais; gateway SaaS não pode ser reutilizado como merchant sem autorização/contrato.

## Infraestrutura e proteção operacional

Leitura DEV: PostgreSQL runtime sem superuser/createdb/createrole/bypassrls, alvo kalend_dev; migrator exclusivo validado pelo código de deploy. Isso não atesta firewall, grants de todos os bancos, sudoers/SSH compartilhados ou isolamento completo de produção. Nada foi alterado no CloudPanel, sudoers, proxy ou VPS. Não houve scanner de portas ou leitura de dados PROD.

HTTPS foi validado por cliente padrão. No GET DEV Web/health: nosniff, SAMEORIGIN e Referrer-Policy observados; HSTS, CSP geral e Permissions-Policy não observados. CSP em next.config.ts cobre sw.js; uma futura política geral deve considerar scripts inline de tema. Severidade **MÉDIA**, K-22. X-Powered-By é exposição **BAIXA** de tecnologia, sem exploit demonstrado.

Workflows são limitados a develop e contas/diretórios DEV, mas não incluem testes/audit como gate e migram antes do build. K-10/K-11 são riscos altos de disponibilidade e integridade de release. Histórico de sudo amplo existe na política; a inspeção atual não é suficiente para afirmar manutenção ou remoção desse privilégio. Não usar wrapper/admin como root para “provar” isolamento.

Backup/restore e chave de cifragem precisam ter recuperação verificável. Há restores históricos; não foi feita cópia/restauração nova nem lida chave. Sem prova atual de RPO/RTO/gestão de chaves, não aprovar recuperação de PROD. Retenção de tokens/capacidades/logs/PII requer política técnica por categoria, sem apagar ledger financeiro indiscriminadamente.

## Recomendações ordenadas

Primeiro fechar K-01/K-02/K-03 e gates de qualidade em cópia isolada; depois recuperação de senha, comprovação de scheduler/recuperação e homologação financeira. Em paralelo, inventariar autorização/PII por endpoint e fortalecer headers/retencão. Não há autorização de implementação embutida neste relatório. Critérios de aceite e dependências estão no [plano](PLANO_CORRECAO_KALEND_2_0.md).
