import React from 'react';
import { Home, MonitorSmartphone, ShieldHalf, MonitorPlay, Settings2 } from 'lucide-react';
import { useI18n } from '../i18n';

/**
 * The five main sections of the app (spec §3). The original Scrcpy
 * experience lives in the `scrcpy` tab completely unchanged; Home, Root,
 * DEX and Settings are the new modules built on the same visual language.
 */
export type MainTab = 'home' | 'scrcpy' | 'root' | 'dex' | 'settings';

const STORAGE_KEY = 'scrcpy_main_tab';
const VALID_TABS: MainTab[] = ['home', 'scrcpy', 'root', 'dex', 'settings'];

/** The app remembers the last selected tab between launches (spec §3). */
export function loadMainTab(): MainTab {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && (VALID_TABS as string[]).includes(stored)) {
      return stored as MainTab;
    }
  } catch {
    // ignore storage failures (SSR/tests)
  }
  return 'scrcpy';
}

export function saveMainTab(tab: MainTab) {
  try {
    localStorage.setItem(STORAGE_KEY, tab);
  } catch {
    // ignore storage failures
  }
}

interface TabBarProps {
  active: MainTab;
  onChange: (tab: MainTab) => void;
}

const TABS: { id: MainTab; icon: React.ReactNode }[] = [
  { id: 'home', icon: <Home size={13} /> },
  { id: 'scrcpy', icon: <MonitorSmartphone size={13} /> },
  { id: 'root', icon: <ShieldHalf size={13} /> },
  { id: 'dex', icon: <MonitorPlay size={13} /> },
  { id: 'settings', icon: <Settings2 size={13} /> },
];

/**
 * Top-level section navigation. Styled as a slim glass bar that mirrors the
 * existing Sidebar "tab" affordances (tiny uppercase pill buttons with the
 * primary colour marking the active state), so the new navigation reads as
 * part of the original design rather than a second design system.
 */
export default function TabBar({ active, onChange }: TabBarProps) {
  const { t } = useI18n();
  return (
    <nav
      className="glass mx-6 px-3 py-2 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md flex flex-wrap items-center gap-1.5"
      aria-label={t('tabs.sectionNav')}
    >
      {TABS.map(({ id, icon }) => {
        const isActive = id === active;
        return (
          <button
            key={id}
            onClick={() => onChange(id)}
            aria-pressed={isActive}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[10px] font-black uppercase tracking-widest transition-colors ${
              isActive
                ? 'bg-primary/10 border-primary/40 text-primary'
                : 'border-transparent text-zinc-500 hover:text-zinc-300 hover:border-zinc-700/60'
            }`}
          >
            {icon}
            <span>{t(`tabs.${id}`)}</span>
          </button>
        );
      })}
    </nav>
  );
}
