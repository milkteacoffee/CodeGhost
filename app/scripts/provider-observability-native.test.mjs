import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

async function seedFixture(evaluate) {
  return evaluate(`(() => {
    const date = new Date();
    const day = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
    const config = JSON.parse(localStorage.getItem('codeghost.provider-config.v1') || '{"providers":{}}');
    config.providers.deepseek = { ...config.providers.deepseek, enabled: true, displayName: 'D3 本地演示主站', models: ['alpha', 'idle'], balance: 12.5, failureCount: 0 };
    config.providers.qwen = { ...config.providers.qwen, enabled: true, displayName: 'D3 本地演示备站', models: ['beta'], balance: 0, failureCount: 1 };
    const fresh = { status: 'closed', consecutiveFailures: 0, cooldownMs: 30000, latencyP50: 0, samples: [] };
    const health = { deepseek: fresh, 'deepseek::alpha': { ...fresh, latencyP50: 800, samples: [400, 800, 1200] },
      qwen: { ...fresh, status: 'open', openUntil: Date.now() + 300000, lastError: { kind: 'quota', code: 402 } },
      'qwen::beta': { ...fresh, latencyP50: 1200, samples: [1200] } };
    const stats = [{ providerId: 'deepseek', model: 'alpha', day, requests: 4, failures: 1, switchedAway: 1, switchedTo: 0, latencySum: 3200, latencySamples: 4 },
      { providerId: 'qwen', model: 'beta', day, requests: 3, failures: 0, switchedAway: 0, switchedTo: 1, latencySum: 3600, latencySamples: 3 }];
    const attempts = [{ providerId: 'deepseek', model: 'alpha', requests: 1, outcome: 'failed', kind: 'credentials', code: 401, durationMs: 120 },
      { providerId: 'qwen', model: 'beta', requests: 1, outcome: 'success', durationMs: 250 }];
    const trace = { requestedProviderId: 'deepseek', requestedModel: 'alpha', settledProviderId: 'qwen', settledModel: 'beta', switched: true,
      summary: 'D3 本地演示主站/alpha 失败 1 次（凭据失效 401） [120 ms] → D3 本地演示备站/beta 成功 [250 ms]', attempts };
    const values = { 'codeghost.provider-config.v1': config, 'codeghost.endpoint-health.v1': health,
      'codeghost.endpoint-stats.v1': stats, 'codeghost.failover-trace.v1': Array.from({ length: 50 }, (_, index) => ({ ...trace, at: new Date(Date.now() - index * 1000).toISOString() })) };
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, JSON.stringify(value));
    window.dispatchEvent(new CustomEvent('codeghost:provider-stats'));
    return stats;
  })()`);
}

async function verifyOverview({ evaluate, click, screenshot }) {
  await click('[aria-label="打开模型中心"]');
  await click('.mm-health-overview summary');
  await evaluate('document.querySelector(".mm-health-overview summary").focus()');
  const overview = await evaluate('document.querySelector(".mm-health-overview").textContent');
  for (const expected of ['D3 本地演示主站', 'D3 本地演示备站', '25.0%', '800 ms', '1200 ms', '冷却中', '未观测', '切出 1 / 切入 0']) {
    assert.ok(overview.includes(expected), `健康总览缺少 ${expected}`);
  }
  await screenshot('D3-health-overview');
  await click('.mm-routing-head');
  assert.equal(await evaluate('document.querySelectorAll(".mm-route-trace-time").length'), 50);
  assert.ok(await evaluate('document.querySelector(".mm-route-trace").textContent.includes("120 ms")'));
  await evaluate('document.querySelector(".mm-route-trace").scrollIntoView({block:"center"})');
  await screenshot('D3-trace-history');
  return { overview: { passed: true, providers: 2, fixture: true }, history: { passed: true, retained: 50, durationVisible: true } };
}

async function readRenderedDiagnostics(evaluate) {
  return evaluate(`(() => {
    const element = document.querySelector('.support-pane');
    const fiberKey = Object.keys(element).find(key => key.startsWith('__reactFiber$'));
    for (let fiber = element[fiberKey]; fiber; fiber = fiber.return) {
      for (const initial of [fiber.memoizedState, fiber.alternate?.memoizedState]) {
        for (let hook = initial; hook; hook = hook.next) {
          const value = hook.memoizedState;
          if (value?.schemaVersion === 2 && Array.isArray(value.checks) && value.endpointStats?.buckets) return value;
        }
      }
    }
    throw Error('没有找到界面实际生成的 D3 诊断报告');
  })()`);
}

async function verifyDiagnostics({ evaluate, click, screenshot, evidence }) {
  const reportPath = join(evidence, 'D3-native-support.json');
  assert.equal(existsSync(reportPath), false, '不覆盖既有验收报告');
  await click('[aria-label="关闭模型中心"]');
  await click('[aria-label="打开设置"]');
  await evaluate('[...document.querySelectorAll(".settings-tabs button")].find(button => button.textContent.trim() === "帮助与诊断").click()');
  await pause(300);
  await evaluate('[...document.querySelectorAll(".support-head-actions button")].find(button => button.textContent.trim() === "运行诊断").click()');
  let completed = false;
  for (let attempt = 0; attempt < 240 && !completed; attempt += 1) {
    completed = await evaluate('Boolean([...document.querySelectorAll(".support-head-actions button")].find(button => button.textContent.trim() === "导出报告" && !button.disabled))');
    if (!completed) await pause(250);
  }
  assert.ok(completed, '诊断必须在一分钟内完成');
  await screenshot('D3-diagnostics');
  const renderedReport = await readRenderedDiagnostics(evaluate);
  const invokeWritable = await evaluate('Object.getOwnPropertyDescriptor(window.__TAURI_INTERNALS__, "invoke").writable');
  await evaluate(`window.__TAURI_INTERNALS__.invoke('export_support_diagnostics', {
    path: ${JSON.stringify(reportPath)}, report: ${JSON.stringify(renderedReport)}
  })`);
  for (let attempt = 0; attempt < 80 && !existsSync(reportPath); attempt += 1) await pause(250);
  assert.ok(existsSync(reportPath), '原生导出必须落盘');
  const content = readFileSync(reportPath, 'utf8');
  const report = JSON.parse(content);
  assert.equal(report.schemaVersion, 2);
  assert.equal(report.endpointStats.buckets.length, 2);
  assert.equal(report.endpointStats.buckets.reduce((sum, row) => sum + row.requests, 0), 7);
  assert.ok(!/deepseek|qwen|alpha|beta|D3 本地演示|apiKey|accessToken/.test(content));
  assert.ok(Buffer.byteLength(content) < 256 * 1024);
  return { passed: true, buckets: 2, anonymized: true, invokeWritable,
    boundary: '读取界面实际生成的报告，调用真实原生导出命令；系统文件选择器未自动化，不覆盖受保护的 IPC。',
    checks: report.checks.map(check => ({ id: check.id, status: check.status })) };
}

async function verifyRestart({ evaluate, click, screenshot, stopNative, launchNative }, snapshot) {
  const stored = await evaluate('window.__TAURI_INTERNALS__.invoke("persistent_kv_get", {key:"codeghost.endpoint-stats.v1"})');
  assert.deepEqual(JSON.parse(stored), snapshot);
  await stopNative();
  await launchNative();
  const restored = await evaluate('window.__TAURI_INTERNALS__.invoke("persistent_kv_get", {key:"codeghost.endpoint-stats.v1"})');
  assert.deepEqual(JSON.parse(restored), snapshot);
  await click('[aria-label="打开模型中心"]');
  await click('.mm-health-overview summary');
  assert.ok(await evaluate('document.querySelector(".mm-health-overview").textContent.includes("25.0%")'));
  await screenshot('D3-restart');
  return { passed: true, buckets: 2 };
}

export async function runProviderObservabilityJourney(driver) {
  const result = { status: 'partial', boundary: '真实 EXE 界面、KV 重启与原生导出；统计数据为合成夹具，真实供应商计数另行验收。' };
  try {
    await driver.evaluate(`(() => {
      const input = document.querySelector('#chatInput');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await pause(300);
    const snapshot = await seedFixture(driver.evaluate);
    Object.assign(result, await verifyOverview(driver));
    result.diagnostics = await verifyDiagnostics(driver);
    result.restart = await verifyRestart(driver, snapshot);
    result.status = 'implemented';
    return result;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    writeFileSync(join(driver.evidence, 'D3-native-observability.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
  }
}
