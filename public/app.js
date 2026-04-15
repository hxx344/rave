const formatNumber = (value, digits = 6) => {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '-';
  }

  return Number(value).toLocaleString('zh-CN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  });
};

const formatPercent = (value, digits = 4) => {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '-';
  }

  return `${Number(value).toLocaleString('zh-CN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  })}%`;
};

const formatTimestamp = (value) => {
  if (!value) {
    return '-';
  }

  const date = new Date(value);
  return `${date.toLocaleDateString('zh-CN')} ${date.toLocaleTimeString('zh-CN', {
    hour12: false,
  })}`;
};

const chartElement = document.getElementById('spreadChart');
const chart = echarts.init(chartElement);

const controls = {
  rangeHours: document.getElementById('rangeHours'),
  stepSeconds: document.getElementById('stepSeconds'),
  refreshButton: document.getElementById('refreshButton'),
};

const elements = {
  serverStatus: document.getElementById('serverStatus'),
  sampleInterval: document.getElementById('sampleInterval'),
  symbolBadge: document.getElementById('symbolBadge'),
  updatedAt: document.getElementById('updatedAt'),
  openSpreadValue: document.getElementById('openSpreadValue'),
  closeSpreadValue: document.getElementById('closeSpreadValue'),
  asterQuote: document.getElementById('asterQuote'),
  bybitQuote: document.getElementById('bybitQuote'),
  asterStatus: document.getElementById('asterStatus'),
  bybitStatus: document.getElementById('bybitStatus'),
  asterSource: document.getElementById('asterSource'),
  bybitSource: document.getElementById('bybitSource'),
};

function setStatus(element, statusText, tone) {
  element.textContent = statusText;
  element.classList.remove('status-connected', 'status-degraded', 'status-disconnected');
  if (tone) {
    element.classList.add(`status-${tone}`);
  }
}

function getVenueStatus(quote) {
  if (quote.isFresh && quote.source?.startsWith('rest')) {
    return { label: 'REST 兜底', tone: 'connected' };
  }

  if (quote.isFresh) {
    return { label: 'WS 在线', tone: 'connected' };
  }

  if (quote.status === 'connecting') {
    return { label: '连接中', tone: 'degraded' };
  }

  return { label: '无数据', tone: 'disconnected' };
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  return response.json();
}

function renderLatest(latest) {
  const sample = latest.sample;
  const health = latest.health;

  elements.updatedAt.textContent = sample?.isoTime ? formatTimestamp(sample.isoTime) : '等待首个采样点';
  elements.openSpreadValue.textContent = formatPercent(sample?.openSpreadPct, 4);
  elements.closeSpreadValue.textContent = formatPercent(sample?.closeSpreadPct, 4);
  elements.asterQuote.textContent = `${formatNumber(sample?.asterBid1, 8)} / ${formatNumber(sample?.asterAsk1, 8)}`;
  elements.bybitQuote.textContent = `${formatNumber(sample?.bybitBid1, 8)} / ${formatNumber(sample?.bybitAsk1, 8)}`;

  const asterStatus = getVenueStatus(health.quotes.aster);
  const bybitStatus = getVenueStatus(health.quotes.bybit);

  setStatus(elements.asterStatus, asterStatus.label, asterStatus.tone);
  setStatus(elements.bybitStatus, bybitStatus.label, bybitStatus.tone);
  elements.asterSource.textContent = `${health.quotes.aster.source || '-'} · ${health.quotes.aster.lastError || '正常'}`;
  elements.bybitSource.textContent = `${health.quotes.bybit.source || '-'} · ${health.quotes.bybit.lastError || '正常'}`;

  const overallHealthy = health.quotes.aster.isFresh && health.quotes.bybit.isFresh;
  const serverLabel = overallHealthy
    ? (health.transport?.mode === 'curl' ? '运行中（REST 兜底）' : '运行中')
    : '降级中';
  setStatus(elements.serverStatus, serverLabel, overallHealthy ? 'connected' : 'degraded');
}

function renderChart(points, symbol) {
  const xAxisData = points.map((point) => point.isoTime);
  const openSeries = points.map((point) => point.isValid ? point.openSpreadPct : null);
  const closeSeries = points.map((point) => point.isValid ? point.closeSpreadPct : null);

  chart.setOption({
    backgroundColor: 'transparent',
    animation: false,
    grid: {
      top: 48,
      right: 24,
      bottom: 56,
      left: 72,
    },
    legend: {
      top: 0,
      textStyle: { color: '#cbd5e1' },
      data: ['开仓价差', '关仓价差'],
    },
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(15,23,42,0.96)',
      borderColor: 'rgba(148,163,184,0.18)',
      textStyle: { color: '#e2e8f0' },
      formatter(params) {
        const index = params[0]?.dataIndex ?? 0;
        const point = points[index];
        return [
          `<div style="margin-bottom:8px;font-weight:600;">${formatTimestamp(point.isoTime)}</div>`,
          `<div>开仓价差: ${formatPercent(point.openSpreadPct, 4)}</div>`,
          `<div>关仓价差: ${formatPercent(point.closeSpreadPct, 4)}</div>`,
          `<div style="color:#94a3b8;">开仓原始差值: ${formatNumber(point.openSpread, 8)}</div>`,
          `<div style="color:#94a3b8;">关仓原始差值: ${formatNumber(point.closeSpread, 8)}</div>`,
          `<div style="margin-top:8px;color:#94a3b8;">Aster 买一/卖一: ${formatNumber(point.asterBid1, 8)} / ${formatNumber(point.asterAsk1, 8)}</div>`,
          `<div style="color:#94a3b8;">Bybit 买一/卖一: ${formatNumber(point.bybitBid1, 8)} / ${formatNumber(point.bybitAsk1, 8)}</div>`,
          `<div style="color:#94a3b8;">标的: ${symbol}</div>`,
        ].join('');
      },
    },
    xAxis: {
      type: 'category',
      data: xAxisData,
      boundaryGap: false,
      axisLine: { lineStyle: { color: 'rgba(148,163,184,0.24)' } },
      axisLabel: {
        color: '#94a3b8',
        formatter(value) {
          const date = new Date(value);
          return date.toLocaleTimeString('zh-CN', {
            hour12: false,
            hour: '2-digit',
            minute: '2-digit',
          });
        },
      },
    },
    yAxis: {
      type: 'value',
      scale: true,
      axisLine: { show: false },
      axisLabel: {
        color: '#94a3b8',
        formatter(value) {
          return `${value}%`;
        },
      },
      splitLine: { lineStyle: { color: 'rgba(148,163,184,0.08)' } },
    },
    series: [
      {
        name: '开仓价差',
        type: 'line',
        smooth: false,
        showSymbol: false,
        connectNulls: false,
        lineStyle: { width: 2, color: '#22c55e' },
        itemStyle: { color: '#22c55e' },
        data: openSeries,
      },
      {
        name: '关仓价差',
        type: 'line',
        smooth: false,
        showSymbol: false,
        connectNulls: false,
        lineStyle: { width: 2, color: '#f59e0b' },
        itemStyle: { color: '#f59e0b' },
        data: closeSeries,
      },
    ],
    dataZoom: [
      {
        type: 'inside',
        start: 0,
        end: 100,
      },
      {
        type: 'slider',
        bottom: 8,
        height: 18,
        borderColor: 'rgba(148,163,184,0.12)',
        backgroundColor: 'rgba(15,23,42,0.84)',
        fillerColor: 'rgba(59,130,246,0.18)',
      },
    ],
    toolbox: {
      right: 8,
      feature: {
        restore: {},
        saveAsImage: {},
      },
      iconStyle: {
        borderColor: '#cbd5e1',
      },
    },
  });
}

async function loadConfig() {
  const config = await fetchJson('/api/config');
  elements.sampleInterval.textContent = `${config.sampleIntervalMs / 1000} 秒`;
  elements.symbolBadge.textContent = config.symbol;
}

async function refreshDashboard() {
  const rangeHours = controls.rangeHours.value;
  const stepSeconds = controls.stepSeconds.value;
  const [latest, history] = await Promise.all([
    fetchJson('/api/latest'),
    fetchJson(`/api/history?rangeHours=${rangeHours}&stepSeconds=${stepSeconds}`),
  ]);

  renderLatest(latest);
  renderChart(history.points, history.symbol);
}

controls.refreshButton.addEventListener('click', () => {
  refreshDashboard().catch((error) => {
    console.error(error);
    setStatus(elements.serverStatus, '刷新失败', 'disconnected');
  });
});

controls.rangeHours.addEventListener('change', () => {
  refreshDashboard().catch(console.error);
});

controls.stepSeconds.addEventListener('change', () => {
  refreshDashboard().catch(console.error);
});

window.addEventListener('resize', () => chart.resize());

(async () => {
  try {
    await loadConfig();
    await refreshDashboard();
    setInterval(() => {
      refreshDashboard().catch(console.error);
    }, 5000);
  } catch (error) {
    console.error(error);
    setStatus(elements.serverStatus, '启动失败', 'disconnected');
  }
})();
