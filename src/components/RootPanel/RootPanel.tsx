import React from 'react';
import {
  ShieldHalf, RefreshCw, Unlock, Lock, MonitorSmartphone, ChevronRight,
  Package, Rocket, Power, Trash2, Zap, RotateCcw, AlertTriangle, ExternalLink,
  ListChecks, Cpu, Gauge,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import {
  RootStatusResponse, FeasibilityResponse, DerivedRootStatus,
  deriveRootStatus, TONE_CLASSES, feasibilityLabelKey,
} from './status';

// The per-emulator guidance lives in the locale files as string arrays;
// `t()` only returns strings, so the arrays are read from the translations
// bundle directly.
type EmulatorGuide = Record<string, string[]>;

export interface RootPanelProps {
  activeDevice: string;
  customPath?: string;
}

interface PerfCapabilities {
  error?: boolean;
  rooted?: boolean;
  animations?: { key: string; current: string | null }[];
  battery_saver_on?: boolean | null;
  fixed_perf_supported?: boolean;
  governor?: string | null;
  governor_writable?: boolean;
  cpu_count?: number | null;
  zram_mb?: number | null;
}

interface PerfResult {
  error?: boolean;
  message?: string;
  profile?: string;
  applied?: { key: string; before: string | null; after: string | null; verified?: boolean }[];
  skipped?: { key: string; reason: string }[];
}

interface VictorStatus {
  error?: boolean;
  message?: string;
  installed?: boolean;
  enabled?: boolean;
  name?: string;
  version?: string;
}

interface RootModule {
  id?: string;
  name?: string;
  version?: string;
  description?: string;
  enabled?: boolean;
}

const PERF_PROFILES = ['balanced', 'performance', 'gaming', 'battery_saver', 'custom'] as const;
type PerfProfile = (typeof PERF_PROFILES)[number];

const PERF_ENABLED_KEY = 'scrcpy_perf_enabled';
const PERF_SNAPSHOT_KEY = 'scrcpy_perf_snapshot';
const PERF_PROFILE_KEY = 'scrcpy_perf_profile';
const VICTOR_SOURCE_KEY = 'victor_module_source';

function CardHeader({ icon, title, right }: { icon: React.ReactNode; title: string; right?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-zinc-800/50 pb-2">
      <h3 className="text-[11px] font-black uppercase tracking-widest flex items-center gap-2 text-zinc-400">
        <span className="text-primary">{icon}</span>
        {title}
      </h3>
      {right && <div className="flex gap-2 items-center ml-auto">{right}</div>}
    </div>
  );
}

async function invokeJson<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke(cmd, args) as Promise<T>;
}

/**
 * Root tab: root status, feasibility, emulator guidance, manager modules,
 * the Performance Optimization toggle (spec §6) and the Victor module toggle
 * (spec §5E). Every displayed status derives from real device checks made
 * by the `root` backend services — nothing is decorative.
 */
export default function RootPanel({ activeDevice, customPath }: RootPanelProps) {
  const { t, translations } = useI18n();
  const [rootStatus, setRootStatus] = React.useState<RootStatusResponse | null>(null);
  const [feasibility, setFeasibility] = React.useState<FeasibilityResponse | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const [modules, setModules] = React.useState<RootModule[] | null>(null);
  const [modulesError, setModulesError] = React.useState<string | null>(null);

  const [capabilities, setCapabilities] = React.useState<PerfCapabilities | null>(null);
  const [perfEnabled, setPerfEnabled] = React.useState(() => {
    try { return localStorage.getItem(PERF_ENABLED_KEY) === 'true'; } catch { return false; }
  });
  const [perfProfile, setPerfProfile] = React.useState<PerfProfile>(() => {
    try {
      const p = localStorage.getItem(PERF_PROFILE_KEY) as PerfProfile | null;
      return p && (PERF_PROFILES as readonly string[]).includes(p) ? p : 'balanced';
    } catch { return 'balanced'; }
  });
  const [perfResult, setPerfResult] = React.useState<PerfResult | null>(null);
  const [perfBusy, setPerfBusy] = React.useState(false);

  const [victor, setVictor] = React.useState<VictorStatus | null>(null);
  const [victorSource, setVictorSource] = React.useState(() => {
    try { return localStorage.getItem(VICTOR_SOURCE_KEY) || ''; } catch { return ''; }
  });
  const [confirmVictorRemove, setConfirmVictorRemove] = React.useState(false);

  const derived: DerivedRootStatus = deriveRootStatus(rootStatus);
  const rooted = derived.kind === 'rooted';
  const isEmulator = rootStatus?.emulator?.is_emulator ?? false;
  const emuKind = rootStatus?.emulator?.kind || 'avd';
  const emulatorGuide: string[] = React.useMemo(() => {
    const guide = (translations as unknown as { root?: { emulator?: { guide?: EmulatorGuide } } })
      ?.root?.emulator?.guide;
    if (!guide) return [];
    return guide[emuKind] ?? guide.unknown ?? [];
  }, [translations, emuKind]);

  const refreshRoot = React.useCallback(async () => {
    if (!activeDevice) {
      setRootStatus(null);
      setFeasibility(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [status, feas, vict] = await Promise.all([
        invokeJson<RootStatusResponse>('get_root_status', { device: activeDevice, customPath: customPath ?? null }),
        invokeJson<FeasibilityResponse>('get_root_feasibility', { device: activeDevice, customPath: customPath ?? null }),
        invokeJson<VictorStatus>('victor_module_status', { device: activeDevice, customPath: customPath ?? null }),
      ]);
      setRootStatus(status);
      setFeasibility(feas.error ? null : feas);
      setVictor(vict);
      if (status.error) setError(status.message || 'root detection failed');
      if (vict.error) {
        setVictor({ ...vict, installed: false, enabled: false });
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [activeDevice, customPath]);

  React.useEffect(() => {
    // The Root tab must refresh automatically whenever the selected device
    // changes (spec §5) — the callback identity covers both mount and
    // device switches.
    refreshRoot();
    setModules(null);
    setModulesError(null);
    setCapabilities(null);
    setPerfResult(null);
  }, [refreshRoot]);

  const loadModules = React.useCallback(async () => {
    if (!activeDevice) return;
    setModulesError(null);
    try {
      const res = await invokeJson<{ error?: boolean; message?: string; modules?: RootModule[] }>('list_root_modules', {
        device: activeDevice,
        customPath: customPath ?? null,
      });
      if (res.error) {
        setModules(null);
        setModulesError(res.message || 'module listing failed');
      } else {
        setModules(res.modules || []);
      }
    } catch (e) {
      setModulesError(String(e));
    }
  }, [activeDevice, customPath]);

  const loadCapabilities = React.useCallback(async (): Promise<PerfCapabilities | null> => {
    if (!activeDevice) return null;
    try {
      const res = await invokeJson<PerfCapabilities>('get_performance_capabilities', {
        device: activeDevice,
        customPath: customPath ?? null,
      });
      setCapabilities(res);
      return res;
    } catch (e) {
      setCapabilities({ error: true });
      console.error(e);
      return null;
    }
  }, [activeDevice, customPath]);

  const persistPerf = (enabled: boolean, profile: PerfProfile) => {
    try {
      localStorage.setItem(PERF_ENABLED_KEY, String(enabled));
      localStorage.setItem(PERF_PROFILE_KEY, profile);
    } catch { /* storage failures are cosmetic here */ }
  };

  /** Reads the stored snapshot, if one exists (kept across restarts). */
  const readStoredSnapshot = (): string | null => {
    try { return localStorage.getItem(PERF_SNAPSHOT_KEY); } catch { return null; }
  };

  /**
   * Builds and persists the "before" snapshot from a fresh capability read.
   * Takes the capabilities as an argument — React state does not update
   * synchronously, so a sibling `captureSnapshot()` reading `capabilities`
   * right after `loadCapabilities()` would capture the stale value.
   */
  const snapshotFrom = (caps: PerfCapabilities | null): string | null => {
    if (!caps?.animations) return null;
    const snap: Record<string, string> = {};
    for (const a of caps.animations) {
      if (a.current != null) snap[a.key] = a.current;
    }
    if (caps.battery_saver_on != null) {
      snap['low_power'] = caps.battery_saver_on ? '1' : '0';
    }
    const json = JSON.stringify(snap);
    try { localStorage.setItem(PERF_SNAPSHOT_KEY, json); } catch { /* cosmetic */ }
    return json;
  };

  const togglePerformance = async () => {
    if (!activeDevice) return;
    const next = !perfEnabled;
    setPerfBusy(true);
    try {
      if (next) {
        // First-ever enable: snapshot the device's current values so Restore
        // can bring them back exactly (spec §6: save a configuration
        // snapshot before applying).
        if (!readStoredSnapshot()) {
          const caps = await loadCapabilities();
          snapshotFrom(caps);
        }
        const res = await invokeJson<PerfResult>('apply_performance_profile', {
          device: activeDevice,
          profile: perfProfile,
          customPath: customPath ?? null,
        });
        setPerfResult(res);
        setPerfEnabled(true);
        persistPerf(true, perfProfile);
      } else {
        const snap = readStoredSnapshot();
        if (snap) {
          const res = await invokeJson<PerfResult>('restore_performance_snapshot', {
            device: activeDevice,
            snapshot: snap,
            customPath: customPath ?? null,
          });
          setPerfResult(res);
        }
        setPerfEnabled(false);
        persistPerf(false, perfProfile);
      }
    } catch (e) {
      setPerfResult({ error: true, message: String(e) });
    } finally {
      setPerfBusy(false);
    }
  };

  const applyProfile = async (profile: PerfProfile) => {
    if (!activeDevice || perfBusy) return;
    setPerfBusy(true);
    try {
      const res = await invokeJson<PerfResult>('apply_performance_profile', {
        device: activeDevice,
        profile,
        customPath: customPath ?? null,
      });
      setPerfResult(res);
    } catch (e) {
      setPerfResult({ error: true, message: String(e) });
    } finally {
      setPerfBusy(false);
    }
  };

  const selectProfile = async (profile: PerfProfile) => {
    setPerfProfile(profile);
    persistPerf(perfEnabled, profile);
    if (perfEnabled && profile !== 'custom') {
      await applyProfile(profile);
    }
  };

  const openManager = async (manager: string) => {
    if (!activeDevice) return;
    try {
      await invokeJson('open_root_manager', { device: activeDevice, manager, customPath: customPath ?? null });
    } catch (e) {
      console.error(e);
    }
  };

  const removeVictor = async () => {
    if (!activeDevice) return;
    try {
      const res = await invokeJson<VictorStatus>('victor_module_remove', {
        device: activeDevice,
        customPath: customPath ?? null,
      });
      setConfirmVictorRemove(false);
      if (!res.error) {
        await refreshRoot();
      }
    } catch (e) {
      console.error(e);
    }
  };

  const saveVictorSource = (src: string) => {
    setVictorSource(src);
    try { localStorage.setItem(VICTOR_SOURCE_KEY, src); } catch { /* cosmetic */ }
  };

  const bootloader = rootStatus?.bootloader;
  const victorInstalled = victor?.installed === true && victor?.enabled !== false;

  return (
    <div className="space-y-6">
      {/* ============ Root status card ============ */}
      <section className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
        <CardHeader
          icon={<ShieldHalf size={14} />}
          title={t('root.title')}
          right={
            <button
              onClick={refreshRoot}
              disabled={loading || !activeDevice}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-zinc-700 text-[9px] font-black uppercase tracking-widest text-zinc-400 hover:text-zinc-200 hover:border-zinc-500 transition-colors disabled:opacity-50"
            >
              <RefreshCw size={11} className={loading ? 'animate-spin' : ''} />
              {t('common.refresh')}
            </button>
          }
        />

        {!activeDevice ? (
          <p className="text-[11px] text-zinc-600">{t('root.noDevice')}</p>
        ) : error ? (
          <p className="text-[11px] font-bold text-red-400" role="alert">{error}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <span className={`text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded border ${TONE_CLASSES[derived.tone]}`}>
                {t(derived.labelKey)}
              </span>
              {rootStatus?.su_grant && (
                <span className="text-[9px] font-black uppercase tracking-tighter text-zinc-500">
                  su: {rootStatus.su_grant}
                </span>
              )}
              {rootStatus?.build_type && (
                <span className="text-[9px] font-black uppercase tracking-tighter text-zinc-500">
                  {t('root.buildType')}: {rootStatus.build_type}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-x-6 gap-y-3">
              <div className="flex items-center gap-2.5">
                {bootloader?.locked ? <Lock size={13} className="text-red-400" /> : <Unlock size={13} className="text-emerald-400" />}
                <div>
                  <div className="text-[8px] font-black uppercase tracking-tighter text-zinc-500">{t('root.bootloader')}</div>
                  <div className="text-[11px] font-bold text-zinc-200">
                    {bootloader?.locked == null ? t('root.unknown') : bootloader.locked ? t('root.locked') : t('root.unlocked')}
                  </div>
                </div>
              </div>
              {(rootStatus?.managers || []).map((m) => (
                <div key={m.package} className="flex items-center gap-2.5">
                  <Package size={13} className="text-primary" />
                  <div>
                    <div className="text-[8px] font-black uppercase tracking-tighter text-zinc-500">
                      {t('root.manager')} · {m.name}
                    </div>
                    <div className="text-[11px] font-bold text-zinc-200">{m.version || '—'}</div>
                  </div>
                </div>
              ))}
              {rootStatus?.adb_root_capable && (
                <div className="flex items-center gap-2.5">
                  <Gauge size={13} className="text-amber-400" />
                  <div>
                    <div className="text-[8px] font-black uppercase tracking-tighter text-zinc-500">{t('root.adbRootCapable')}</div>
                    <div className="text-[11px] font-bold text-zinc-200">{t('root.adbRootCapableHint')}</div>
                  </div>
                </div>
              )}
            </div>

            {(rootStatus?.emulator?.evidence || []).length > 0 && (
              <p className="text-[10px] text-zinc-600">
                {t('root.evidence')}: {(rootStatus?.emulator?.evidence || []).join(' · ')}
              </p>
            )}
          </>
        )}
      </section>

      {/* ============ Emulator guidance ============ */}
      {activeDevice && isEmulator && (
        <section className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
          <CardHeader icon={<MonitorSmartphone size={14} />} title={t('root.emulator.title')} />
          <p className="text-[11px] text-zinc-300 font-bold">
            {rootStatus?.emulator?.name || t('root.emulator.unknown')}
            {rootStatus?.device?.android_version ? ` · Android ${rootStatus.device.android_version}` : ''}
            {rootStatus?.device?.sdk_version ? ` (API ${rootStatus.device.sdk_version})` : ''}
          </p>
          <ul className="space-y-2">
            {emulatorGuide.map((line, i) => (
              <li key={i} className="flex items-start gap-2 text-[11px] text-zinc-400">
                <ChevronRight size={12} className="text-primary mt-0.5 shrink-0" />
                <span>{line}</span>
              </li>
            ))}
          </ul>
          <p className="text-[10px] text-zinc-600">{t('root.emulator.disclaimer')}</p>
        </section>
      )}

      {/* ============ Feasibility ============ */}
      {activeDevice && !error && !isEmulator && feasibility?.classification != null && feasibility.classification > 0 && (
        <section className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
          <CardHeader
            icon={<ListChecks size={14} />}
            title={t('root.feasibility.title')}
            right={
              <span className={`text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded border ${
                feasibility.classification === 1
                  ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-400'
                  : feasibility.classification === 2
                    ? 'bg-amber-500/10 border-amber-500/40 text-amber-400'
                    : 'bg-red-500/10 border-red-500/40 text-red-400'
              }`}>
                {t(feasibilityLabelKey(feasibility.classification))}
              </span>
            }
          />
          {feasibility.method ? (
            <>
              <p className="text-[11px] font-bold text-zinc-300">{feasibility.method.name}</p>
              <p className="text-[11px] text-zinc-400 leading-relaxed">{feasibility.method.summary}</p>
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                <div>
                  <div className="text-[9px] font-black uppercase tracking-tighter text-zinc-500 mb-1.5">{t('root.feasibility.requirements')}</div>
                  <ul className="space-y-1.5">
                    {feasibility.method.requirements.map((r, i) => (
                      <li key={i} className="flex items-start gap-1.5 text-[10px] text-zinc-400">
                        <AlertTriangle size={10} className="text-amber-400 mt-0.5 shrink-0" />
                        <span>{r}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="space-y-3">
                  <div>
                    <div className="text-[9px] font-black uppercase tracking-tighter text-zinc-500 mb-1.5">{t('root.feasibility.tools')}</div>
                    <p className="text-[10px] text-zinc-400">{feasibility.method.tools.join(' · ') || '—'}</p>
                  </div>
                  <div>
                    <div className="text-[9px] font-black uppercase tracking-tighter text-zinc-500 mb-1.5">{t('root.feasibility.files')}</div>
                    <p className="text-[10px] text-zinc-400">{feasibility.method.files.join(' · ') || '—'}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {feasibility.method.factory_reset_required && (
                      <span className="text-[9px] font-black uppercase tracking-tighter px-1.5 py-0.5 rounded border bg-red-500/10 border-red-500/40 text-red-400">
                        {t('root.feasibility.factoryReset')}
                      </span>
                    )}
                    {feasibility.method.docs.map((d) => (
                      <a
                        key={d}
                        href={d}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 text-[9px] font-black uppercase tracking-tighter px-1.5 py-0.5 rounded border border-zinc-700 text-zinc-400 hover:text-primary hover:border-primary/40 transition-colors"
                      >
                        <ExternalLink size={9} />
                        {t('root.feasibility.docs')}
                      </a>
                    ))}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <p className="text-[11px] text-zinc-400">{t('root.feasibility.noMethod')}</p>
          )}
          <p className="text-[10px] text-zinc-600 border-t border-zinc-800/50 pt-2">{t('root.feasibility.disclaimer')}</p>
        </section>
      )}

      {/* ============ Root manager + modules ============ */}
      {activeDevice && (
        <section className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
          <CardHeader
            icon={<Package size={14} />}
            title={t('root.managerTitle')}
            right={
              <div className="flex flex-wrap gap-1.5">
                {(rootStatus?.managers || []).map((m) => (
                  <button
                    key={m.package}
                    onClick={() => openManager(m.name)}
                    className="flex items-center gap-1 px-2 py-0.5 rounded border border-zinc-700 text-[9px] font-black uppercase tracking-widest text-zinc-400 hover:text-primary hover:border-primary/40 transition-colors"
                  >
                    <Rocket size={10} />
                    {t('root.openManager', { manager: m.name })}
                  </button>
                ))}
              </div>
            }
          />
          {(rootStatus?.managers || []).length === 0 && (
            <p className="text-[11px] text-zinc-600">{t('root.noManagerDetected')}</p>
          )}
          {modulesError && <p className="text-[10px] font-bold text-amber-400">{t('root.modulesNeedRoot')}</p>}
          {modules && (
            <div className="space-y-1.5">
              {modules.length === 0 ? (
                <p className="text-[11px] text-zinc-600">{t('root.noModules')}</p>
              ) : (
                modules.map((m, i) => (
                  <div key={m.id || i} className="flex items-center gap-2.5 p-2 rounded-lg border border-zinc-800/60 bg-zinc-950/30">
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-bold text-zinc-200 truncate">{m.name || m.id}</div>
                      {m.version && <div className="text-[9px] text-zinc-500">v{m.version}</div>}
                      {m.description && <div className="text-[9px] text-zinc-600 truncate" title={m.description}>{m.description}</div>}
                    </div>
                    <span className={`text-[8px] font-black uppercase tracking-tighter px-1 py-0.5 rounded border ${
                      m.enabled
                        ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-400'
                        : 'bg-zinc-800 border-zinc-700 text-zinc-500'
                    }`}>
                      {m.enabled ? t('root.enabled') : t('root.disabled')}
                    </span>
                  </div>
                ))
              )}
            </div>
          )}
          {rooted && !modules && !modulesError && (
            <button
              onClick={loadModules}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-zinc-700 text-[9px] font-black uppercase tracking-widest text-zinc-400 hover:text-zinc-200 hover:border-zinc-500 transition-colors"
            >
              <ListChecks size={11} />
              {t('root.loadModules')}
            </button>
          )}
        </section>
      )}

      {/* ============ Performance Optimization ============ */}
      {activeDevice && (
        <section className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
          <CardHeader
            icon={<Zap size={14} />}
            title={t('root.performance.title')}
            right={
              <button
                role="switch"
                aria-checked={perfEnabled}
                onClick={togglePerformance}
                disabled={perfBusy}
                className={`relative w-10 h-5 rounded-full border transition-colors ${
                  perfEnabled ? 'bg-primary/30 border-primary/60' : 'bg-zinc-800 border-zinc-700'
                } disabled:opacity-50`}
              >
                <span className={`absolute top-0.5 h-3.5 w-3.5 rounded-full transition-all ${
                  perfEnabled ? 'left-5 bg-primary' : 'left-0.5 bg-zinc-500'
                }`} />
              </button>
            }
          />

          {perfEnabled ? (
            <>
              <div className="flex flex-wrap gap-1.5">
                {PERF_PROFILES.map((p) => (
                  <button
                    key={p}
                    onClick={() => selectProfile(p)}
                    disabled={perfBusy}
                    className={`px-2.5 py-1 rounded-lg border text-[9px] font-black uppercase tracking-widest transition-colors disabled:opacity-50 ${
                      perfProfile === p
                        ? 'bg-primary/10 border-primary/40 text-primary'
                        : 'border-zinc-700 text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    {t(`root.performance.profile.${p}`)}
                  </button>
                ))}
              </div>

              {capabilities && !capabilities.error && (
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-x-6 gap-y-2 text-[10px] text-zinc-500">
                  <span className="flex items-center gap-1.5">
                    <Cpu size={11} className="text-primary" />
                    {capabilities.cpu_count ? t('root.performance.cpus', { n: capabilities.cpu_count }) : ''}
                  </span>
                  {capabilities.governor && (
                    <span>{t('root.performance.governor')}: <span className="text-zinc-300 font-bold">{capabilities.governor}</span></span>
                  )}
                  {capabilities.zram_mb != null && (
                    <span>{t('root.performance.zram')}: <span className="text-zinc-300 font-bold">{capabilities.zram_mb} MB</span></span>
                  )}
                  {capabilities.fixed_perf_supported && (
                    <span className="text-emerald-400">{t('root.performance.fixedPerfSupported')}</span>
                  )}
                </div>
              )}

              {perfProfile === 'custom' && (
                <div className="p-2.5 rounded-lg border border-zinc-800/60 bg-zinc-950/30 space-y-2">
                  <p className="text-[10px] text-zinc-500">{t('root.performance.customHint')}</p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => applyProfile('balanced')}
                      disabled={perfBusy}
                      className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-zinc-700 text-[9px] font-black uppercase tracking-widest text-zinc-400 hover:text-zinc-200 transition-colors disabled:opacity-50"
                    >
                      <Power size={11} />
                      {t('root.performance.applyCustom')}
                    </button>
                  </div>
                </div>
              )}

              {perfResult && !perfResult.error && (
                <div className="space-y-1.5 p-2.5 rounded-lg border border-zinc-800/60 bg-zinc-950/30">
                  <div className="text-[9px] font-black uppercase tracking-tighter text-zinc-500">{t('root.performance.results')}</div>
                  {(perfResult.applied || []).map((a) => (
                    <div key={a.key} className="flex items-center gap-2 text-[10px] text-zinc-400">
                      <span className="font-bold text-zinc-300">{a.key}</span>
                      <span className="text-zinc-600">{a.before ?? '—'} → {a.after ?? '—'}</span>
                      <span className={`ml-auto text-[8px] font-black uppercase px-1 py-0.5 rounded border ${
                        a.verified ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-400' : 'bg-amber-500/10 border-amber-500/40 text-amber-400'
                      }`}>
                        {a.verified ? t('root.performance.verified') : t('root.performance.unverified')}
                      </span>
                    </div>
                  ))}
                  {(perfResult.skipped || []).map((s) => (
                    <div key={s.key} className="text-[10px] text-zinc-600">
                      {s.key}: {t('root.performance.skipped')} — {s.reason}
                    </div>
                  ))}
                </div>
              )}
              {perfResult?.error && (
                <p className="text-[10px] font-bold text-red-400" role="alert">{perfResult.message}</p>
              )}
            </>
          ) : (
            <p className="text-[11px] text-zinc-600">{t('root.performance.description')}</p>
          )}
        </section>
      )}

      {/* ============ Victor module ============ */}
      {activeDevice && (
        <section className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
          <CardHeader
            icon={<Power size={14} />}
            title={t('root.victor.title')}
            right={
              <button
                role="switch"
                aria-checked={victorInstalled}
                onClick={() => {
                  if (victorInstalled) setConfirmVictorRemove(true);
                }}
                disabled={!activeDevice}
                className={`relative w-10 h-5 rounded-full border transition-colors ${
                  victorInstalled ? 'bg-primary/30 border-primary/60' : 'bg-zinc-800 border-zinc-700'
                }`}
                title={victorInstalled ? t('root.victor.removeHint') : t('root.victor.installDisabledTitle')}
              >
                <span className={`absolute top-0.5 h-3.5 w-3.5 rounded-full transition-all ${
                  victorInstalled ? 'left-5 bg-primary' : 'left-0.5 bg-zinc-500'
                }`} />
              </button>
            }
          />

          {victorInstalled ? (
            <>
              <p className="text-[11px] text-zinc-300">
                <span className="font-bold">{victor?.name || 'Victor'}</span>
                {victor?.version ? ` · v${victor.version}` : ''} — {t('root.victor.installedActive')}
              </p>
              <button
                onClick={() => setConfirmVictorRemove(true)}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-red-500/40 text-[9px] font-black uppercase tracking-widest text-red-400 hover:bg-red-500/10 transition-colors"
              >
                <Trash2 size={11} />
                {t('root.victor.remove')}
              </button>
            </>
          ) : (
            <div className="space-y-3">
              <p className="text-[11px] text-zinc-500 leading-relaxed">{t('root.victor.unverifiedNotice')}</p>
              <div className="space-y-1.5">
                <label className="text-[9px] font-black uppercase tracking-tighter text-zinc-500">
                  {t('root.victor.officialSource')}
                </label>
                <input
                  type="text"
                  value={victorSource}
                  onChange={(e) => saveVictorSource(e.target.value)}
                  placeholder="https://…"
                  className="w-full bg-zinc-950/40 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-200 placeholder-zinc-600 focus:outline-none focus:border-primary/50"
                />
              </div>
              <div className="flex items-start gap-2 p-2.5 rounded-lg border border-amber-500/30 bg-amber-500/5">
                <AlertTriangle size={12} className="text-amber-400 mt-0.5 shrink-0" />
                <p className="text-[10px] text-amber-300/90 leading-relaxed">{t('root.victor.installDisabled')}</p>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Victor removal confirmation — mirrors ThemedModal usage patterns */}
      {confirmVictorRemove && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4" role="dialog" aria-modal="true">
          <div className="glass p-5 rounded-xl border border-zinc-800 bg-zinc-900/90 max-w-sm w-full space-y-4">
            <h4 className="text-sm font-black text-zinc-100">{t('root.victor.confirmTitle')}</h4>
            <p className="text-[11px] text-zinc-400 leading-relaxed">{t('root.victor.confirmBody')}</p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setConfirmVictorRemove(false)}
                className="px-3 py-1.5 rounded-lg border border-zinc-700 text-[10px] font-black uppercase tracking-widest text-zinc-400 hover:text-zinc-200 transition-colors"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={removeVictor}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/50 bg-red-500/10 text-[10px] font-black uppercase tracking-widest text-red-400 hover:bg-red-500/20 transition-colors"
              >
                <RotateCcw size={11} />
                {t('root.victor.confirmRemove')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
