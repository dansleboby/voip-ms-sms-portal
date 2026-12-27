import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

interface Win {
  id: string;
  visibilityState: 'visible' | 'hidden';
}

/** web/public/sw.js, run with a stand-in for the worker's global scope: its functions, not its listeners. */
const worker = (() => {
  const context = vm.createContext({ self: { addEventListener: () => undefined } });
  vm.runInContext(fs.readFileSync(path.join(import.meta.dirname, '../../public/sw.js'), 'utf8'), context);
  return context as unknown as {
    pickWindow: (windows: Win[], appIds: string[], appSeenAt: number, now: number, android: boolean) => Win | null;
  };
})();

const DAY = 24 * 60 * 60 * 1000;
const now = Date.parse('2026-12-04T12:00:00Z');
const tab: Win = { id: 'tab', visibilityState: 'hidden' };
const app: Win = { id: 'app', visibilityState: 'hidden' };

describe('Where a notification click goes', () => {
  it('goes to the installed app rather than a browser tab', () => {
    expect(worker.pickWindow([{ ...tab, visibilityState: 'visible' }, app], ['app'], now - DAY, now, false)).toBe(app);
    const shown: Win = { id: 'app2', visibilityState: 'visible' };
    expect(worker.pickWindow([app, shown], ['app', 'app2'], now, now, true)).toBe(shown);
    expect(worker.pickWindow([{ ...tab, visibilityState: 'visible' }, shown], ['app2'], now, now, true)).toBe(shown);
  });

  it('opens the app on Android when it is installed but closed, even with a tab open', () => {
    expect(worker.pickWindow([tab], ['gone'], now - DAY, now, true)).toBeNull();
    expect(worker.pickWindow([{ ...tab, visibilityState: 'visible' }], [], now - DAY, now, true)).toBeNull();
  });

  it('has Android bring back the app when it is open but not on screen', () => {
    // focus() may leave an app in the background where it is; a new window brings it forward.
    expect(worker.pickWindow([tab, app], ['app'], now - DAY, now, true)).toBeNull();
    // A computer focuses its window.
    expect(worker.pickWindow([tab, app], ['app'], now - DAY, now, false)).toBe(app);
  });

  it('keeps to an open tab where a new window would be another tab', () => {
    // A computer opens a browser tab, not the installed app.
    expect(worker.pickWindow([tab], [], now - DAY, now, false)).toBe(tab);
    // The app not seen for two months is taken for uninstalled.
    expect(worker.pickWindow([tab], [], now - 61 * DAY, now, true)).toBe(tab);
    // Never installed.
    expect(worker.pickWindow([tab, { id: 'tab2', visibilityState: 'visible' }], [], 0, now, true)?.id).toBe('tab2');
  });

  it('opens a window when none is open', () => {
    expect(worker.pickWindow([], [], 0, now, false)).toBeNull();
    expect(worker.pickWindow([], ['app'], now, now, true)).toBeNull();
  });
});
