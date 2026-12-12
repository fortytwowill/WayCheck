/* eslint-disable */
'use client';

import { useEffect, useState } from 'react';

/** Temporary: which status-bar calls land on a remote page, and with what answer. */
export function StatusBarProbe() {
  const [state, setState] = useState('probing');
  useEffect(() => {
    const bridge = (window as unknown as { Capacitor?: any }).Capacitor;
    const sb = bridge?.Plugins?.StatusBar;
    const root = getComputedStyle(document.documentElement);
    const varColor = root.getPropertyValue('--mantine-color-body').trim();
    const bodyColor = getComputedStyle(document.body).backgroundColor;
    const lines: string[] = [
      `plat=${String(bridge?.getPlatform?.())} native=${String(bridge?.isNativePlatform?.())} sb=${Boolean(sb)}`,
      `var=${varColor} body=${bodyColor}`,
    ];
    if (!sb) {
      setState(lines.join(' | '));
      return;
    }
    const say = (name: string) => (error: unknown) =>
      lines.push(`${name}=err:${String(error).slice(0, 40)}`);
    (async () => {
      try {
        await sb.setOverlaysWebView({ overlay: false });
        lines.push('overlay=ok');
      } catch (e) { say('overlay')(e); }
      try {
        await sb.setBackgroundColor({ color: '#242424' });
        lines.push('bg=ok');
      } catch (e) { say('bg')(e); }
      try {
        await sb.setStyle({ style: 'DARK' });
        lines.push('style=ok');
      } catch (e) { say('style')(e); }
      const info = await sb.getInfo?.().catch(() => null);
      lines.push(`info=${JSON.stringify(info)}`);
      setState(lines.join(' | '));
    })();
  }, []);
  return <p style={{ fontSize: 9, textAlign: 'center' }}>PROBE {state}</p>;
}
