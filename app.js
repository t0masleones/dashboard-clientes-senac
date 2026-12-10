(() => {
  'use strict';

  // ---------- Configuração da fonte de dados ----------
  const SHEET_ID = '1q5TAtNIKAdUTosCS4vCdrMvzTydXZtwkt6cusqnZHLY';
  const SHEET_TAB = 'Clientes';
  const CSV_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(SHEET_TAB)}`;
  const SHEET_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit?gid=0#gid=0`;
  const FETCH_TIMEOUT_MS = 15000;
  const AUTO_REFRESH_MS = 5 * 60 * 1000;
  const STATUSES = ['Ativo', 'Inativo', 'Pendente'];

  const $ = (id) => document.getElementById(id);
  const fmtInt = new Intl.NumberFormat('pt-BR');
  const fmtPct = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 });
  const fmtDate = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC' });
  const fmtMonth = new Intl.DateTimeFormat('pt-BR', { month: 'short', year: '2-digit', timeZone: 'UTC' });
  const fmtTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'medium' });

  const state = {
    rows: [],
    loaded: false,
    loading: false,
    lastSync: null,
    filters: { from: '', to: '', categoria: '', status: '' },
    search: '',
    sort: { key: 'data', dir: 'desc' },
    page: 1,
    pageSize: 10,
    autoTimer: null,
  };
  const charts = {};

  // ---------- Utilidades ----------
  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const normalize = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const todayISO = () => new Date().toISOString().slice(0, 10);
  const daysBetween = (a, b) => Math.round((b - a) / 86400000);

  function parseCSV(text) {
    const rows = [];
    let row = [], field = '', inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
        } else field += c;
      } else if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += c;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
  }

  // Aceita AAAA-MM-DD, DD/MM/AAAA e o formato Date(a,m,d) do Google
  function parseDate(raw) {
    const s = String(raw || '').trim();
    let m;
    if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return utc(+m[1], +m[2], +m[3]);
    if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) return utc(+m[3], +m[2], +m[1]);
    if ((m = s.match(/^Date\((\d+),(\d+),(\d+)/))) return utc(+m[1], +m[2] + 1, +m[3]);
    return null;
  }
  function utc(y, mo, d) {
    const dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCMonth() === mo - 1 ? dt : null;
  }
  const isoOf = (d) => d ? d.toISOString().slice(0, 10) : '';

  function canonicalStatus(raw) {
    const n = normalize(raw);
    return STATUSES.find((s) => normalize(s) === n) || (raw ? String(raw).trim() : '');
  }

  // Localiza as colunas pelo nome do cabeçalho, tolerando títulos mesclados
  function mapColumns(header) {
    const find = (...keys) => header.findIndex((h) => keys.some((k) => normalize(h).includes(k)));
    return {
      nome: find('nome'),
      email: find('email', 'e-mail'),
      status: find('status', 'situacao'),
      categoria: find('categoria', 'segmento'),
      data: find('data', 'cadastro'),
    };
  }

  // ---------- Leitura da planilha ----------
  async function fetchSheet() {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(`${CSV_URL}&_=${Date.now()}`, { signal: ctrl.signal, cache: 'no-store' });
    } catch (err) {
      if (err.name === 'AbortError') throw new SheetError('Tempo esgotado', `A planilha não respondeu em ${FETCH_TIMEOUT_MS / 1000} segundos. Verifique sua conexão e tente novamente.`);
      throw new SheetError('Sem conexão com o Google Sheets', 'Não foi possível alcançar a planilha. Verifique sua conexão com a internet ou se algum bloqueador está impedindo o acesso a docs.google.com.');
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      throw new SheetError(`Erro ${res.status} ao ler a planilha`, res.status === 404
        ? `A aba "${SHEET_TAB}" ou a planilha não foi encontrada.`
        : 'O Google Sheets recusou a leitura. Confirme se a planilha está compartilhada como "Qualquer pessoa com o link pode ver".');
    }
    const type = res.headers.get('content-type') || '';
    const text = await res.text();
    if (!type.includes('csv') || /^\s*<(!doctype|html)/i.test(text)) {
      throw new SheetError('Acesso negado à planilha', 'A planilha retornou uma página de login em vez dos dados. Ela precisa estar compartilhada como "Qualquer pessoa com o link pode ver".');
    }

    const table = parseCSV(text).filter((r) => r.some((c) => c.trim() !== ''));
    if (table.length < 2) throw new SheetError('Planilha vazia', `A aba "${SHEET_TAB}" não contém registros.`);
    const cols = mapColumns(table[0]);
    const missing = ['nome', 'email', 'status'].filter((k) => cols[k] < 0);
    if (missing.length) throw new SheetError('Estrutura inesperada', `Não encontrei as colunas obrigatórias: ${missing.join(', ')}. Verifique os cabeçalhos da aba "${SHEET_TAB}".`);

    return table.slice(1).map((r, i) => {
      const get = (k) => (cols[k] >= 0 ? (r[cols[k]] || '').trim() : '');
      const date = parseDate(get('data'));
      return {
        id: i,
        nome: get('nome'),
        email: get('email'),
        status: canonicalStatus(get('status')),
        categoria: get('categoria') || 'Sem categoria',
        dataRaw: get('data'),
        date,
        data: isoOf(date),
      };
    }).filter((r) => r.nome || r.email);
  }

  class SheetError extends Error {
    constructor(title, detail) { super(title); this.title = title; this.detail = detail; }
  }

  async function sync() {
    if (state.loading) return;
    state.loading = true;
    setSyncUI('loading');
    if (!state.loaded) showSkeletons();
    try {
      state.rows = await fetchSheet();
      state.loaded = true;
      state.lastSync = new Date();
      hideError();
      populateCategories();
      setSyncUI('ok');
      render();
    } catch (err) {
      console.error(err);
      const e = err instanceof SheetError ? err : new SheetError('Falha inesperada', err.message || String(err));
      showError(e);
      setSyncUI('err');
      if (!state.loaded) showEmptyState();
    } finally {
      state.loading = false;
      $('refreshBtn').disabled = false;
      $('refreshBtn').classList.remove('spinning');
    }
  }

  function setSyncUI(mode) {
    const dot = $('syncDot');
    dot.className = 'sync-dot ' + mode;
    const btn = $('refreshBtn');
    if (mode === 'loading') {
      btn.disabled = true;
      btn.classList.add('spinning');
      $('syncLabel').textContent = 'Sincronizando com o Google Sheets…';
    } else if (mode === 'ok') {
      $('syncLabel').textContent = `Última sincronização: ${fmtTime.format(state.lastSync)}`;
    } else {
      $('syncLabel').textContent = state.lastSync
        ? `Falha ao atualizar · dados de ${fmtTime.format(state.lastSync)}`
        : 'Falha na sincronização';
    }
  }

  function showError(e) {
    const box = $('errorBox');
    const stale = state.loaded ? `<p>Exibindo os dados da última sincronização bem-sucedida (${fmtTime.format(state.lastSync)}).</p>` : '';
    box.innerHTML = `
      <div class="alert-body">
        <strong>${escapeHtml(e.title)}</strong>
        <p>${escapeHtml(e.detail)}</p>${stale}
      </div>
      <button class="btn btn-ghost" type="button" id="retryBtn">Tentar novamente</button>
      <a class="btn btn-ghost" href="${SHEET_URL}" target="_blank" rel="noopener">Abrir planilha</a>`;
    box.hidden = false;
    $('retryBtn').addEventListener('click', sync);
  }
  function hideError() { $('errorBox').hidden = true; }

  // ---------- Skeletons / estados vazios ----------
  function showSkeletons() {
    ['Total', 'Ativo', 'Inativo', 'Pendente'].forEach((k) => {
      $(`kpi${k}`).innerHTML = '<span class="skeleton sk-num"></span>';
      $(`kpi${k}Sub`).innerHTML = '<span class="skeleton sk-line"></span>';
    });
    document.querySelectorAll('.chart-wrap').forEach((w) => w.classList.remove('ready'));
    $('tableBody').innerHTML = Array.from({ length: 6 }, () =>
      `<tr>${'<td><span class="skeleton sk-cell"></span></td>'.repeat(5)}</tr>`).join('');
    $('pageInfo').textContent = 'Carregando…';
  }

  function showEmptyState() {
    ['Total', 'Ativo', 'Inativo', 'Pendente'].forEach((k) => {
      $(`kpi${k}`).textContent = '—';
      $(`kpi${k}Sub`).textContent = 'Sem dados';
    });
    document.querySelectorAll('.chart-wrap').forEach((w) => {
      w.classList.add('ready');
      if (!w.querySelector('.empty-chart')) w.insertAdjacentHTML('beforeend', '<div class="empty-chart">Dados indisponíveis</div>');
    });
    $('tableBody').innerHTML = '<tr class="empty-row"><td colspan="5">Não foi possível carregar os clientes. Use “Tentar novamente” acima.</td></tr>';
    $('insightsList').innerHTML = '<li>Os insights aparecem assim que a planilha for lida.</li>';
    $('qualityList').innerHTML = '<li>—</li>';
    $('pageInfo').textContent = '';
    $('tableCount').textContent = '';
  }

  // ---------- Filtros ----------
  function populateCategories() {
    const sel = $('categoryFilter');
    const current = state.filters.categoria;
    const cats = [...new Set(state.rows.map((r) => r.categoria))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    sel.innerHTML = '<option value="">Todas</option>' + cats.map((c) => `<option>${escapeHtml(c)}</option>`).join('');
    sel.value = cats.includes(current) ? current : '';
    state.filters.categoria = sel.value;
  }

  function filteredRows() {
    const { from, to, categoria, status } = state.filters;
    return state.rows.filter((r) => {
      if (categoria && r.categoria !== categoria) return false;
      if (status && r.status !== status) return false;
      if (from && (!r.data || r.data < from)) return false;
      if (to && (!r.data || r.data > to)) return false;
      return true;
    });
  }

  function readFiltersFromURL() {
    const p = new URLSearchParams(location.search);
    state.filters.from = p.get('de') || '';
    state.filters.to = p.get('ate') || '';
    state.filters.categoria = p.get('categoria') || '';
    state.filters.status = p.get('status') || '';
    state.search = p.get('busca') || '';
    $('dateFrom').value = state.filters.from;
    $('dateTo').value = state.filters.to;
    $('statusFilter').value = state.filters.status;
    $('searchInput').value = state.search;
  }

  function writeFiltersToURL() {
    const p = new URLSearchParams();
    const f = state.filters;
    if (f.from) p.set('de', f.from);
    if (f.to) p.set('ate', f.to);
    if (f.categoria) p.set('categoria', f.categoria);
    if (f.status) p.set('status', f.status);
    if (state.search) p.set('busca', state.search);
    const qs = p.toString();
    history.replaceState(null, '', qs ? `?${qs}` : location.pathname);
  }

  function onFiltersChange() {
    state.filters.from = $('dateFrom').value;
    state.filters.to = $('dateTo').value;
    state.filters.categoria = $('categoryFilter').value;
    state.filters.status = $('statusFilter').value;
    if (state.filters.from && state.filters.to && state.filters.from > state.filters.to) {
      [state.filters.from, state.filters.to] = [state.filters.to, state.filters.from];
      $('dateFrom').value = state.filters.from;
      $('dateTo').value = state.filters.to;
    }
    document.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
    state.page = 1;
    writeFiltersToURL();
    if (state.loaded) render();
  }

  function applyPreset(preset) {
    const end = new Date();
    let start;
    if (preset === 'year') start = new Date(Date.UTC(end.getUTCFullYear(), 0, 1));
    else start = new Date(end.getTime() - (+preset - 1) * 86400000);
    $('dateFrom').value = isoOf(start);
    $('dateTo').value = todayISO();
    onFiltersChange();
    document.querySelector(`.chip[data-preset="${preset}"]`).classList.add('active');
  }

  // ---------- Renderização ----------
  function render() {
    const rows = filteredRows();
    renderKPIs(rows);
    renderCharts(rows);
    renderInsights(rows);
    renderQuality();
    renderTable(rows);
  }

  function renderKPIs(rows) {
    const total = rows.length;
    const count = (s) => rows.filter((r) => r.status === s).length;
    const share = (n) => total ? fmtPct.format(n / total) : '0%';
    const filtering = Object.values(state.filters).some(Boolean);
    $('kpiTotal').textContent = fmtInt.format(total);
    $('kpiTotalSub').textContent = filtering
      ? `de ${fmtInt.format(state.rows.length)} na base completa`
      : `${new Set(state.rows.map((r) => r.categoria)).size} categorias na base`;
    STATUSES.forEach((s) => {
      const n = count(s);
      $(`kpi${s}`).textContent = fmtInt.format(n);
      $(`kpi${s}Sub`).textContent = `${share(n)} do total filtrado`;
    });
  }

  function chartTheme() {
    return {
      text: cssVar('--text-2'),
      grid: cssVar('--border'),
      surface: cssVar('--surface'),
      brand: cssVar('--brand'),
      accent: cssVar('--accent'),
      status: { Ativo: cssVar('--ativo'), Inativo: cssVar('--inativo'), Pendente: cssVar('--pendente') },
    };
  }

  function baseOptions(t) {
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 400 },
      plugins: {
        legend: { labels: { color: t.text, usePointStyle: true, boxWidth: 8, font: { family: 'Open Sans' } } },
        tooltip: { backgroundColor: '#0d1b2a', padding: 10, cornerRadius: 8, titleFont: { family: 'Montserrat', weight: '700' }, bodyFont: { family: 'Open Sans' } },
      },
    };
  }

  function upsertChart(key, canvasId, config) {
    const wrap = $(canvasId).parentElement;
    wrap.querySelector('.empty-chart')?.remove();
    if (charts[key]) charts[key].destroy();
    charts[key] = new Chart($(canvasId), config);
    wrap.classList.add('ready');
  }

  function renderCharts(rows) {
    if (typeof Chart === 'undefined') {
      document.querySelectorAll('.chart-wrap').forEach((w) => {
        w.classList.add('ready');
        if (!w.querySelector('.empty-chart')) w.insertAdjacentHTML('beforeend', '<div class="empty-chart">Biblioteca de gráficos indisponível</div>');
      });
      return;
    }
    const t = chartTheme();
    Chart.defaults.font.family = 'Open Sans';
    Chart.defaults.color = t.text;

    // Status (rosca)
    const statusLabels = [...STATUSES, ...new Set(rows.map((r) => r.status).filter((s) => !STATUSES.includes(s)))];
    const statusData = statusLabels.map((s) => rows.filter((r) => r.status === s).length);
    upsertChart('status', 'chartStatus', {
      type: 'doughnut',
      data: {
        labels: statusLabels.map((s) => s || 'Sem status'),
        datasets: [{ data: statusData, backgroundColor: statusLabels.map((s) => t.status[s] || t.grid), borderColor: t.surface, borderWidth: 2, hoverOffset: 6 }],
      },
      options: {
        ...baseOptions(t),
        cutout: '64%',
        plugins: {
          ...baseOptions(t).plugins,
          legend: { ...baseOptions(t).plugins.legend, position: 'bottom' },
          tooltip: { ...baseOptions(t).plugins.tooltip, callbacks: { label: (c) => ` ${c.label}: ${c.raw} (${rows.length ? fmtPct.format(c.raw / rows.length) : '0%'})` } },
        },
      },
      plugins: [centerText(rows.length, t)],
    });

    // Categoria (barras horizontais empilhadas por status)
    const catCounts = {};
    rows.forEach((r) => { catCounts[r.categoria] = (catCounts[r.categoria] || 0) + 1; });
    const cats = Object.keys(catCounts).sort((a, b) => catCounts[b] - catCounts[a]);
    upsertChart('category', 'chartCategory', {
      type: 'bar',
      data: {
        labels: cats,
        datasets: STATUSES.map((s) => ({
          label: s,
          data: cats.map((c) => rows.filter((r) => r.categoria === c && r.status === s).length),
          backgroundColor: t.status[s],
          borderColor: t.surface,
          borderWidth: { left: 0, right: 2, top: 0, bottom: 0 },
          borderRadius: 4,
          borderSkipped: false,
          barThickness: 16,
        })),
      },
      options: {
        ...baseOptions(t),
        indexAxis: 'y',
        scales: {
          x: { stacked: true, beginAtZero: true, ticks: { precision: 0, color: t.text }, grid: { color: t.grid } },
          y: { stacked: true, ticks: { color: t.text }, grid: { display: false } },
        },
        plugins: { ...baseOptions(t).plugins, legend: { ...baseOptions(t).plugins.legend, position: 'bottom' }, tooltip: { ...baseOptions(t).plugins.tooltip, mode: 'index', intersect: false, filter: (i) => i.raw > 0 } },
      },
    });

    // Linha do tempo mensal
    const dated = rows.filter((r) => r.date);
    const months = [];
    if (dated.length) {
      const min = dated.reduce((a, r) => r.date < a ? r.date : a, dated[0].date);
      const max = dated.reduce((a, r) => r.date > a ? r.date : a, dated[0].date);
      for (let d = new Date(Date.UTC(min.getUTCFullYear(), min.getUTCMonth(), 1)); d <= max; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) months.push(d);
    }
    const key = (d) => `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
    const perMonth = months.map((m) => dated.filter((r) => key(r.date) === key(m)).length);
    let acc = 0;
    const cumulative = perMonth.map((n) => (acc += n));
    upsertChart('timeline', 'chartTimeline', {
      type: 'bar',
      data: {
        labels: months.map((m) => fmtMonth.format(m).replace('.', '')),
        datasets: [
          { type: 'line', label: 'Acumulado', data: cumulative, borderColor: t.accent, backgroundColor: t.accent, borderWidth: 2, pointRadius: 3, pointHoverRadius: 5, tension: .3, yAxisID: 'y', order: 0 },
          { type: 'bar', label: 'Cadastros no mês', data: perMonth, backgroundColor: t.brand, borderRadius: 4, maxBarThickness: 28, order: 1 },
        ],
      },
      options: {
        ...baseOptions(t),
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: { ticks: { color: t.text, maxRotation: 0, autoSkip: true }, grid: { display: false } },
          y: { beginAtZero: true, ticks: { precision: 0, color: t.text }, grid: { color: t.grid } },
        },
        plugins: { ...baseOptions(t).plugins, legend: { ...baseOptions(t).plugins.legend, position: 'top', align: 'end' } },
      },
    });
  }

  function centerText(total, t) {
    return {
      id: 'centerText',
      afterDraw(chart) {
        const { ctx, chartArea: a } = chart;
        if (!a) return;
        const x = (a.left + a.right) / 2, y = (a.top + a.bottom) / 2;
        ctx.save();
        ctx.textAlign = 'center';
        ctx.fillStyle = cssVar('--text');
        ctx.font = '800 26px Montserrat, sans-serif';
        ctx.fillText(fmtInt.format(total), x, y + 4);
        ctx.fillStyle = t.text;
        ctx.font = '600 11px "Open Sans", sans-serif';
        ctx.fillText('clientes', x, y + 22);
        ctx.restore();
      },
    };
  }

  // ---------- Insights automáticos (análise baseada em regras) ----------
  function renderInsights(rows) {
    const out = [];
    const total = rows.length;
    if (!total) {
      $('insightsList').innerHTML = '<li><span class="ico ico-info">i</span>Nenhum cliente corresponde aos filtros selecionados.</li>';
      return;
    }
    const n = (s) => rows.filter((r) => r.status === s).length;
    const ativos = n('Ativo'), inativos = n('Inativo'), pendentes = n('Pendente');
    const taxa = ativos / total;
    if (!state.filters.status) out.push([taxa >= .6 ? 'good' : taxa >= .4 ? 'warn' : 'bad',
      `Taxa de clientes ativos de <b>${fmtPct.format(taxa)}</b> (${ativos} de ${total}). ${taxa >= .6 ? 'Base saudável.' : 'Vale priorizar ações de ativação.'}`]);

    const byCat = groupBy(rows, (r) => r.categoria);
    const top = Object.entries(byCat).sort((a, b) => b[1].length - a[1].length)[0];
    if (top && Object.keys(byCat).length > 1) {
      out.push(['info', `<b>${escapeHtml(top[0])}</b> é a categoria com mais clientes: ${top[1].length} (${fmtPct.format(top[1].length / total)} do total).`]);
    }
    const risk = Object.entries(byCat)
      .filter(([, list]) => list.length >= 3)
      .map(([cat, list]) => [cat, list.filter((r) => r.status === 'Inativo').length / list.length, list.length])
      .sort((a, b) => b[1] - a[1])[0];
    if (risk && risk[1] > 0) {
      out.push(['bad', `Maior risco de churn: <b>${escapeHtml(risk[0])}</b>, com ${fmtPct.format(risk[1])} dos ${risk[2]} clientes inativos.`]);
    }

    if (pendentes) {
      const now = new Date();
      const oldest = rows.filter((r) => r.status === 'Pendente' && r.date).sort((a, b) => a.date - b.date)[0];
      const extra = oldest ? ` O mais antigo, <b>${escapeHtml(oldest.nome)}</b>, aguarda há ${fmtInt.format(daysBetween(oldest.date, now))} dias.` : '';
      out.push(['warn', `<b>${pendentes}</b> cliente${pendentes > 1 ? 's' : ''} pendente${pendentes > 1 ? 's' : ''} para follow-up.${extra}`]);
    }

    const now = Date.now();
    const last30 = rows.filter((r) => r.date && now - r.date <= 30 * 86400000).length;
    const prev30 = rows.filter((r) => r.date && now - r.date > 30 * 86400000 && now - r.date <= 60 * 86400000).length;
    if (last30 || prev30) {
      const diff = last30 - prev30;
      out.push([diff >= 0 ? 'good' : 'warn', `<b>${last30}</b> novo${last30 === 1 ? '' : 's'} cadastro${last30 === 1 ? '' : 's'} nos últimos 30 dias, contra ${prev30} nos 30 dias anteriores (${diff >= 0 ? '+' : ''}${diff}).`]);
    }

    const byMonth = groupBy(rows.filter((r) => r.date), (r) => r.data.slice(0, 7));
    const peak = Object.entries(byMonth).sort((a, b) => b[1].length - a[1].length)[0];
    if (peak && peak[1].length > 1) {
      const [y, m] = peak[0].split('-');
      out.push(['info', `Pico de cadastros em <b>${fmtMonth.format(utc(+y, +m, 1)).replace('.', '')}</b>, com ${peak[1].length} novos clientes.`]);
    }
    if (inativos && !risk) out.push(['bad', `<b>${inativos}</b> cliente${inativos > 1 ? 's' : ''} inativo${inativos > 1 ? 's' : ''} — candidatos a campanha de reativação.`]);

    const icons = { good: '↑', warn: '!', bad: '↓', info: 'i' };
    $('insightsList').innerHTML = out.map(([k, html]) => `<li><span class="ico ico-${k}">${icons[k]}</span><span>${html}</span></li>`).join('');
  }

  function renderQuality() {
    const rows = state.rows;
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    const invalid = rows.filter((r) => !emailRe.test(r.email));
    const seen = {};
    rows.forEach((r) => { const e = r.email.toLowerCase(); if (e) seen[e] = (seen[e] || 0) + 1; });
    const dups = Object.values(seen).filter((c) => c > 1).length;
    const badStatus = rows.filter((r) => !STATUSES.includes(r.status));
    const noDate = rows.filter((r) => !r.date);
    const issues = [];
    if (invalid.length) issues.push(['bad', `<b>${invalid.length}</b> e-mail(s) inválido(s) ou vazio(s): ${invalid.slice(0, 3).map((r) => escapeHtml(r.nome || '—')).join(', ')}${invalid.length > 3 ? '…' : ''}`]);
    if (dups) issues.push(['warn', `<b>${dups}</b> e-mail(s) duplicado(s) na base.`]);
    if (badStatus.length) issues.push(['warn', `<b>${badStatus.length}</b> registro(s) com status fora do padrão (Ativo/Inativo/Pendente).`]);
    if (noDate.length) issues.push(['warn', `<b>${noDate.length}</b> registro(s) sem data de cadastro válida — ficam fora dos filtros de período.`]);
    const score = rows.length ? 1 - (invalid.length + dups + badStatus.length + noDate.length) / (rows.length * 4) : 0;
    issues.unshift([score >= .95 ? 'good' : 'warn', `Índice de qualidade: <b>${fmtPct.format(score)}</b> em ${fmtInt.format(rows.length)} registros lidos.`]);
    if (issues.length === 1) issues.push(['good', 'Nenhuma inconsistência encontrada: e-mails válidos e únicos, status e datas padronizados.']);
    const icons = { good: '✓', warn: '!', bad: '×' };
    $('qualityList').innerHTML = issues.map(([k, html]) => `<li><span class="ico ico-${k}">${icons[k]}</span><span>${html}</span></li>`).join('');
  }

  function groupBy(list, fn) {
    return list.reduce((acc, x) => { (acc[fn(x)] ||= []).push(x); return acc; }, {});
  }

  // ---------- Tabela ----------
  function tableRows(rows) {
    const q = normalize(state.search);
    let list = q
      ? rows.filter((r) => normalize(`${r.nome} ${r.email} ${r.status} ${r.categoria} ${r.data ? fmtDate.format(r.date) : ''}`).includes(q))
      : rows.slice();
    const { key, dir } = state.sort;
    const mul = dir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      const va = a[key] || '', vb = b[key] || '';
      if (!va && vb) return 1;
      if (va && !vb) return -1;
      return va.localeCompare(vb, 'pt-BR', { sensitivity: 'base' }) * mul || a.id - b.id;
    });
    return list;
  }

  function highlight(text) {
    const safe = escapeHtml(text);
    const q = state.search.trim();
    if (!q) return safe;
    const nText = normalize(text);
    const idx = nText.indexOf(normalize(q));
    if (idx < 0) return safe;
    // normalize() preserva o comprimento para textos em português (só remove acentos combinados)
    const orig = String(text);
    return escapeHtml(orig.slice(0, idx)) + '<mark>' + escapeHtml(orig.slice(idx, idx + q.length)) + '</mark>' + escapeHtml(orig.slice(idx + q.length));
  }

  function badge(status) {
    const cls = STATUSES.includes(status) ? status.toLowerCase() : 'outro';
    return `<span class="badge badge-${cls}">${escapeHtml(status || 'Sem status')}</span>`;
  }

  function renderTable(rows) {
    const list = tableRows(rows);
    const pages = Math.max(1, Math.ceil(list.length / state.pageSize));
    state.page = Math.min(state.page, pages);
    const start = (state.page - 1) * state.pageSize;
    const slice = list.slice(start, start + state.pageSize);
    $('tableBody').innerHTML = slice.length
      ? slice.map((r) => `<tr>
          <td class="name">${highlight(r.nome)}</td>
          <td class="email">${highlight(r.email)}</td>
          <td>${badge(r.status)}</td>
          <td><span class="tag">${highlight(r.categoria)}</span></td>
          <td class="date">${r.date ? fmtDate.format(r.date) : escapeHtml(r.dataRaw || '—')}</td>
        </tr>`).join('')
      : `<tr class="empty-row"><td colspan="5">Nenhum cliente encontrado${state.search ? ` para “${escapeHtml(state.search)}”` : ''} com os filtros atuais.</td></tr>`;
    $('tableCount').textContent = `(${fmtInt.format(list.length)})`;
    $('pageInfo').textContent = list.length
      ? `Mostrando ${start + 1}–${start + slice.length} de ${fmtInt.format(list.length)} · Página ${state.page} de ${pages}`
      : 'Sem resultados';
    $('prevPage').disabled = state.page <= 1;
    $('nextPage').disabled = state.page >= pages;
    document.querySelectorAll('thead button[data-sort]').forEach((b) => {
      if (b.dataset.sort === state.sort.key) b.setAttribute('aria-sort', state.sort.dir === 'asc' ? 'ascending' : 'descending');
      else b.removeAttribute('aria-sort');
    });
  }

  function exportCSV() {
    const list = tableRows(filteredRows());
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['Nome', 'Email', 'Status', 'Categoria', 'Data de Cadastro'].map(esc).join(';')]
      .concat(list.map((r) => [r.nome, r.email, r.status, r.categoria, r.date ? fmtDate.format(r.date) : r.dataRaw].map(esc).join(';')));
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `clientes-senac-${todayISO()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------- Eventos ----------
  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

  function bind() {
    $('sheetLink').href = SHEET_URL;
    ['dateFrom', 'dateTo', 'categoryFilter', 'statusFilter'].forEach((id) => $(id).addEventListener('change', onFiltersChange));
    document.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => applyPreset(c.dataset.preset)));
    $('clearFilters').addEventListener('click', () => {
      ['dateFrom', 'dateTo', 'categoryFilter', 'statusFilter', 'searchInput'].forEach((id) => { $(id).value = ''; });
      state.search = '';
      onFiltersChange();
    });
    $('refreshBtn').addEventListener('click', sync);
    $('searchInput').addEventListener('input', debounce((e) => {
      state.search = e.target.value;
      state.page = 1;
      writeFiltersToURL();
      if (state.loaded) renderTable(filteredRows());
    }, 200));
    $('pageSize').addEventListener('change', (e) => {
      state.pageSize = +e.target.value;
      state.page = 1;
      if (state.loaded) renderTable(filteredRows());
    });
    $('prevPage').addEventListener('click', () => { state.page--; renderTable(filteredRows()); });
    $('nextPage').addEventListener('click', () => { state.page++; renderTable(filteredRows()); });
    document.querySelectorAll('thead button[data-sort]').forEach((b) => b.addEventListener('click', () => {
      const key = b.dataset.sort;
      state.sort = { key, dir: state.sort.key === key && state.sort.dir === 'asc' ? 'desc' : 'asc' };
      if (state.loaded) renderTable(filteredRows());
    }));
    $('exportBtn').addEventListener('click', () => state.loaded && exportCSV());
    $('autoRefresh').addEventListener('change', (e) => {
      clearInterval(state.autoTimer);
      state.autoTimer = e.target.checked ? setInterval(() => { if (!document.hidden) sync(); }, AUTO_REFRESH_MS) : null;
      try { localStorage.setItem('autoRefresh', e.target.checked ? '1' : ''); } catch (err) {}
    });
    try {
      if (localStorage.getItem('autoRefresh')) { $('autoRefresh').checked = true; $('autoRefresh').dispatchEvent(new Event('change')); }
    } catch (err) {}
    $('themeBtn').addEventListener('click', () => {
      const dark = document.documentElement.dataset.theme
        ? document.documentElement.dataset.theme === 'dark'
        : matchMedia('(prefers-color-scheme: dark)').matches;
      const next = dark ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem('theme', next); } catch (err) {}
      if (state.loaded) renderCharts(filteredRows());
    });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (state.loaded) renderCharts(filteredRows()); });
  }

  bind();
  readFiltersFromURL();
  sync();
})();
