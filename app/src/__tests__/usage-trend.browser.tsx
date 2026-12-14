import React from 'react';
import { createRoot } from 'react-dom/client';
import { UsageOverview } from '../components/UsageOverview';
import { SettingsNavigation } from '../components/SettingsNavigation';
import { IconSprite } from '../components/Icons';
import { endpointStatsDay } from '../api/providerStats';
import { USAGE_LEDGER_KEY, type UsageEntry } from '../api/usageLedger';
import { resolveAppearance, normalizeThemeMode } from '../api/appearance';
import '../design.css';

const now = new Date(2026, 10, 2, 12).getTime();
Date.now = () => now;
const query = new URLSearchParams(location.search);
const mode = query.get('mode');
const providers = ['openai', 'deepseek', 'qwen', 'anthropic', 'oneapi-fixture', 'unpriced-fixture', 'removed-fixture', 'backup-fixture'];
const entries: UsageEntry[] = [];
for (let offset = 0; offset < 35; offset++) {
  for (const [index, providerId] of providers.entries()) {
    if (offset % 9 === index) continue;
    const unpriced = providerId === 'unpriced-fixture' || (providerId === 'oneapi-fixture' && offset % 3 === 0);
    const requests = 2 + (offset * 3 + index * 2) % 11;
    const inputTokens = Math.round((3 + Math.sin(offset * 0.8 + index)) * (index + 1) * 15000);
    entries.push({ day: endpointStatsDay(new Date(2026, 10, 2 - offset, 12).getTime()), purpose: 'development',
      providerId, model: 'synthetic-model', requests, failures: 0, cancelledRequests: 0, inputTokens,
      outputTokens: Math.round(inputTokens * 0.12), cost: unpriced ? 0 : inputTokens * 0.000002,
      unpricedRequests: unpriced ? requests : 0, estimatedRequests: index === 1 ? 1 : 0, sessionIds: [] });
  }
}
entries.push({ ...entries[0], day: '2026-10-09', providerId: 'historical-fixture', inputTokens: 45000 });
const selected = mode === 'empty' ? [] : mode === 'unpriced' ? entries.filter(entry => entry.providerId === 'unpriced-fixture') : entries;
localStorage.setItem(USAGE_LEDGER_KEY, mode === 'broken' ? '{fixture-broken' : JSON.stringify({ entries: selected, expiredRequests: 0, omittedRequests: 0 }));
localStorage.setItem('codeghost.provider-config.v1', JSON.stringify({ providers: {
  'oneapi-fixture': { displayName: '公司中转站（合成）' },
  'unpriced-fixture': { displayName: '未定价供应商（合成）' },
  'backup-fixture': { displayName: '备用供应商（合成）' },
}, updatedAt: '2026-11-02T04:00:00.000Z' }));

const root = document.createElement('div');
root.id = 'app';
root.dataset.theme = normalizeThemeMode(query.get('theme'));
for (const [name, value] of Object.entries(resolveAppearance({ themeMode: normalizeThemeMode(query.get('theme')), themeColor: '#09090b', accentColor: '#3ec6ff' }))) root.style.setProperty(name, value);
document.body.appendChild(root);
createRoot(root).render(<><IconSprite /><div className="modal-mask"><div className="modal modal-settings" role="dialog" aria-modal="true" aria-label="设置">
  <div className="modal-head"><span className="modal-title">设置 · 合成用量浏览器验证</span></div>
  <div className="settings-layout"><SettingsNavigation selected="usage" advanced={false} onSelect={() => {}} onToggleAdvanced={() => {}} />
    <main className="settings-content"><div className="settings-page-heading"><h2>用量</h2><p>查看任务花费与预算，费用估算不替代供应商账单。</p></div>
      <UsageOverview /></main></div>
</div></div></>);
