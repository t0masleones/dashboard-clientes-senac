# Dashboard de Clientes · Senac DF

Dashboard interativo e responsivo que lê, em tempo real, a aba **Clientes** de uma planilha do Google Sheets.

**Acesse:** https://t0masleones.github.io/dashboard-clientes-senac/

Atividade da disciplina **Fundamentos de IA e Agentes Autônomos** (Prof.ª Jenifer Teles), MBA em IA para Negócios, Senac DF.

## O que o dashboard faz

| Requisito | Como foi atendido |
|---|---|
| Fonte de dados Google Sheets | Leitura direta da aba `Clientes` pelo endpoint CSV público (`gviz/tq?tqx=out:csv`). As colunas são localizadas pelo nome do cabeçalho, então reordenar colunas na planilha não quebra o painel. |
| Cards de KPI | Total, Ativos, Inativos e Pendentes, com o percentual de cada status. |
| Tabela detalhada | Paginação (10/25/50), busca por texto sem distinção de acentos, ordenação por qualquer coluna e badges coloridos de status. |
| Filtros globais | Intervalo de datas (com atalhos 30 dias / 90 dias / este ano), Categoria e Status. Atualizam KPIs, gráficos, insights e tabela. |
| Atualizar dados | Botão que sincroniza de novo com a planilha e mostra o horário da última sincronização. |
| Carregamento e erros | Skeletons durante a primeira leitura; mensagens específicas para falta de conexão, tempo esgotado, planilha privada, aba inexistente ou colunas ausentes; botão "Tentar novamente". Se uma atualização falhar, o painel mantém os últimos dados válidos e avisa. |

### Incrementos

- **Gráficos**: status (rosca), categoria empilhada por status, e cadastros por mês com linha acumulada.
- **Insights automáticos**: frases geradas a partir dos dados filtrados (taxa de ativos, categoria líder, maior risco de churn, pendentes mais antigos, tendência dos últimos 30 dias, pico de cadastros).
- **Qualidade dos dados**: e-mails inválidos ou duplicados, status fora do padrão, datas ausentes e um índice de qualidade.
- **Exportar CSV** da visão filtrada (abre direto no Excel).
- **Filtros na URL**: o link copiado reproduz a mesma visão.
- **Atualização automática** opcional a cada 5 minutos.
- **Tema claro/escuro** e acessibilidade (navegação por teclado, `aria-sort`, cores com rótulo).

## Tecnologia

HTML, CSS e JavaScript puros, sem build, com [Chart.js](https://www.chartjs.org/) via CDN. Publicado pelo GitHub Pages.

Para rodar localmente, sirva a pasta com qualquer servidor estático, por exemplo `python -m http.server`, e abra `http://localhost:8000`.

## Requisito da planilha

A planilha precisa estar compartilhada como **"Qualquer pessoa com o link pode ver"**. Cabeçalhos esperados: `Nome`, `Email`, `Status` (obrigatórios), `Categoria` e `Data de Cadastro` (opcionais).
