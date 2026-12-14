import { CURRENT_VERSION, VERSION_HISTORY, BUILD_COMMIT } from '@generated/version-history';
import { PLUGIN_VERSION_HISTORY } from '../data/pluginVersionHistory';
import { VersionHistory } from '../components/VersionHistory';
import { SettingsDisclosure } from '../components/SettingsDisclosure';
import { PRODUCT_SLOGAN } from '../data/product';

export function About({ pluginVersion, runtime }: { pluginVersion?: string; runtime?: string }) {
  return <section className="ide-about" aria-label="关于 CodeGhost"><h3>CodeGhost</h3><p className="muted">{PRODUCT_SLOGAN}</p>
    <dl><dt>IDEA 插件</dt><dd>{pluginVersion || '未提供版本'}</dd><dt>本地运行时</dt><dd>{runtime || '尚未连接'}</dd><dt>界面构建</dt><dd>{CURRENT_VERSION}</dd></dl>
    <p className="muted">插件通过本机 CodeGhost 运行时共享对话和配置，PC 窗口无需保持打开。</p>
    <SettingsDisclosure label="插件版本历史" icon="i-history"><VersionHistory entries={PLUGIN_VERSION_HISTORY.map(entry=>({...entry,commit:entry.commit || BUILD_COMMIT}))} /></SettingsDisclosure>
    <SettingsDisclosure label="PC / 核心版本历史" icon="i-history"><VersionHistory entries={VERSION_HISTORY} /></SettingsDisclosure>
  </section>;
}
