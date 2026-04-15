import express from 'express';
import { execFile } from 'node:child_process';
import { config as loadEnv } from 'dotenv';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

loadEnv();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DATA_FILE = path.join(DATA_DIR, 'rave_spread_samples.jsonl');

const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 3000);
const SYMBOL = process.env.SYMBOL || 'RAVEUSDT';
const DISPLAY_SYMBOL = process.env.DISPLAY_SYMBOL || SYMBOL.replace(/USDT$/i, '');
const SAMPLE_INTERVAL_MS = Number(process.env.SAMPLE_INTERVAL_MS || 1000);
const STALE_THRESHOLD_MS = Number(process.env.STALE_THRESHOLD_MS || 3000);
const HISTORY_WINDOW_HOURS = Number(process.env.HISTORY_WINDOW_HOURS || 24);
const HISTORY_WINDOW_MS = HISTORY_WINDOW_HOURS * 60 * 60 * 1000;
const FILE_COMPACT_INTERVAL_MS = Number(process.env.FILE_COMPACT_INTERVAL_MS || 5 * 60 * 1000);
const DEFAULT_CHART_STEP_SECONDS = Number(process.env.DEFAULT_CHART_STEP_SECONDS || 5);
const NODE_FETCH_TIMEOUT_MS = Number(process.env.NODE_FETCH_TIMEOUT_MS || 4000);
const CURL_FETCH_TIMEOUT_MS = Number(process.env.CURL_FETCH_TIMEOUT_MS || 8000);
const CURL_COMMAND = process.env.CURL_COMMAND || 'curl';
const ENABLE_CURL_FALLBACK = process.env.ENABLE_CURL_FALLBACK !== 'false';
const INITIAL_TRANSPORT_MODE = process.env.TRANSPORT_MODE || 'auto';

const ASTER_BOOK_TICKER_WS = process.env.ASTER_BOOK_TICKER_WS || `wss://fstream5.asterdex.com/plain/ws/${SYMBOL.toLowerCase()}@bookTicker`;
const ASTER_REST_BOOK_TICKER = process.env.ASTER_REST_BOOK_TICKER || `https://www.asterdex.com/fapi/v1/ticker/bookTicker?symbol=${SYMBOL}`;
const BYBIT_PUBLIC_WS = process.env.BYBIT_PUBLIC_WS || 'wss://stream.bybit.com/v5/public/linear';
const BYBIT_REST_TICKER = process.env.BYBIT_REST_TICKER || `https://api.bybit.com/v5/market/tickers?category=linear&symbol=${SYMBOL}`;

const state = {
  quotes: {
    aster: emptyQuote('aster'),
    bybit: emptyQuote('bybit'),
  },
  samples: [],
  latestSample: null,
  sockets: {
    aster: null,
    bybit: null,
  },
  reconnectTimers: {
    aster: null,
    bybit: null,
  },
  restInFlight: {
    aster: false,
    bybit: false,
  },
  transport: {
    mode: INITIAL_TRANSPORT_MODE,
    lastFallbackReason: null,
    lastSuccessVia: null,
  },
};

let writeQueue = Promise.resolve();

function emptyQuote(exchange) {
  return {
    exchange,
    symbol: SYMBOL,
    bid1Price: null,
    bid1Size: null,
    ask1Price: null,
    ask1Size: null,
    exchangeTs: null,
    localTs: null,
    source: 'none',
    status: 'disconnected',
    lastError: null,
  };
}

function toNumber(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function round(value, digits = 8) {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return null;
  }

  return Number(value.toFixed(digits));
}

function toPercent(numerator, denominator, digits = 6) {
  if (
    numerator === null
    || numerator === undefined
    || denominator === null
    || denominator === undefined
    || denominator === 0
  ) {
    return null;
  }

  return round((numerator / denominator) * 100, digits);
}

function nowIso(ts = Date.now()) {
  return new Date(ts).toISOString();
}

function isFresh(quote, currentTs = Date.now()) {
  return Boolean(quote.localTs) && currentTs - quote.localTs <= STALE_THRESHOLD_MS;
}

function setQuote(exchange, patch) {
  const next = {
    ...state.quotes[exchange],
    ...patch,
    exchange,
    symbol: SYMBOL,
    status: patch.status || 'connected',
    lastError: null,
  };

  state.quotes[exchange] = next;
}

function setTransportMode(mode, reason = null) {
  state.transport.mode = mode;
  state.transport.lastSuccessVia = mode;
  if (reason) {
    state.transport.lastFallbackReason = reason;
  }
}

async function ensureDataFile() {
  await fs.mkdir(DATA_DIR, { recursive: true });

  try {
    await fs.access(DATA_FILE);
  } catch {
    await fs.writeFile(DATA_FILE, '', 'utf8');
  }
}

async function loadSamples() {
  await ensureDataFile();

  const content = await fs.readFile(DATA_FILE, 'utf8');
  if (!content.trim()) {
    state.samples = [];
    return;
  }

  const cutoff = Date.now() - HISTORY_WINDOW_MS;
  state.samples = content
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .filter((sample) => Number(sample.ts) >= cutoff)
    .sort((a, b) => a.ts - b.ts);

  state.latestSample = state.samples.at(-1) || null;
}

function pruneSamples() {
  const cutoff = Date.now() - HISTORY_WINDOW_MS;
  state.samples = state.samples.filter((sample) => sample.ts >= cutoff);
  state.latestSample = state.samples.at(-1) || state.latestSample;
}

function appendSampleToFile(sample) {
  const line = `${JSON.stringify(sample)}\n`;
  writeQueue = writeQueue
    .then(() => fs.appendFile(DATA_FILE, line, 'utf8'))
    .catch((error) => {
      console.error('Failed to append sample:', error);
    });

  return writeQueue;
}

async function compactDataFile() {
  pruneSamples();
  const content = state.samples.map((sample) => JSON.stringify(sample)).join('\n');
  const output = content ? `${content}\n` : '';
  await fs.writeFile(DATA_FILE, output, 'utf8');
}

function computeSample(ts = Date.now()) {
  const aster = state.quotes.aster;
  const bybit = state.quotes.bybit;
  const asterFresh = isFresh(aster, ts);
  const bybitFresh = isFresh(bybit, ts);

  const sample = {
    ts,
    isoTime: nowIso(ts),
    symbol: SYMBOL,
    asterBid1: aster.bid1Price,
    asterAsk1: aster.ask1Price,
    bybitBid1: bybit.bid1Price,
    bybitAsk1: bybit.ask1Price,
    openSpread: null,
    closeSpread: null,
    openSpreadPct: null,
    closeSpreadPct: null,
    isValid: false,
    staleReason: null,
  };

  if (!asterFresh || !bybitFresh) {
    sample.staleReason = !asterFresh && !bybitFresh
      ? 'aster_and_bybit_stale'
      : !asterFresh
        ? 'aster_stale'
        : 'bybit_stale';

    return sample;
  }

  if ([aster.ask1Price, aster.bid1Price, bybit.ask1Price, bybit.bid1Price].some((price) => price === null)) {
    sample.staleReason = 'missing_quote';
    return sample;
  }

  sample.openSpread = round(bybit.bid1Price - aster.ask1Price, 8);
  sample.closeSpread = round(aster.bid1Price - bybit.ask1Price, 8);
  sample.openSpreadPct = toPercent(sample.openSpread, aster.ask1Price);
  sample.closeSpreadPct = toPercent(sample.closeSpread, bybit.ask1Price);
  sample.isValid = true;
  return sample;
}

async function captureSample() {
  const sample = computeSample(Date.now());
  state.samples.push(sample);
  state.latestSample = sample;
  pruneSamples();
  await appendSampleToFile(sample);
}

function aggregateSamples(samples, stepSeconds) {
  const bucketSizeMs = Math.max(1, stepSeconds) * 1000;
  const buckets = new Map();

  for (const sample of samples) {
    const bucketTs = Math.floor(sample.ts / bucketSizeMs) * bucketSizeMs;
    const existing = buckets.get(bucketTs) || {
      ts: bucketTs,
      isoTime: nowIso(bucketTs),
      count: 0,
      validCount: 0,
      openSpreadSum: 0,
      closeSpreadSum: 0,
      openSpreadPctSum: 0,
      closeSpreadPctSum: 0,
      last: sample,
    };

    existing.count += 1;
    existing.last = sample;

    if (sample.isValid) {
      existing.validCount += 1;
      existing.openSpreadSum += sample.openSpread;
      existing.closeSpreadSum += sample.closeSpread;
      existing.openSpreadPctSum += sample.openSpreadPct;
      existing.closeSpreadPctSum += sample.closeSpreadPct;
    }

    buckets.set(bucketTs, existing);
  }

  return Array.from(buckets.values())
    .sort((a, b) => a.ts - b.ts)
    .map((bucket) => ({
      ts: bucket.ts,
      isoTime: bucket.isoTime,
      openSpread: bucket.validCount ? round(bucket.openSpreadSum / bucket.validCount, 8) : null,
      closeSpread: bucket.validCount ? round(bucket.closeSpreadSum / bucket.validCount, 8) : null,
      openSpreadPct: bucket.validCount ? round(bucket.openSpreadPctSum / bucket.validCount, 6) : null,
      closeSpreadPct: bucket.validCount ? round(bucket.closeSpreadPctSum / bucket.validCount, 6) : null,
      isValid: bucket.validCount > 0,
      asterBid1: bucket.last.asterBid1,
      asterAsk1: bucket.last.asterAsk1,
      bybitBid1: bucket.last.bybitBid1,
      bybitAsk1: bucket.last.bybitAsk1,
      sampleCount: bucket.count,
      validCount: bucket.validCount,
    }));
}

async function fetchJsonViaNode(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort(new Error(`Timeout after ${NODE_FETCH_TIMEOUT_MS}ms`));
  }, NODE_FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'project-rave-spread-monitor/0.1.0',
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} for ${url}`);
    }

    return response.json();
  } finally {
    clearTimeout(timeout);
  }
}

function fetchJsonViaCurl(url) {
  return new Promise((resolve, reject) => {
    execFile(
      CURL_COMMAND,
      [
        '--location',
        '--silent',
        '--show-error',
        '--fail',
        '--max-time',
        String(Math.ceil(CURL_FETCH_TIMEOUT_MS / 1000)),
        url,
      ],
      {
        timeout: CURL_FETCH_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr?.trim() || error.message));
          return;
        }

        const output = stdout.trim();
        if (!output) {
          reject(new Error(`Empty curl response for ${url}`));
          return;
        }

        try {
          resolve(JSON.parse(output));
        } catch (parseError) {
          reject(new Error(`curl JSON parse failed: ${parseError.message}`));
        }
      },
    );
  });
}

async function fetchJson(url) {
  if (state.transport.mode === 'curl') {
    const json = await fetchJsonViaCurl(url);
    setTransportMode('curl', state.transport.lastFallbackReason);
    return json;
  }

  try {
    const json = await fetchJsonViaNode(url);
    setTransportMode('node');
    return json;
  } catch (nodeError) {
    if (!ENABLE_CURL_FALLBACK || state.transport.mode === 'node') {
      throw nodeError;
    }

    const json = await fetchJsonViaCurl(url);
    setTransportMode('curl', nodeError.message);
    return json;
  }
}

async function refreshAsterViaRest(reason = 'stale') {
  if (state.restInFlight.aster) {
    return;
  }

  state.restInFlight.aster = true;
  try {
    const data = await fetchJson(ASTER_REST_BOOK_TICKER);
    setQuote('aster', {
      bid1Price: toNumber(data.bidPrice),
      bid1Size: toNumber(data.bidQty),
      ask1Price: toNumber(data.askPrice),
      ask1Size: toNumber(data.askQty),
      exchangeTs: toNumber(data.time),
      localTs: Date.now(),
      source: `rest:${reason}`,
      status: 'degraded',
    });
  } catch (error) {
    state.quotes.aster = {
      ...state.quotes.aster,
      lastError: error.message,
      status: 'degraded',
    };
  } finally {
    state.restInFlight.aster = false;
  }
}

async function refreshBybitViaRest(reason = 'stale') {
  if (state.restInFlight.bybit) {
    return;
  }

  state.restInFlight.bybit = true;
  try {
    const data = await fetchJson(BYBIT_REST_TICKER);
    const ticker = data?.result?.list?.[0];
    if (!ticker) {
      throw new Error('Bybit REST ticker not found');
    }

    setQuote('bybit', {
      bid1Price: toNumber(ticker.bid1Price),
      bid1Size: toNumber(ticker.bid1Size),
      ask1Price: toNumber(ticker.ask1Price),
      ask1Size: toNumber(ticker.ask1Size),
      exchangeTs: null,
      localTs: Date.now(),
      source: `rest:${reason}`,
      status: 'degraded',
    });
  } catch (error) {
    state.quotes.bybit = {
      ...state.quotes.bybit,
      lastError: error.message,
      status: 'degraded',
    };
  } finally {
    state.restInFlight.bybit = false;
  }
}

function connectAsterSocket() {
  if (state.sockets.aster && state.sockets.aster.readyState === WebSocket.OPEN) {
    return;
  }

  const socket = new WebSocket(ASTER_BOOK_TICKER_WS);
  state.sockets.aster = socket;
  state.quotes.aster.status = 'connecting';

  socket.on('open', () => {
    state.quotes.aster = {
      ...state.quotes.aster,
      status: 'connected',
      lastError: null,
    };
  });

  socket.on('message', (raw) => {
    try {
      const data = JSON.parse(raw.toString());
      setQuote('aster', {
        bid1Price: toNumber(data.b),
        bid1Size: toNumber(data.B),
        ask1Price: toNumber(data.a),
        ask1Size: toNumber(data.A),
        exchangeTs: toNumber(data.E || data.T),
        localTs: Date.now(),
        source: 'ws',
      });
    } catch (error) {
      state.quotes.aster = {
        ...state.quotes.aster,
        lastError: `Parse error: ${error.message}`,
      };
    }
  });

  socket.on('close', () => {
    state.quotes.aster = {
      ...state.quotes.aster,
      status: 'disconnected',
    };
    scheduleReconnect('aster', connectAsterSocket);
  });

  socket.on('error', (error) => {
    state.quotes.aster = {
      ...state.quotes.aster,
      lastError: error.message,
      status: 'degraded',
    };
  });
}

function connectBybitSocket() {
  if (state.sockets.bybit && state.sockets.bybit.readyState === WebSocket.OPEN) {
    return;
  }

  const socket = new WebSocket(BYBIT_PUBLIC_WS);
  state.sockets.bybit = socket;
  state.quotes.bybit.status = 'connecting';

  socket.on('open', () => {
    socket.send(JSON.stringify({
      op: 'subscribe',
      args: [`tickers.${SYMBOL}`],
    }));

    state.quotes.bybit = {
      ...state.quotes.bybit,
      status: 'connected',
      lastError: null,
    };
  });

  socket.on('message', (raw) => {
    try {
      const message = JSON.parse(raw.toString());

      if (message.op === 'pong' || message.success === true) {
        return;
      }

      if (message.topic === `tickers.${SYMBOL}` && message.data) {
        setQuote('bybit', {
          bid1Price: toNumber(message.data.bid1Price),
          bid1Size: toNumber(message.data.bid1Size),
          ask1Price: toNumber(message.data.ask1Price),
          ask1Size: toNumber(message.data.ask1Size),
          exchangeTs: toNumber(message.ts),
          localTs: Date.now(),
          source: 'ws',
        });
      }
    } catch (error) {
      state.quotes.bybit = {
        ...state.quotes.bybit,
        lastError: `Parse error: ${error.message}`,
      };
    }
  });

  socket.on('close', () => {
    state.quotes.bybit = {
      ...state.quotes.bybit,
      status: 'disconnected',
    };
    scheduleReconnect('bybit', connectBybitSocket);
  });

  socket.on('error', (error) => {
    state.quotes.bybit = {
      ...state.quotes.bybit,
      lastError: error.message,
      status: 'degraded',
    };
  });

  const pingInterval = setInterval(() => {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ op: 'ping' }));
      return;
    }

    clearInterval(pingInterval);
  }, 20_000);
}

function scheduleReconnect(exchange, connectFn) {
  clearTimeout(state.reconnectTimers[exchange]);
  state.reconnectTimers[exchange] = setTimeout(() => {
    connectFn();
  }, 3_000);
}

async function recoverIfStale() {
  const currentTs = Date.now();
  const shouldRefreshAster = state.transport.mode === 'curl' || !isFresh(state.quotes.aster, currentTs);
  const shouldRefreshBybit = state.transport.mode === 'curl' || !isFresh(state.quotes.bybit, currentTs);
  const tasks = [];

  if (shouldRefreshAster) {
    tasks.push(refreshAsterViaRest('stale'));
  }

  if (shouldRefreshBybit) {
    tasks.push(refreshBybitViaRest('stale'));
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}

function buildHealth() {
  const currentTs = Date.now();
  return {
    symbol: SYMBOL,
    displaySymbol: DISPLAY_SYMBOL,
    serverTime: nowIso(currentTs),
    sampleIntervalMs: SAMPLE_INTERVAL_MS,
    staleThresholdMs: STALE_THRESHOLD_MS,
    transport: {
      ...state.transport,
    },
    quotes: {
      aster: {
        ...state.quotes.aster,
        isFresh: isFresh(state.quotes.aster, currentTs),
      },
      bybit: {
        ...state.quotes.bybit,
        isFresh: isFresh(state.quotes.bybit, currentTs),
      },
    },
    samplesStored: state.samples.length,
    latestSampleTs: state.latestSample?.isoTime || null,
  };
}

function startBackgroundJobs() {
  connectAsterSocket();
  connectBybitSocket();

  recoverIfStale().catch((error) => {
    console.error('Initial quote recovery failed:', error);
  });

  setInterval(() => {
    captureSample().catch((error) => {
      console.error('Capture sample failed:', error);
    });
  }, SAMPLE_INTERVAL_MS);

  setInterval(() => {
    recoverIfStale().catch((error) => {
      console.error('Recover stale quotes failed:', error);
    });
  }, 1_000);

  setInterval(() => {
    compactDataFile().catch((error) => {
      console.error('Compact data file failed:', error);
    });
  }, FILE_COMPACT_INTERVAL_MS);
}

function createApp() {
  const app = express();
  app.use(express.json());
  app.use(express.static(PUBLIC_DIR));

  app.get('/api/config', (_request, response) => {
    response.json({
      symbol: SYMBOL,
      displaySymbol: DISPLAY_SYMBOL,
      formula: {
        open: 'Bybit bid1 - Aster ask1',
        close: 'Aster bid1 - Bybit ask1',
        openPct: '(Bybit bid1 - Aster ask1) / Aster ask1 * 100%',
        closePct: '(Aster bid1 - Bybit ask1) / Bybit ask1 * 100%',
      },
      sampleIntervalMs: SAMPLE_INTERVAL_MS,
      staleThresholdMs: STALE_THRESHOLD_MS,
      host: HOST,
      curlFallbackEnabled: ENABLE_CURL_FALLBACK,
      historyWindowHours: HISTORY_WINDOW_HOURS,
      chartDefaultStepSeconds: DEFAULT_CHART_STEP_SECONDS,
    });
  });

  app.get('/api/latest', (_request, response) => {
    response.json({
      sample: state.latestSample,
      health: buildHealth(),
    });
  });

  app.get('/api/history', (request, response) => {
    const rangeHours = Math.min(24, Math.max(1, Number(request.query.rangeHours || 24)));
    const stepSeconds = Math.min(60, Math.max(1, Number(request.query.stepSeconds || DEFAULT_CHART_STEP_SECONDS)));
    const cutoff = Date.now() - rangeHours * 60 * 60 * 1000;
    const samples = state.samples.filter((sample) => sample.ts >= cutoff);
    const aggregated = aggregateSamples(samples, stepSeconds);

    response.json({
      symbol: SYMBOL,
      rangeHours,
      stepSeconds,
      points: aggregated,
      count: aggregated.length,
    });
  });

  app.get('/api/health', (_request, response) => {
    response.json(buildHealth());
  });

  app.get('*', (_request, response) => {
    response.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  return app;
}

async function bootstrap() {
  await loadSamples();
  const app = createApp();
  startBackgroundJobs();

  app.listen(PORT, HOST, () => {
    console.log(`RAVE spread monitor running at http://${HOST}:${PORT}`);
  });
}

bootstrap().catch((error) => {
  console.error('Failed to bootstrap application:', error);
  process.exit(1);
});
