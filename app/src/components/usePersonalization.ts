import { useEffect, useState } from 'react';
import { PERSONALIZATION_CHANGED, readPersonalization, currentPersonalization } from '../api/personalization';

/** 同窗保存和跨端同步共用读取，失败保留上次已知设置，设置页提供错误重试。 */
export function usePersonalization() {
  const [settings, setSettings] = useState(currentPersonalization);
  useEffect(() => {
    let active = true;
    const read = () => { void readPersonalization().then(value => {
      if (active) { setSettings(previous => JSON.stringify(previous) === JSON.stringify(value) ? previous : value); }
    }).catch(() => { /* 原配置读取失败时不覆盖上次有效设置。 */ }); };
    read();
    const events = [PERSONALIZATION_CHANGED, 'codeghost:external-model-preference', 'focus'];
    for (const event of events) { window.addEventListener(event, read); }
    return () => { active = false; for (const event of events) { window.removeEventListener(event, read); } };
  }, []);
  return settings;
}
