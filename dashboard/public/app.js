const architectureText = `
[ 本地 External agent 相容推理層 ]
            |
            v
[ 控制層 / Dashboard ]
  |-- 盤別時鐘
  |-- Broker 監管
  |-- 每小時新聞巡檢
  |-- 緊急模式升級
            |
            v
[ 多代理人 Orchestrator / Node ]
  |-- 研究代理群
  |-- 事實查核代理
  |-- 主腦代理
  |-- 風控代理
  |-- 執行規劃
  |-- 復盤代理
  |-- 長期記憶維護
            |
            v
[ 抽象交易決策 ]
            |
            v
[ Broker Service / Python ]
  |-- Paper
  |-- Test
  |-- Live
          |
          v
   [ 永豐 Sinopac 邊界 ]
`;

let selectedRun = null;
let activePage = 'overview';

const taipeiTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function setText(id, value) {
  document.getElementById(id).textContent = value ?? '-';
}

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function formatTs(value) {
  if (!value) return '尚無';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return taipeiTime.format(date);
}

function formatNumber(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '尚無';
  return Number(value).toLocaleString('zh-TW');
}

function signedCurrency(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '尚無';
  const amount = Number(value);
  const prefix = amount > 0 ? '+' : '';
  return `${prefix}${amount.toLocaleString('zh-TW')}`;
}

function formatPercent(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '尚無';
  return `${(Number(value) * 100).toFixed(1)}%`;
}

function setActivePage(page) {
  activePage = page;
  document.getElementById('page-overview').classList.toggle('active', page === 'overview');
  document.getElementById('page-trades').classList.toggle('active', page === 'trades');
  document.getElementById('tab-overview').classList.toggle('active', page === 'overview');
  document.getElementById('tab-trades').classList.toggle('active', page === 'trades');
}

function renderRunList(runs) {
  const container = document.getElementById('run-list');
  container.innerHTML = '';
  for (const run of runs) {
    const button = document.createElement('button');
    button.textContent = run;
    button.className = run === selectedRun ? 'active' : '';
    button.onclick = () => {
      selectedRun = run;
      refresh();
    };
    container.appendChild(button);
  }
}

function renderTimeline(containerId, events, subtitleBuilder) {
  const container = document.getElementById(containerId);
  container.innerHTML = '';
  for (const event of events) {
    const item = document.createElement('article');
    item.className = 'timeline-item';
    item.innerHTML = `
      <div class="timeline-stage">${escapeHtml(event.stage ?? 'unknown')}</div>
      <div class="timeline-time">台北時間 ${escapeHtml(formatTs(event.timestamp))}</div>
      <div class="timeline-note">${escapeHtml(subtitleBuilder(event))}</div>
    `;
    container.appendChild(item);
  }
}

function renderSummary(containerId, rows) {
  const container = document.getElementById(containerId);
  container.innerHTML = rows.map(row => `
    <article class="summary-row">
      <div class="summary-key">${escapeHtml(row.label)}</div>
      <div class="summary-value">${escapeHtml(row.value)}</div>
      <div class="summary-note">${escapeHtml(row.note ?? '')}</div>
    </article>
  `).join('');
}

function deriveSelectedRunSnapshot(run) {
  const snapshots = run?.snapshots ?? [];
  if (snapshots.length === 0) return null;
  return snapshots[snapshots.length - 1]?.data ?? null;
}

function renderAgentBoard(agentMap) {
  const container = document.getElementById('agent-board');
  container.innerHTML = '';
  for (const agent of agentMap) {
    const article = document.createElement('article');
    article.className = 'agent-strip';
    const contextItems = (agent.context ?? []).map(item => `<li>${escapeHtml(item)}</li>`).join('');
    article.innerHTML = `
      <div class="agent-meta">
        <div class="agent-group">${escapeHtml(agent.group ?? '')}</div>
        <h4>${escapeHtml(agent.title ?? '')}</h4>
        <div class="status-pill">${escapeHtml(agent.status ?? '未知')}</div>
      </div>
      <div class="agent-body">
        <div class="agent-block">
          <div class="agent-label">任務目標</div>
          <p>${escapeHtml(agent.objective ?? '')}</p>
        </div>
        <div class="agent-block">
          <div class="agent-label">目前 Context</div>
          <ul>${contextItems}</ul>
        </div>
        <div class="agent-block">
          <div class="agent-label">最近輸出</div>
          <p>${escapeHtml(agent.output_hint ?? '尚無')}</p>
          <p class="muted">${escapeHtml(agent.detail ?? '')}</p>
        </div>
      </div>
    `;
    container.appendChild(article);
  }
}

function renderStream(containerId, items, renderer) {
  const container = document.getElementById(containerId);
  container.innerHTML = '';
  for (const item of items) {
    const data = item.data ?? item;
    const article = document.createElement('article');
    article.className = 'stream-item';
    article.innerHTML = renderer(data, item);
    container.appendChild(article);
  }
}

function renderPositions(positions) {
  const container = document.getElementById('positions-panel');
  if (!positions || positions.length === 0) {
    container.innerHTML = '<article class="stream-item"><div class="stream-title">目前沒有持倉</div><p>帳戶目前為空倉，或尚未同步到持倉資料。</p></article>';
    return;
  }

  container.innerHTML = positions.map(position => `
    <article class="stream-item">
      <div class="stream-title">${escapeHtml(position.symbol ?? 'unknown')}</div>
      <div class="stream-subtitle">${escapeHtml(position.instrument_type ?? 'unknown')}</div>
      <p>數量：${escapeHtml(formatNumber(position.quantity))}</p>
    </article>
  `).join('');
}

function renderTradeSummary(records) {
  const container = document.getElementById('trade-summary-panel');
  const latest = (records ?? []).slice(0, 3);
  if (latest.length === 0) {
    container.innerHTML = '<article class="stream-item"><div class="stream-title">尚無交易紀錄</div><p>目前尚未產生任何成交或執行結果。</p></article>';
    return;
  }

  container.innerHTML = latest.map(record => `
    <article class="stream-item">
      <div class="stream-title">${escapeHtml(record.symbol ?? 'unknown')} / ${escapeHtml(record.side ?? '-')}</div>
      <div class="stream-subtitle">${escapeHtml(record.source)} ｜ ${escapeHtml(formatTs(record.accepted_at))}</div>
      <p>數量：${escapeHtml(formatNumber(record.quantity))}，狀態：${escapeHtml(record.status ?? '-')}</p>
    </article>
  `).join('');
}

function renderTradeRecords(records) {
  const container = document.getElementById('trade-records');
  if (!records || records.length === 0) {
    container.innerHTML = '<div class="empty-state">尚無交易紀錄。</div>';
    return;
  }

  const rows = records.map(record => `
    <div class="trade-row">
      <div>${escapeHtml(record.run_date ?? '-')}</div>
      <div>${escapeHtml(formatTs(record.accepted_at))}</div>
      <div>${escapeHtml(record.source ?? '-')}</div>
      <div>${escapeHtml(record.symbol ?? '-')}</div>
      <div>${escapeHtml(record.side ?? '-')}</div>
      <div>${escapeHtml(formatNumber(record.quantity))}</div>
      <div>${escapeHtml(record.status ?? '-')}</div>
      <div>${escapeHtml(record.broker_order_id ?? '-')}</div>
      <div>${escapeHtml(record.filled_price ?? '-')}</div>
    </div>
  `).join('');

  container.innerHTML = `
    <div class="trade-head trade-row">
      <div>交易日</div>
      <div>成交時間</div>
      <div>來源</div>
      <div>標的</div>
      <div>方向</div>
      <div>數量</div>
      <div>狀態</div>
      <div>委託編號</div>
      <div>價格</div>
    </div>
    ${rows}
  `;
}

function researchTemplate(data) {
  return `
    <div class="stream-title">${escapeHtml(data.topic ?? 'research')}</div>
    <div class="stream-subtitle">標的：${escapeHtml((data.symbols ?? []).join('、') || '未提供')}</div>
    <p>${escapeHtml(data.bull_case ?? data.bear_case ?? '')}</p>
    <div class="stream-meta">信心 ${escapeHtml(data.confidence ?? '-')}</div>
  `;
}

function factTemplate(data) {
  return `
    <div class="stream-title">${escapeHtml(data.artifact_id ?? 'fact-check')}</div>
    <div class="stream-subtitle">狀態：${escapeHtml(data.status ?? 'unknown')}</div>
    <p>已驗證 ${(data.verified_claims ?? []).length} 項，爭議 ${(data.disputed_claims ?? []).length} 項。</p>
  `;
}

function decisionTemplate(data) {
  return `
    <div class="stream-title">${escapeHtml(data.symbol ?? data.decision_id ?? 'decision')}</div>
    <div class="stream-subtitle">${escapeHtml(data.side ?? '-')} / ${escapeHtml(data.intent ?? '-')}</div>
    <p>${escapeHtml(data.thesis ?? data.risk_verdict ?? '')}</p>
  `;
}

function executionTemplate(data) {
  return `
    <div class="stream-title">${escapeHtml(data.decision_id ?? 'execution')}</div>
    <div class="stream-subtitle">狀態：${escapeHtml(data.status ?? '-')}</div>
    <p>委託編號：${escapeHtml(data.broker_order_id ?? '尚無')}</p>
  `;
}

function analysisTemplate(data) {
  return `
    <div class="stream-title">${escapeHtml(data.session ?? 'analysis')}</div>
    <div class="stream-subtitle">觀察清單：${escapeHtml((data.watchlist ?? []).join('、') || '未提供')}</div>
    <p>${escapeHtml(data.summary ?? '')}</p>
  `;
}

function emergencyTemplate(data) {
  return `
    <div class="stream-title">${escapeHtml(data.decision?.symbol ?? data.candidate?.symbol ?? 'emergency')}</div>
    <div class="stream-subtitle">狀態：${escapeHtml(data.execution?.status ?? data.risk?.riskVerdict ?? '-')}</div>
    <p>${escapeHtml(data.decision?.thesis ?? data.candidate?.thesis ?? '')}</p>
  `;
}

function reviewTemplate(data) {
  return `
    <div class="stream-title">${escapeHtml(data.decision_id ?? 'review')}</div>
    <div class="stream-subtitle">品質：${escapeHtml(data.decision_quality ?? '-')}</div>
    <p>${escapeHtml((data.lessons ?? []).join(' / ') || data.summary || '')}</p>
  `;
}

async function refresh() {
  const [overview, system] = await Promise.all([
    fetch('/api/overview').then(response => response.json()),
    fetch('/api/system').then(response => response.json()),
  ]);

  if (!selectedRun) {
    selectedRun = overview.latest_run;
  }

  setText('latest-run', overview.latest_run);
  setText('local-clock', formatTs(new Date().toISOString()));
  setText('current-session', system.system_status?.current_session ?? '未知');
  setText('active-task', system.system_status?.active_task?.name ?? '待機');
  setText('broker-env', overview.broker_env?.active_env ?? '未知');
  setText('kill-switch', overview.kill_switch?.enabled ? `開啟：${overview.kill_switch.reason || ''}` : '關閉');
  document.getElementById('architecture').textContent = architectureText.trim();
  document.getElementById('memory-output').textContent = overview.memory_excerpt ?? '';

  const account = overview.current_broker_account ?? {};
  const positions = overview.current_broker_positions ?? [];

  setText('realized-pnl', signedCurrency(account.realized_pnl));
  setText('realized-pnl-note', `目前 broker 帳戶已實現損益`);
  setText('unrealized-pnl', signedCurrency(account.unrealized_pnl));
  setText('unrealized-pnl-note', `目前 broker 帳戶未實現損益`);
  setText('position-count', String(positions.length));
  setText('position-count-note', positions.length > 0 ? `總持倉數量 ${formatNumber(positions.reduce((sum, item) => sum + Number(item.quantity ?? 0), 0))}` : '目前沒有持倉');

  renderSummary('system-summary', [
    {
      label: '控制器狀態',
      value: system.system_status?.status ?? '未知',
      note: `啟動於 ${formatTs(system.system_status?.started_at)}`,
    },
    {
      label: '目前時段',
      value: system.system_status?.current_session ?? '未知',
      note: system.system_status?.next_session
        ? `下一個時段 ${system.system_status.next_session.name}，於 ${formatTs(system.system_status.next_session.at)}`
        : '尚無下一時段資訊',
    },
    {
      label: '活躍任務',
      value: system.system_status?.active_task?.name ?? '待機',
      note: system.system_status?.last_task_result
        ? `最近完成 ${system.system_status.last_task_result.name}，時間 ${formatTs(system.system_status.last_task_result.finished_at)}`
        : '尚無最近任務結果',
    },
    {
      label: 'Broker 服務',
      value: system.system_status?.managed_services?.broker?.status ?? '未知',
      note: system.system_status?.managed_services?.broker?.pid
        ? `PID ${system.system_status.managed_services.broker.pid}`
        : '目前沒有 PID',
    },
  ]);

  renderSummary('news-summary', [
    {
      label: '最近檢查時間',
      value: formatTs(system.news_monitor?.last_checked_at),
      note: system.news_monitor?.last_snapshot_path ?? '尚無快照',
    },
    {
      label: '緊急程度',
      value: system.news_monitor?.urgent ? '已達緊急門檻' : '未達緊急門檻',
      note: `分數 ${system.news_monitor?.urgency_score ?? 0}`,
    },
    {
      label: '首條摘要',
      value: (system.news_monitor?.summary ?? '').split('\n')[0]?.replace(/^- /, '') || '尚無摘要',
      note: `來源錯誤 ${system.news_monitor?.feed_errors?.length ?? 0} 筆`,
    },
  ]);

  renderSummary('state-summary', [
    {
      label: '目前現金',
      value: formatNumber(account.cash),
      note: `淨值 ${formatNumber(account.equity)}`,
    },
    {
      label: '已實現損益',
      value: signedCurrency(account.realized_pnl),
      note: `未實現 ${signedCurrency(account.unrealized_pnl)}`,
    },
    {
      label: '持倉檔數',
      value: String(positions.length),
      note: `未成交單 ${account.open_orders?.length ?? 0} 筆`,
    },
    {
      label: '控制器風險',
      value: formatPercent(overview.risk_state?.new_risk_used_pct),
      note: `今日下單 ${overview.risk_state?.order_count_today ?? 0} 次`,
    },
  ]);

  renderPositions(positions);
  renderTradeSummary(overview.trade_records ?? []);
  renderTradeRecords(overview.trade_records ?? []);
  renderRunList(overview.runs ?? []);
  renderAgentBoard(overview.agent_map ?? []);
  renderTimeline('system-events', system.system_events ?? [], event =>
    [event.task, event.session, event.trigger].filter(Boolean).join(' | ')
  );

  if (!selectedRun) return;
  const run = await fetch(`/api/run/${encodeURIComponent(selectedRun)}`).then(response => response.json());
  renderTimeline('timeline', run.events ?? [], event =>
    [event.agent, event.topic, event.symbol, event.status].filter(Boolean).join(' | ')
  );
  renderStream('research-output', run.research ?? [], researchTemplate);
  renderStream('factcheck-output', run.fact_checks ?? [], factTemplate);
  renderStream('decision-output', run.decisions ?? [], decisionTemplate);
  renderStream('execution-output', run.executions ?? [], executionTemplate);
  renderStream('analysis-output', run.analysis ?? [], analysisTemplate);
  renderStream('emergency-output', run.emergency ?? [], emergencyTemplate);
  renderStream('review-output', run.review ?? [], reviewTemplate);
}

document.getElementById('refresh-button').addEventListener('click', refresh);
document.getElementById('tab-overview').addEventListener('click', () => setActivePage('overview'));
document.getElementById('tab-trades').addEventListener('click', () => setActivePage('trades'));
setInterval(refresh, 2000);
setActivePage(activePage);
refresh();
