import { createEmbeddedBrowserClient, emptyBrowserSnapshot, type BrowserAction, type BrowserBounds, type BrowserSnapshot } from './embeddedBrowser';

type Viewport = { visible: boolean; bounds?: BrowserBounds };
type Client = ReturnType<typeof createEmbeddedBrowserClient>;
export interface BrowserTab {
  id: string;
  snapshot: BrowserSnapshot;
  pinned: boolean;
  agent: boolean;
  working: boolean;
  busy: boolean;
  error: string;
  client: Client;
  opened: boolean;
  layoutFailures: number;
  timeout?: number;
}

export const MAX_TABS = 12;
const LOAD_TIMEOUT_MS = 30_000;
const LAYOUT_WARNING_THRESHOLD = 3;
const waiting = (page: BrowserSnapshot) => page.phase === 'creating' || page.phase === 'loading';

function makeTab(agent: boolean): BrowserTab {
  const id = (agent ? 'agent-' : '') + crypto.randomUUID();
  return { id, snapshot: emptyBrowserSnapshot(id), pinned: false, agent, working: false, busy: false,
    opened: false, layoutFailures: 0, error: '', client: createEmbeddedBrowserClient({ owner: () => id }) };
}

// A client, its timer and all in-flight callbacks belong to one immutable tab identity.
export class BrowserTabs {
  items = [makeTab(false)];
  selected = this.items[0];
  private changed = () => {};
  private viewport: () => Viewport = () => ({ visible: false });
  private pending = false;
  private dirty = false;

  subscribe(callback: () => void) {
    this.changed = callback;
    this.changed();
    return () => { this.changed = () => {}; this.destroy(); };
  }

  layout(viewport: () => Viewport) {
    this.viewport = viewport;
    void this.sync();
  }

  private live = (tab: BrowserTab) => this.items.includes(tab);
  private find = (id?: string) => this.items.find(tab => tab.id === id);

  private create(agent: boolean) {
    if (this.items.length >= MAX_TABS) {
      this.selected.error = '最多打开 12 个标签页，请先关闭一个。';
      this.changed();
      return;
    }
    const tab = makeTab(agent);
    this.items.push(tab);
    this.changed();
    return tab;
  }

  addTab = (url?: string) => {
    const tab = this.create(false);
    if (!tab) return;
    this.selectTab(tab.id);
    if (url) void this.run(tab, 'navigate', url);
  };

  selectTab = (id: string) => {
    const next = this.find(id);
    if (!next || next === this.selected) return;
    const previous = this.selected;
    this.selected = next;
    previous.layoutFailures = 0;
    if (previous.opened) void previous.client.send('layout', { visible: false }).catch(() => undefined);
    this.changed();
    void this.sync();
  };

  private dispose(tab: BrowserTab) {
    window.clearTimeout(tab.timeout);
    void tab.client.send('close').catch(() => undefined);
  }

  close = (id: string) => {
    const index = this.items.findIndex(tab => tab.id === id);
    if (index < 0) return;
    const [tab] = this.items.splice(index, 1);
    this.dispose(tab);
    if (!this.items.length) this.items.push(makeTab(false));
    if (tab === this.selected) this.selected = this.items[Math.min(index, this.items.length - 1)];
    this.changed();
    void this.sync();
  };

  revoke = () => {
    const retired = this.items.filter(tab => tab.agent);
    if (!retired.length) return;
    this.items = this.items.filter(tab => !tab.agent);
    for (const tab of retired) this.dispose(tab);
    if (!this.items.length) this.items.push(makeTab(false));
    if (this.selected.agent) this.selected = this.items[0];
    this.changed();
    void this.sync();
  };

  destroy = () => {
    for (const tab of this.items) this.dispose(tab);
    this.items = [makeTab(false)];
    this.selected = this.items[0];
  };

  togglePin = (id: string) => {
    const tab = this.find(id);
    if (!tab) return;
    tab.pinned = !tab.pinned;
    this.items.sort((a, b) => Number(b.pinned) - Number(a.pinned));
    this.changed();
  };

  moveTab = (id: string, before: string) => {
    const tab = this.find(id);
    const target = this.find(before);
    if (!tab || id === before || (before && (!target || target.pinned !== tab.pinned))) return;
    this.items.splice(this.items.indexOf(tab), 1);
    const index = target ? this.items.indexOf(target) : tab.pinned ? this.items.findIndex(item => !item.pinned) : -1;
    this.items.splice(index < 0 ? this.items.length : index, 0, tab);
    this.changed();
  };

  private update(tab: BrowserTab, page: BrowserSnapshot) {
    if (!this.live(tab)) return;
    const previous = tab.snapshot;
    if (!waiting(page) || previous.url !== page.url) {
      window.clearTimeout(tab.timeout);
      tab.timeout = undefined;
    }
    if (waiting(page) && tab.timeout === undefined) {
      const timer = window.setTimeout(() => { void this.checkLoad(tab, timer); }, LOAD_TIMEOUT_MS);
      tab.timeout = timer;
    }
    tab.snapshot = page;
    if ((Object.keys(page) as (keyof BrowserSnapshot)[]).some(key => page[key] !== previous[key])) this.changed();
  }

  private async checkLoad(tab: BrowserTab, timer: number) {
    if (!this.live(tab) || tab.timeout !== timer) return;
    // A minimized window may have missed the navigation-completed heartbeat.
    // Only stop a navigation that the same live tab still reports as pending.
    if (tab.busy || document.hidden) { tab.timeout = undefined; return; }
    const page = await tab.client.send('snapshot').catch(() => undefined);
    if (!this.live(tab) || tab.timeout !== timer) return;
    if (!page || tab.busy || document.hidden) { tab.timeout = undefined; return; }
    this.update(tab, page);
    if (tab.timeout !== timer || !waiting(page)) return;
    if (await this.run(tab, 'stop') && this.live(tab)) {
      tab.error = '网页加载超过 30 秒，已停止等待。可刷新重试，或用外部浏览器打开。';
      this.changed();
    }
  }

  private async run(tab: BrowserTab, action: BrowserAction, url?: string): Promise<boolean> {
    if (!this.live(tab) || tab.busy) return false;
    tab.busy = true;
    tab.error = '';
    tab.layoutFailures = 0;
    if (action === 'navigate' || action === 'reload' || action === 'back' || action === 'forward') {
      window.clearTimeout(tab.timeout);
      tab.timeout = undefined;
    }
    if (action === 'navigate') tab.opened = true;
    this.changed();
    try {
      const bounds = tab.agent && action === 'navigate' ? this.viewport().bounds : undefined;
      const result = await tab.client.send(action, { url, bounds });
      if (!this.live(tab)) return false;
      if (action !== 'external') this.update(tab, result);
      return true;
    } catch (error) {
      if (this.live(tab)) {
        if (action !== 'external') {
          tab.opened = false;
          void tab.client.send('layout', { visible: false }).catch(() => undefined);
        }
        tab.error = error instanceof Error ? error.message : '浏览器操作失败，请重试。';
      }
      return false;
    } finally {
      tab.busy = false;
      if (this.live(tab)) {
        this.changed();
        void this.sync();
      }
    }
  }

  act = (action: BrowserAction, url?: string) => {
    if (this.selected.agent && action !== 'external') return Promise.resolve(false);
    return this.run(this.selected, action, url);
  };

  // Only the selected tab needs continuous layout. Poll inactive tabs only during load.
  sync = async () => {
    if (this.pending) { this.dirty = true; return; }
    this.pending = true;
    try {
      await Promise.all(this.items.map(async tab => {
        const active = tab === this.selected;
        if (!tab.opened || tab.busy || (!active && (!waiting(tab.snapshot) || tab.working))) return;
        const viewport = active ? this.viewport() : undefined;
        try {
          const result = viewport ? await tab.client.send('layout', viewport) : await tab.client.send('snapshot');
          if (!this.live(tab) || tab.busy || active !== (tab === this.selected)) return;
          if (tab.layoutFailures) {
            const warned = tab.layoutFailures >= LAYOUT_WARNING_THRESHOLD;
            tab.layoutFailures = 0;
            if (warned) this.changed();
          }
          this.update(tab, result);
        } catch {
          if (!this.live(tab) || tab.busy || active !== (tab === this.selected)) return;
          // A resize can invalidate the rectangle in flight. Keep the same WebView
          // and let the next resize, visibility change or heartbeat resync it.
          if (!viewport?.visible || !this.viewport().visible) return;
          if (++tab.layoutFailures === 1) {
            void tab.client.send('layout', { visible: false }).catch(() => undefined);
          }
          if (tab.layoutFailures === LAYOUT_WARNING_THRESHOLD) this.changed();
        }
      }));
    } finally {
      this.pending = false;
      if (this.dirty) { this.dirty = false; void this.sync(); }
    }
  };

  get layoutWarning() {
    return this.selected.layoutFailures >= LAYOUT_WARNING_THRESHOLD ? '网页暂时无法显示，正在自动恢复。' : '';
  }

  agentPanel = {
    visible: () => this.viewport().visible,
    tabs: {
      create: () => {
        const tab = this.create(true);
        if (!tab) throw new Error('标签页已满');
        return tab.id;
      },
      has: (id: string) => this.find(id)?.agent === true,
      close: (id: string) => { if (this.find(id)?.agent) this.close(id); },
      working: (id: string, busy: boolean) => {
        const tab = this.find(id);
        if (!tab?.agent) return;
        tab.working = busy;
        this.changed();
      },
    },
    navigate: (action: 'navigate' | 'back' | 'reload', url?: string, id?: string) => {
      const tab = this.find(id);
      return tab?.agent && this.viewport().visible ? this.run(tab, action, url) : Promise.resolve(false);
    },
    snapshot: async (id?: string) => {
      const tab = this.find(id);
      const viewport = this.viewport();
      if (!tab?.agent || !tab.opened || !viewport.visible) throw new Error('网页已关闭');
      const page = await tab.client.send('layout', { ...viewport, visible: tab === this.selected });
      this.update(tab, page);
      return page;
    },
  };
}
