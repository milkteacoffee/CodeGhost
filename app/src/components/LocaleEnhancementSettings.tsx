// ══════════════════════════════════════════════════
// 中文文化增强 · 设置页（任务 N7）
//
// 设置 → 通用 内的「语言与文化」区块。所有状态独立持久化到
// codeghost.locale-enhancement.v1，不混入其它设置对象。
//
// 关键边界：保存前先用 auditLocaleEnhancementConfig 检查，把被丢弃的非法/
// 超长/越界项**显式展示给用户**，再只持久化规范化后的配置——绝不一边丢弃
// 一边声称「配置已保留」。
// ══════════════════════════════════════════════════
import { Blocks, BookOpenText, ChevronRight, Globe, Languages, Workflow } from 'lucide-react';
import { SettingGlyph, SettingLabel } from './SettingLabel';
import { Switch } from './ui/Switch';
import { useEffect, useMemo, useState } from 'react';
import { SettingTip, Tooltip } from './Tooltip';
import { I } from './Icons';
import { BoundedSelect } from './BoundedSelect';
import {
  auditLocaleEnhancementConfig,
  buildLocaleEnhancement,
  type LocaleEnhancementConfig,
  type LocaleProfile,
} from '../api/localeEnhancement';
import { ALL_DOMESTIC_STACKS } from '../api/localeEnhancement';
import { getLocaleEnhancementConfig, saveLocaleEnhancementConfig, subscribeLocaleEnhancementConfig } from '../api/localeEnhancementStore';

const STACK_LABELS: Record<string, string> = {
  'wechat-miniprogram': '微信小程序',
  'alipay-miniprogram': '支付宝小程序',
  wecom: '企业微信',
  dingtalk: '钉钉',
  harmony: '鸿蒙',
  uniapp: 'uni-app',
  taro: 'Taro',
  aliyun: '阿里云',
  tencentcloud: '腾讯云',
  huaweicloud: '华为云',
  gitee: 'Gitee',
  'domestic-mirrors': '国内镜像源',
};

const PROFILE_LABELS: Record<LocaleProfile, string> = {
  off: '关闭',
  standard: '标准',
  strict: '严格',
};

const MAX_KEY = 120;
const MAX_VALUE = 200;

/** 供 Chat / 命令层读取当前增强配置（响应式）。 */
export function useLocaleEnhancement(): LocaleEnhancementConfig {
  const [config, setConfig] = useState<LocaleEnhancementConfig>(() => getLocaleEnhancementConfig());
  useEffect(() => {
    const sync = () => setConfig(getLocaleEnhancementConfig());
    const unsub = subscribeLocaleEnhancementConfig(sync);
    sync();
    return unsub;
  }, []);
  return config;
}

export function LocaleEnhancementSettings() {
  const [config, setConfig] = useState<LocaleEnhancementConfig>(() => getLocaleEnhancementConfig());
  const [warnings, setWarnings] = useState<string[]>([]);

  // 配置在其它入口（如重置）被改动时同步本地状态。
  useEffect(() => subscribeLocaleEnhancementConfig(() => setConfig(getLocaleEnhancementConfig())), []);

  // 实时成本：与 Agent 注入时同口径（buildLocaleEnhancement 内部已做预算约束）。
  const cost = useMemo(() => buildLocaleEnhancement(config), [config]);

  function commit(next: LocaleEnhancementConfig) {
    const audit = auditLocaleEnhancementConfig(next);
    const msgs: string[] = [];
    for (const drop of audit.droppedOverrides) msgs.push(`术语「${drop.key}」未保存：${drop.reason}`);
    for (const stack of audit.droppedStacks) msgs.push(`未知技术栈「${stack}」已忽略`);
    setWarnings(msgs);
    setConfig(audit.config);
    saveLocaleEnhancementConfig(audit.config);
  }

  function setProfile(profile: LocaleProfile) {
    commit({ ...config, profile });
  }
  function setAuto(next: boolean) {
    commit({ ...config, autoByProvider: next });
  }
  function toggleStack(stack: (typeof ALL_DOMESTIC_STACKS)[number]) {
    const has = config.stacks.includes(stack);
    const stacks = has ? config.stacks.filter((s) => s !== stack) : [...config.stacks, stack];
    commit({ ...config, stacks });
  }
  function updateOverride(key: string, value: string, previousKey?: string) {
    const overrides = { ...config.glossaryOverrides };
    if (previousKey !== undefined && previousKey !== key.trim()) {
      if (!key.trim() || Object.hasOwn(overrides, key.trim())) {
        setWarnings(['术语名称不能为空或重复，修改未保存']);
        return false;
      }
      delete overrides[previousKey];
    }
    if (value.trim().length === 0 && key.trim().length === 0) {
      commit(config);
      return true;
    }
    if (key.trim().length > 0) overrides[key.trim()] = value;
    commit({ ...config, glossaryOverrides: overrides });
    return true;
  }
  function removeOverride(key: string) {
    const overrides = { ...config.glossaryOverrides };
    delete overrides[key];
    commit({ ...config, glossaryOverrides: overrides });
  }

  const overrideEntries = Object.entries(config.glossaryOverrides);

  return <details className="settings-disclosure locale-settings">
    <summary><SettingGlyph icon={Globe} /><span>语言与文化</span><small>{PROFILE_LABELS[config.profile]}</small><ChevronRight className="settings-disclosure-arrow" size={14} aria-hidden="true" /></summary>
    <div className="settings-disclosure-body">
      <div className="set-row">
        <div className="grow"><SettingTip label="中文表达增强" description="为需要的模型补充中文术语与开发习惯；标准适合日常，严格加强中文约束，关闭则不注入。"><SettingLabel icon={Languages}>中文表达增强</SettingLabel></SettingTip></div>
        <BoundedSelect value={config.profile} aria-label="增强模式" onChange={event => setProfile(event.target.value as LocaleProfile)}>
          {(['off', 'standard', 'strict'] as LocaleProfile[]).map(profile => <option key={profile} value={profile}>{PROFILE_LABELS[profile]}</option>)}
        </BoundedSelect>
      </div>
      <div className="set-row">
        <div className="grow"><SettingTip label="自动按模型启用" description="按供应商及实际模型判断是否需要增强，国产模型默认不注入；关闭后对所有模型使用所选模式。"><SettingLabel icon={Workflow}>自动按模型启用</SettingLabel></SettingTip></div>
        <Switch  aria-label="自动按供应商启用" checked={config.autoByProvider} onCheckedChange={() => setAuto(!config.autoByProvider)} />
      </div>
      <details className="settings-disclosure settings-disclosure-nested">
        <summary><SettingGlyph icon={Blocks} /><span>国内技术栈</span><small>{config.stacks.length ? '已选 ' + config.stacks.length + ' 项' : '未添加'}</small><ChevronRight className="settings-disclosure-arrow" size={14} aria-hidden="true" /></summary>
        <div className="settings-disclosure-body chip-grid">
          {ALL_DOMESTIC_STACKS.map(stack => <label key={stack} className={'chip ' + (config.stacks.includes(stack) ? 'on' : '')}>
            <input type="checkbox" checked={config.stacks.includes(stack)} onChange={() => toggleStack(stack)} />{STACK_LABELS[stack] ?? stack}
          </label>)}
        </div>
      </details>
      <details className="settings-disclosure settings-disclosure-nested">
        <summary><SettingGlyph icon={BookOpenText} /><span>自定义术语</span><small>{overrideEntries.length ? overrideEntries.length + ' 条' : '使用内置术语'}</small><ChevronRight className="settings-disclosure-arrow" size={14} aria-hidden="true" /></summary>
        <div className="settings-disclosure-body glossary-editor">
          {overrideEntries.map(([key, value]) => <div key={key} className="glossary-row">
            <input className="gloss-key" defaultValue={key} maxLength={MAX_KEY} aria-label="英文术语" placeholder="英文术语" onBlur={event => { if (!updateOverride(event.target.value, config.glossaryOverrides[key] ?? '', key)) event.target.value = key; }} />
            <span className="gloss-arrow">→</span>
            <input className="gloss-val" value={value} maxLength={MAX_VALUE} aria-label="推荐中文" placeholder="推荐中文" onChange={event => updateOverride(key, event.target.value)} />
            <Tooltip label={'删除自定义术语 ' + key}><button type="button" className="icon-btn" aria-label={'删除 ' + key} onClick={() => removeOverride(key)}><I name="i-x" size={14} /></button></Tooltip>
          </div>)}
          <button className="btn" type="button" onClick={() => {
            let index = overrideEntries.length + 1;
            while (Object.hasOwn(config.glossaryOverrides, 'term-' + index)) index++;
            updateOverride('term-' + index, '');
          }}><I name="i-plus" size={14} />新增术语</button>
        </div>
      </details>
      {warnings.length > 0 && <ul className="field-warnings" role="alert">{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
      <div className="locale-cost">
        <SettingTip label="增强上下文估算" description="仅在当前模型需要增强时增加上下文，不额外发起模型请求。上限5000字符，超出会明确标记省略。"><span>增强上下文</span></SettingTip>
        <span>{cost.charCount} 字符 · 约 {cost.tokenEstimate} Token{cost.omittedStacks.length > 0 && ' · 省略 ' + cost.omittedStacks.length + ' 个技术栈'}</span>
      </div>
    </div>
  </details>;
}
