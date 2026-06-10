import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { appendJsonLine, ensureDir, isoDate, readJson, writeJson } from '../orchestrator/lib/fs_utils.mjs';
import { fetchNewsSnapshot } from '../orchestrator/lib/news_monitor.mjs';
import { getSessionName, nextSessionBoundary } from '../orchestrator/lib/session_utils.mjs';

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    if (process.platform !== 'win32') {
      return false;
    }

    try {
      const result = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
        windowsHide: true,
        encoding: 'utf8',
      });
      const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
      return !/No tasks are running|沒有執行中的工作|INFO:/i.test(output) && output.includes(`"${pid}"`);
    } catch {
      return false;
    }
  }
}

function readLockFile(lockPath) {
  try {
    return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  } catch {
    return null;
  }
}

export function releaseSingleInstanceLock(lockPath, token) {
  if (!token || token.pid !== process.pid || !fs.existsSync(lockPath)) return;
  const current = readLockFile(lockPath);
  if (current?.pid === process.pid) {
    fs.unlinkSync(lockPath);
  }
}

export function acquireSingleInstanceLock(lockPath) {
  ensureDir(path.dirname(lockPath));

  if (fs.existsSync(lockPath)) {
    const existing = readLockFile(lockPath);
    if (existing?.pid && isProcessAlive(existing.pid) && existing.pid !== process.pid) {
      const error = new Error(`control_manager_already_running:${existing.pid}`);
      error.code = 'CONTROL_MANAGER_ALREADY_RUNNING';
      error.lockOwnerPid = existing.pid;
      throw error;
    }
    fs.rmSync(lockPath, { force: true });
  }

  const token = {
    pid: process.pid,
    acquired_at: new Date().toISOString(),
    command: process.argv.join(' '),
  };

  try {
    fs.writeFileSync(lockPath, JSON.stringify(token, null, 2), { flag: 'wx' });
    return token;
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      const existing = readLockFile(lockPath);
      const conflict = new Error(`control_manager_already_running:${existing?.pid ?? 'unknown'}`);
      conflict.code = 'CONTROL_MANAGER_ALREADY_RUNNING';
      conflict.lockOwnerPid = existing?.pid ?? null;
      throw conflict;
    }
    throw error;
  }
}

function buildDefaultStatus(config) {
  return {
    status: 'running',
    started_at: new Date().toISOString(),
    current_time: new Date().toISOString(),
    current_session: getSessionName(new Date(), config.system.sessions),
    next_session: null,
    active_task: null,
    last_task_result: null,
    session_runs: {},
    news_monitor: {
      last_checked_at: null,
      urgent: false,
      urgency_score: 0,
      last_snapshot_path: null,
      last_emergency_at: null,
    },
    managed_services: {
      broker: {
        enabled: true,
        status: 'starting',
        pid: null,
      },
    },
  };
}

function mergeStatus(current, patch) {
  return {
    ...current,
    ...patch,
    news_monitor: {
      ...(current.news_monitor ?? {}),
      ...(patch.news_monitor ?? {}),
    },
    managed_services: {
      ...(current.managed_services ?? {}),
      ...(patch.managed_services ?? {}),
    },
  };
}

function shouldRunHourlyNews(systemStatus, now, intervalMinutes) {
  const lastCheckedAt = systemStatus.news_monitor?.last_checked_at;
  if (!lastCheckedAt) return true;
  const elapsedMs = now.getTime() - new Date(lastCheckedAt).getTime();
  return elapsedMs >= intervalMinutes * 60 * 1000;
}

function shouldRunSession(systemStatus, runDate, session) {
  return !systemStatus.session_runs?.[runDate]?.[session];
}

async function waitForBrokerReady(url, attempts = 20, delayMs = 500) {
  for (let index = 0; index < attempts; index += 1) {
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) {
        return true;
      }
    } catch {
      // keep retrying
    }
    await new Promise(resolve => setTimeout(resolve, delayMs));
  }
  return false;
}

async function runChildProcess({ command, args, cwd, env, outputPath }) {
  ensureDir(path.dirname(outputPath));
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stream = fs.createWriteStream(outputPath, { flags: 'a' });
    child.stdout.on('data', chunk => stream.write(chunk));
    child.stderr.on('data', chunk => stream.write(chunk));
    child.on('error', error => {
      stream.end();
      reject(error);
    });
    child.on('exit', code => {
      stream.end();
      resolve({ code });
    });
  });
}

export async function createControlManager({ rootDir }) {
  const config = readJson(path.join(rootDir, 'config', 'defaults.json'));
  const stateDir = path.join(rootDir, 'state');
  const systemStatusPath = path.join(stateDir, 'system_status.json');
  const newsMonitorPath = path.join(stateDir, 'news_monitor.json');
  const systemEventsPath = path.join(stateDir, 'system_events.jsonl');
  const controlLockPath = path.join(stateDir, 'control_manager.lock');
  const runtimeDir = path.join(stateDir, 'broker_runtime');
  const brokerLogPath = path.join(runtimeDir, 'managed_broker.log');
  const lockToken = acquireSingleInstanceLock(controlLockPath);

  ensureDir(runtimeDir);
  if (!fs.existsSync(newsMonitorPath)) {
    writeJson(newsMonitorPath, {
      last_checked_at: null,
      urgent: false,
      urgency_score: 0,
      top_articles: [],
      summary: '',
      feed_errors: [],
    });
  }

  let systemStatus = mergeStatus(
    buildDefaultStatus(config),
    readJson(systemStatusPath, {}),
  );
  let brokerProcess = null;
  let tickTimer = null;
  let tickInFlight = false;
  let activeTaskPromise = null;
  let newsPromise = null;

  function persistStatus(patch = {}) {
    const nextSession = nextSessionBoundary(new Date(), config.system.sessions);
    systemStatus = mergeStatus(systemStatus, {
      current_time: new Date().toISOString(),
      current_session: getSessionName(new Date(), config.system.sessions),
      next_session: nextSession ? {
        name: nextSession.name,
        at: nextSession.at.toISOString(),
      } : null,
      ...patch,
    });
    writeJson(systemStatusPath, systemStatus);
  }

  function logSystemEvent(stage, payload = {}) {
    appendJsonLine(systemEventsPath, {
      timestamp: new Date().toISOString(),
      stage,
      ...payload,
    });
  }

  logSystemEvent('control_manager_lock_acquired', {
    pid: lockToken.pid,
    lock_path: controlLockPath,
  });

  async function startManagedBroker() {
    if (process.env.MANAGED_BROKER === '0') {
      persistStatus({
        managed_services: {
          broker: {
            enabled: false,
            status: 'external',
            pid: null,
          },
        },
      });
      return;
    }
    if (brokerProcess && !brokerProcess.killed) return;

    const pythonPath = process.env.PYTHON || 'python';
    brokerProcess = spawn(pythonPath, ['-m', 'broker_service.app'], {
      cwd: rootDir,
      env: {
        ...process.env,
        PYTHONPATH: process.env.PYTHONPATH
          ? `${rootDir}${path.delimiter}${process.env.PYTHONPATH}`
          : rootDir,
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stream = fs.createWriteStream(brokerLogPath, { flags: 'a' });
    brokerProcess.stdout.on('data', chunk => stream.write(chunk));
    brokerProcess.stderr.on('data', chunk => stream.write(chunk));
    brokerProcess.on('exit', code => {
      stream.write(`\n[managed broker exited] code=${code}\n`);
      stream.end();
      persistStatus({
        managed_services: {
          broker: {
            enabled: true,
            status: 'stopped',
            pid: null,
            exit_code: code,
          },
        },
      });
      logSystemEvent('broker_service_exited', { exit_code: code });
    });

    persistStatus({
      managed_services: {
        broker: {
          enabled: true,
          status: 'running',
          pid: brokerProcess.pid,
        },
      },
    });
    await waitForBrokerReady(process.env.BROKER_URL || 'http://127.0.0.1:8765');
    logSystemEvent('broker_service_started', { pid: brokerProcess.pid });
  }

  async function runManagedTask(taskName, args, meta = {}) {
    const date = isoDate(new Date());
    const logPath = path.join(runtimeDir, `${taskName}_${Date.now()}.log`);
    persistStatus({
      active_task: {
        name: taskName,
        started_at: new Date().toISOString(),
        log_path: logPath,
        ...meta,
      },
    });
    logSystemEvent('task_started', { task: taskName, log_path: logPath, ...meta });

    try {
      const result = await runChildProcess({
        command: 'node',
        args,
        cwd: rootDir,
        env: process.env,
        outputPath: logPath,
      });

      const nextRuns = {
        ...(systemStatus.session_runs ?? {}),
        [date]: {
          ...(systemStatus.session_runs?.[date] ?? {}),
          ...(meta.session ? { [meta.session]: new Date().toISOString() } : {}),
        },
      };

      persistStatus({
        active_task: null,
        last_task_result: {
          name: taskName,
          finished_at: new Date().toISOString(),
          exit_code: result.code,
          log_path: logPath,
          ...meta,
        },
        session_runs: nextRuns,
      });
      logSystemEvent('task_completed', { task: taskName, exit_code: result.code, log_path: logPath, ...meta });
    } catch (error) {
      persistStatus({
        active_task: null,
        last_task_result: {
          name: taskName,
          finished_at: new Date().toISOString(),
          error: error instanceof Error ? error.message : String(error),
          log_path: logPath,
          ...meta,
        },
      });
      logSystemEvent('task_failed', {
        task: taskName,
        error: error instanceof Error ? error.message : String(error),
        log_path: logPath,
        ...meta,
      });
    }
  }

  async function runNewsCheck(trigger = 'hourly') {
    if (newsPromise) return newsPromise;
    newsPromise = (async () => {
      const { snapshot, snapshotPath } = await fetchNewsSnapshot({ rootDir, config, now: new Date() });
      persistStatus({
        news_monitor: {
          last_checked_at: snapshot.checked_at,
          urgent: snapshot.urgent,
          urgency_score: snapshot.urgency_score,
          last_snapshot_path: snapshotPath,
        },
      });
      logSystemEvent('news_check_completed', {
        trigger,
        urgent: snapshot.urgent,
        urgency_score: snapshot.urgency_score,
        snapshot_path: snapshotPath,
      });

      const cooldownMinutes = Number(config.system.emergencyCooldownMinutes ?? 120);
      const lastEmergencyAt = systemStatus.news_monitor?.last_emergency_at;
      const cooldownExpired = !lastEmergencyAt
        || (new Date().getTime() - new Date(lastEmergencyAt).getTime()) >= cooldownMinutes * 60 * 1000;

      if (snapshot.urgent && cooldownExpired && !activeTaskPromise) {
        persistStatus({
          news_monitor: {
            last_emergency_at: new Date().toISOString(),
          },
        });
        activeTaskPromise = runManagedTask('emergency', [
          'orchestrator/run_emergency_cycle.mjs',
          '--date', isoDate(new Date()),
          '--agent-mode', config.system.managedAgentMode ?? config.defaultAgentMode,
          '--news-file', snapshotPath,
        ], {
          trigger: 'urgent_news',
        }).finally(() => {
          activeTaskPromise = null;
        });
      }
    })().finally(() => {
      newsPromise = null;
    });
    return newsPromise;
  }

  async function maybeRunSessionTask(now = new Date()) {
    const runDate = isoDate(now);
    const session = getSessionName(now, config.system.sessions);
    if (!shouldRunSession(systemStatus, runDate, session) || activeTaskPromise) {
      return;
    }

    if (session === 'morning') {
      activeTaskPromise = runManagedTask('morning_trade', [
        'orchestrator/run_daily_cycle.mjs',
        '--date', runDate,
        '--agent-mode', config.system.managedAgentMode ?? config.defaultAgentMode,
      ], { session }).finally(() => {
        activeTaskPromise = null;
      });
      return;
    }

    activeTaskPromise = runManagedTask(`${session}_analysis`, [
      'orchestrator/run_analysis_cycle.mjs',
      '--date', runDate,
      '--session', session,
      '--agent-mode', config.system.managedAgentMode ?? config.defaultAgentMode,
    ], { session }).finally(() => {
      activeTaskPromise = null;
    });
  }

  async function tick() {
    if (tickInFlight) return;
    tickInFlight = true;
    try {
      persistStatus();
      await startManagedBroker();
      const now = new Date();
      if (shouldRunHourlyNews(systemStatus, now, Number(config.system.newsCheckIntervalMinutes ?? 60))) {
        await runNewsCheck('interval');
      }
      await maybeRunSessionTask(now);
    } finally {
      tickInFlight = false;
    }
  }

  persistStatus();
  await startManagedBroker();
  await tick();
  tickTimer = setInterval(() => {
    tick().catch(error => {
      logSystemEvent('tick_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }, Number(config.system.tickIntervalSeconds ?? 30) * 1000);

  return {
    getPublicState() {
      return {
        system_status: readJson(systemStatusPath, systemStatus),
        news_monitor: readJson(newsMonitorPath, {}),
        system_events: fs.existsSync(systemEventsPath)
          ? fs.readFileSync(systemEventsPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).slice(-50).map(line => {
            try {
              return JSON.parse(line);
            } catch {
              return { raw: line };
            }
          })
          : [],
      };
    },
    async shutdown() {
      if (tickTimer) clearInterval(tickTimer);
      if (brokerProcess && !brokerProcess.killed) {
        brokerProcess.kill();
      }
      persistStatus({ status: 'stopped' });
      logSystemEvent('control_manager_lock_released', {
        pid: process.pid,
        lock_path: controlLockPath,
      });
      releaseSingleInstanceLock(controlLockPath, lockToken);
    },
  };
}
