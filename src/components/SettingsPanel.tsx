import React from 'react';
import {
  Settings2, Palette, Languages, FolderCog, GraduationCap, History, Info,
  Sun, Moon, MonitorCog,
} from 'lucide-react';
import { useI18n, SUPPORTED_LOCALES, type Locale } from '../i18n';

export interface SettingsPanelProps {
  theme: string;
  setTheme: (t: string) => void;
  colorMode: 'light' | 'dark' | 'system';
  setColorMode: (m: 'light' | 'dark' | 'system') => void;
  binaryFound: boolean;
  binaryPath?: string;
  onSetPath: () => void;
  onResetPath: () => void;
  onRestartOnboarding: () => void;
  onClearHistory: () => void;
  appVersion: string;
}

const THEMES: { id: string; color: string }[] = [
  { id: 'ultraviolet', color: '#8b5cf6' },
  { id: 'astro', color: '#3b82f6' },
  { id: 'carbon', color: '#ffffff' },
  { id: 'emerald', color: '#10b981' },
  { id: 'bloodmoon', color: '#ef4444' },
];

const COLOR_MODES: { id: 'light' | 'dark' | 'system'; icon: React.ReactNode }[] = [
  { id: 'light', icon: <Sun size={11} /> },
  { id: 'dark', icon: <Moon size={11} /> },
  { id: 'system', icon: <MonitorCog size={11} /> },
];

function CardHeader({ icon, title }: { icon: React.ReactNode; title: string }) {
  return (
    <h3 className="text-[11px] font-black uppercase tracking-widest flex items-center gap-2 text-zinc-400 border-b border-zinc-800/50 pb-2">
      <span className="text-primary">{icon}</span>
      {title}
    </h3>
  );
}

/**
 * Settings tab: the app's existing settings (theme, colour mode, language,
 * scrcpy binary path, onboarding, connection history) gathered into one
 * place. Every control here drives the exact same handlers the Header and
 * hook already use — nothing is a duplicate implementation.
 */
export default function SettingsPanel({
  theme, setTheme, colorMode, setColorMode,
  binaryFound, binaryPath, onSetPath, onResetPath,
  onRestartOnboarding, onClearHistory, appVersion,
}: SettingsPanelProps) {
  const { t, locale, setLocale } = useI18n();

  return (
    <div className="space-y-6">
      {/* Appearance */}
      <section className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
        <CardHeader icon={<Palette size={14} />} title={t('settings.appearance')} />
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {THEMES.map((th) => (
              <button
                key={th.id}
                onClick={() => setTheme(th.id)}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[10px] font-black uppercase tracking-widest transition-colors ${
                  theme === th.id
                    ? 'bg-primary/10 border-primary/40 text-primary'
                    : 'border-zinc-700 text-zinc-500 hover:text-zinc-300'
                }`}
              >
                <span className="w-2.5 h-2.5 rounded-full border border-white/20" style={{ backgroundColor: th.color }} />
                {t(`header.themes.${th.id}`)}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {COLOR_MODES.map((m) => (
              <button
                key={m.id}
                onClick={() => setColorMode(m.id)}
                aria-pressed={colorMode === m.id}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[10px] font-black uppercase tracking-widest transition-colors ${
                  colorMode === m.id
                    ? 'bg-primary/10 border-primary/40 text-primary'
                    : 'border-zinc-700 text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {m.icon}
                {t(`header.colorModes.${m.id}`)}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Language */}
      <section className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
        <CardHeader icon={<Languages size={14} />} title={t('settings.language')} />
        <div className="flex flex-wrap gap-2">
          {SUPPORTED_LOCALES.map((l) => (
            <button
              key={l}
              onClick={() => setLocale(l as Locale)}
              aria-pressed={locale === l}
              className={`px-2.5 py-1.5 rounded-lg border text-[10px] font-black uppercase tracking-widest transition-colors ${
                locale === l
                  ? 'bg-primary/10 border-primary/40 text-primary'
                  : 'border-zinc-700 text-zinc-500 hover:text-zinc-300'
              }`}
            >
              {t(`languages.${l}`)}
            </button>
          ))}
        </div>
      </section>

      {/* Scrcpy engine */}
      <section className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
        <CardHeader icon={<FolderCog size={14} />} title={t('settings.engine.title')} />
        <div className="flex flex-wrap items-center gap-3">
          <span className={`text-[9px] font-black uppercase tracking-tighter px-1.5 py-0.5 rounded border ${
            binaryFound
              ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-400'
              : 'bg-red-500/10 border-red-500/40 text-red-400'
          }`}>
            {binaryFound ? t('settings.engine.found') : t('settings.engine.missing')}
          </span>
          {binaryPath && <span className="text-[10px] text-zinc-500 truncate flex-1 min-w-0" title={binaryPath}>{binaryPath}</span>}
          <div className="flex gap-2 ml-auto">
            <button
              onClick={onSetPath}
              className="px-2.5 py-1 rounded-lg border border-zinc-700 text-[9px] font-black uppercase tracking-widest text-zinc-400 hover:text-zinc-200 hover:border-zinc-500 transition-colors"
            >
              {t('header.selectFolder')}
            </button>
            {binaryPath && (
              <button
                onClick={onResetPath}
                className="px-2.5 py-1 rounded-lg border border-zinc-700 text-[9px] font-black uppercase tracking-widest text-zinc-400 hover:text-zinc-200 hover:border-zinc-500 transition-colors"
              >
                {t('header.resetPath')}
              </button>
            )}
          </div>
        </div>
        <p className="text-[10px] text-zinc-600">{t('settings.engine.hint')}</p>
      </section>

      {/* App data */}
      <section className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
        <CardHeader icon={<Settings2 size={14} />} title={t('settings.appData')} />
        <div className="flex flex-wrap gap-2">
          <button
            onClick={onRestartOnboarding}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-zinc-700 text-[9px] font-black uppercase tracking-widest text-zinc-400 hover:text-zinc-200 hover:border-zinc-500 transition-colors"
          >
            <GraduationCap size={11} />
            {t('settings.restartOnboarding')}
          </button>
          <button
            onClick={onClearHistory}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-zinc-700 text-[9px] font-black uppercase tracking-widest text-zinc-400 hover:text-red-400 hover:border-red-500/40 transition-colors"
          >
            <History size={11} />
            {t('settings.clearHistory')}
          </button>
        </div>
      </section>

      {/* About */}
      <section className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-3">
        <CardHeader icon={<Info size={14} />} title={t('settings.about')} />
        <p className="text-[11px] text-zinc-500">
          ScrcpyGUI <span className="font-black text-zinc-300">v{appVersion}</span> · Tauri + React + Rust
        </p>
        <p className="text-[10px] text-zinc-600">{t('settings.aboutNote')}</p>
      </section>
    </div>
  );
}
