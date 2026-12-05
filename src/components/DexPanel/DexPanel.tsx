import React from 'react';
import {
  MonitorPlay, Play, Square, FolderOpen, Folder, File, ArrowUp,
  Search, Plus, Trash2, Download, Upload, Volume2, VolumeX, Volume1,
  SkipBack, SkipForward, Pause, Music, RefreshCw, X, Power,
} from 'lucide-react';
import { save, open as openFileDialog } from '@tauri-apps/plugin-dialog';
import { useI18n } from '../../i18n';
import { ScrcpyConfig } from '../../hooks/useScrcpy';

export interface DexPanelProps {
  activeDevice: string;
  customPath?: string;
  config: ScrcpyConfig;
  setConfig: React.Dispatch<React.SetStateAction<ScrcpyConfig>>;
  runScrcpy: (config: ScrcpyConfig) => Promise<void>;
  stopScrcpy: (device: string) => Promise<void>;
  runningDevices: string[];
}

interface DexFileEntry {
  name: string;
  kind: 'dir' | 'file' | 'link' | string;
  size: number;
}

const DISPLAY_PRESETS: { label: string; w: number; h: number }[] = [
  { label: '1920 × 1080', w: 1920, h: 1080 },
  { label: '1600 × 900', w: 1600, h: 900 },
  { label: '1280 × 720', w: 1280, h: 720 },
];

const DPI_OPTIONS = [160, 240, 320];

function formatSize(bytes: number): string {
  if (bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u += 1;
  }
  return `${v.toFixed(v >= 10 || u === 0 ? 0 : 1)} ${units[u]}`;
}

async function invokeJson<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke(cmd, args) as Promise<T>;
}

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

/**
 * DEX tab: an Android desktop experience built from the same engine the app
 * already ships — scrcpy's virtual display (`--new-display`), driven through
 * the existing run_scrcpy machinery — plus real services around it: an app
 * launcher onto the virtual display, media transport controls and a
 * shared-storage file manager.
 *
 * Honest scope: this tab launches the desktop workspace, apps on it and
 * controls media/files. Multi-window per-app views depend on what the
 * connected Android build and each app actually support; every launch
 * reports which display it landed on, so nothing pretends support that is
 * not there.
 */
export default function DexPanel({
  activeDevice, customPath, config, setConfig, runScrcpy, stopScrcpy, runningDevices,
}: DexPanelProps) {
  const { t } = useI18n();

  const dexRunning = activeDevice ? runningDevices.includes(activeDevice) : false;

  // ---- Virtual display ----
  const vdWidth = config.vdWidth || 1920;
  const vdHeight = config.vdHeight || 1080;
  const vdDpi = config.vdDpi || 160;

  const enableDex = async () => {
    if (!activeDevice || dexRunning) return;
    setConfig((prev) => ({ ...prev, vdWidth, vdHeight, vdDpi, stayAwake: true }));
    await runScrcpy({
      ...config,
      device: activeDevice,
      sessionMode: 'desktop',
      vdWidth,
      vdHeight,
      vdDpi,
      stayAwake: true,
    });
  };

  const disableDex = async () => {
    if (!activeDevice) return;
    await stopScrcpy(activeDevice);
  };

  // ---- App launcher ----
  const [apps, setApps] = React.useState<string[] | null>(null);
  const [appsLoading, setAppsLoading] = React.useState(false);
  const [appSearch, setAppSearch] = React.useState('');
  const [launchNote, setLaunchNote] = React.useState<string | null>(null);

  const refreshApps = React.useCallback(async () => {
    if (!activeDevice) return;
    setAppsLoading(true);
    try {
      const res = await invokeJson<{ error?: boolean; packages?: string[] }>('list_installed_apps', {
        device: activeDevice,
        customPath: customPath ?? null,
      });
      setApps(res.error ? null : (res.packages || []));
    } catch (e) {
      console.error(e);
      setApps(null);
    } finally {
      setAppsLoading(false);
    }
  }, [activeDevice, customPath]);

  React.useEffect(() => {
    // The launcher list is per-device; drop it whenever the device changes.
    setApps(null);
    setLaunchNote(null);
  }, [activeDevice]);

  const launchApp = async (pkg: string) => {
    if (!activeDevice) return;
    setLaunchNote(null);
    try {
      const res = await invokeJson<{
        error?: boolean; message?: string; launched_on_virtual_display?: boolean; display_id?: number | null;
      }>('launch_app_on_display', { device: activeDevice, package: pkg, customPath: customPath ?? null });
      if (res.error) {
        setLaunchNote(res.message || t('dex.launchFailed'));
      } else {
        setLaunchNote(res.launched_on_virtual_display
          ? t('dex.launchedOnDisplay', { id: String(res.display_id) })
          : t('dex.launchedOnMain'));
      }
    } catch (e) {
      setLaunchNote(String(e));
    }
  };

  const stopApp = async (pkg: string) => {
    if (!activeDevice) return;
    try {
      await invokeJson('stop_app', { device: activeDevice, package: pkg, customPath: customPath ?? null });
    } catch (e) {
      console.error(e);
    }
  };

  const filteredApps = React.useMemo(() => {
    if (!apps) return [];
    const q = appSearch.trim().toLowerCase();
    return q ? apps.filter((a) => a.toLowerCase().includes(q)) : apps;
  }, [apps, appSearch]);

  // ---- Media ----
  const [nowPlaying, setNowPlaying] = React.useState<string | null>(null);

  const media = async (action: string) => {
    if (!activeDevice) return;
    try {
      await invokeJson('media_dispatch', { device: activeDevice, action, customPath: customPath ?? null });
    } catch (e) {
      console.error(e);
    }
  };

  const volume = async (action: string) => {
    if (!activeDevice) return;
    try {
      await invokeJson('set_media_volume', { device: activeDevice, action, customPath: customPath ?? null });
    } catch (e) {
      console.error(e);
    }
  };

  const refreshNowPlaying = async () => {
    if (!activeDevice) return;
    try {
      const res = await invokeJson<{ error?: boolean; active?: boolean; title?: string }>('get_media_session', {
        device: activeDevice,
        customPath: customPath ?? null,
      });
      setNowPlaying(res.active && res.title ? res.title : null);
    } catch {
      setNowPlaying(null);
    }
  };

  // ---- File manager ----
  const [fmPath, setFmPath] = React.useState('/sdcard');
  const [fmParent, setFmParent] = React.useState<string>('');
  const [fmEntries, setFmEntries] = React.useState<DexFileEntry[] | null>(null);
  const [fmLoading, setFmLoading] = React.useState(false);
  const [fmError, setFmError] = React.useState<string | null>(null);
  const [fmNewName, setFmNewName] = React.useState('');
  const [fmConfirmDelete, setFmConfirmDelete] = React.useState<DexFileEntry | null>(null);

  const fmList = React.useCallback(async (dir: string) => {
    if (!activeDevice) return;
    setFmLoading(true);
    setFmError(null);
    try {
      const res = await invokeJson<{ error?: boolean; message?: string; entries?: DexFileEntry[]; parent?: string }>('dex_list_dir', {
        device: activeDevice,
        path: dir,
        customPath: customPath ?? null,
      });
      if (res.error) {
        setFmError(res.message || t('dex.fm.listFailed'));
        setFmEntries(null);
      } else {
        setFmPath(dir);
        // The backend resolves and returns the parent directory (it rejects
        // `..` on purpose — every path stays a validated, absolute
        // shared-storage path), so "up" navigation uses that field.
        setFmParent(res.parent || '');
        setFmEntries(res.entries || []);
      }
    } catch (e) {
      setFmError(String(e));
      setFmEntries(null);
    } finally {
      setFmLoading(false);
    }
  }, [activeDevice, customPath, t]);

  React.useEffect(() => {
    if (activeDevice) fmList('/sdcard');
    else { setFmEntries(null); setFmError(null); }
  }, [activeDevice, fmList]);

  const fmDelete = async (entry: DexFileEntry) => {
    if (!activeDevice) return;
    try {
      const target = `${fmPath}/${entry.name}`;
      const res = await invokeJson<{ error?: boolean; message?: string }>('dex_delete', {
        device: activeDevice,
        path: target,
        recursive: entry.kind === 'dir',
        customPath: customPath ?? null,
      });
      if (res.error) setFmError(res.message || t('dex.fm.deleteFailed'));
    } catch (e) {
      setFmError(String(e));
    } finally {
      setFmConfirmDelete(null);
      fmList(fmPath);
    }
  };

  const fmMkdir = async () => {
    if (!activeDevice || !fmNewName.trim()) return;
    try {
      const res = await invokeJson<{ error?: boolean; message?: string }>('dex_mkdir', {
        device: activeDevice,
        path: `${fmPath}/${fmNewName.trim()}`,
        customPath: customPath ?? null,
      });
      if (res.error) setFmError(res.message || t('dex.fm.mkdirFailed'));
      else setFmNewName('');
    } catch (e) {
      setFmError(String(e));
    } finally {
      fmList(fmPath);
    }
  };

  const fmDownload = async (entry: DexFileEntry) => {
    if (!activeDevice) return;
    const target = await save({ defaultPath: entry.name });
    if (!target || typeof target !== 'string') return;
    try {
      const res = await invokeJson<{ error?: boolean; message?: string }>('dex_pull_file', {
        device: activeDevice,
        remote: `${fmPath}/${entry.name}`,
        local: target,
        customPath: customPath ?? null,
      });
      if (res.error) setFmError(res.message || t('dex.fm.pullFailed'));
    } catch (e) {
      setFmError(String(e));
    }
  };

  const fmUpload = async () => {
    if (!activeDevice) return;
    const selected = await openFileDialog({ multiple: true });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    for (const p of paths) {
      try {
        // push_file installs the file to the device's Download folder
        // (see commands.rs) and streams progress events.
        await invokeJson('push_file', { device: activeDevice, path: p, customPath: customPath ?? null });
      } catch (e) {
        console.error(e);
      }
    }
    fmList(fmPath);
  };

  const smallBtn = 'flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-700 text-[9px] font-black uppercase tracking-widest text-zinc-400 hover:text-zinc-200 hover:border-zinc-500 transition-colors disabled:opacity-50';

  return (
    <div className="space-y-6">
      {/* ============ Enable DEX master toggle ============ */}
      <section className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
        <CardHeader
          icon={<MonitorPlay size={14} />}
          title={t('dex.title')}
          right={
            <div className="flex items-center gap-2">
              {dexRunning && (
                <span className="text-[9px] font-black uppercase tracking-widest px-1.5 py-0.5 rounded border bg-emerald-500/10 border-emerald-500/40 text-emerald-400">
                  {t('dex.running')}
                </span>
              )}
              <button
                role="switch"
                aria-checked={dexRunning}
                onClick={dexRunning ? disableDex : enableDex}
                disabled={!activeDevice}
                className={`relative w-10 h-5 rounded-full border transition-colors ${
                  dexRunning ? 'bg-primary/30 border-primary/60' : 'bg-zinc-800 border-zinc-700'
                } disabled:opacity-50`}
                title={dexRunning ? t('dex.stopHint') : t('dex.startHint')}
              >
                <span className={`absolute top-0.5 h-3.5 w-3.5 rounded-full transition-all ${
                  dexRunning ? 'left-5 bg-primary' : 'left-0.5 bg-zinc-500'
                }`} />
              </button>
            </div>
          }
        />

        {!activeDevice ? (
          <p className="text-[11px] text-zinc-600">{t('dex.noDevice')}</p>
        ) : (
          <>
            <p className="text-[11px] text-zinc-500 leading-relaxed">{t('dex.description')}</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <label className="text-[9px] font-black uppercase tracking-tighter text-zinc-500">{t('dex.workspaceSize')}</label>
                <div className="flex flex-wrap gap-1.5">
                  {DISPLAY_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      onClick={() => setConfig((prev) => ({ ...prev, vdWidth: p.w, vdHeight: p.h }))}
                      className={`px-2 py-0.5 rounded border text-[9px] font-black uppercase tracking-tighter transition-colors ${
                        vdWidth === p.w && vdHeight === p.h
                          ? 'bg-primary/10 border-primary/40 text-primary'
                          : 'border-zinc-700 text-zinc-500 hover:text-zinc-300'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-[9px] font-black uppercase tracking-tighter text-zinc-500">{t('dex.dpi')}</label>
                <div className="flex flex-wrap gap-1.5">
                  {DPI_OPTIONS.map((d) => (
                    <button
                      key={d}
                      onClick={() => setConfig((prev) => ({ ...prev, vdDpi: d }))}
                      className={`px-2 py-0.5 rounded border text-[9px] font-black uppercase tracking-tighter transition-colors ${
                        vdDpi === d
                          ? 'bg-primary/10 border-primary/40 text-primary'
                          : 'border-zinc-700 text-zinc-500 hover:text-zinc-300'
                      }`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-[9px] font-black uppercase tracking-tighter text-zinc-500">{t('dex.customSize')}</label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number" min={480} max={3840}
                    value={vdWidth}
                    onChange={(e) => setConfig((prev) => ({ ...prev, vdWidth: Math.max(480, Math.min(3840, parseInt(e.target.value) || 1920)) }))}
                    className="w-20 bg-zinc-950/40 border border-zinc-800 rounded-lg px-2 py-1 text-[11px] text-zinc-200 focus:outline-none focus:border-primary/50"
                  />
                  <span className="text-zinc-600 text-[10px]">×</span>
                  <input
                    type="number" min={320} max={2160}
                    value={vdHeight}
                    onChange={(e) => setConfig((prev) => ({ ...prev, vdHeight: Math.max(320, Math.min(2160, parseInt(e.target.value) || 1080)) }))}
                    className="w-20 bg-zinc-950/40 border border-zinc-800 rounded-lg px-2 py-1 text-[11px] text-zinc-200 focus:outline-none focus:border-primary/50"
                  />
                </div>
              </div>
            </div>
            {!dexRunning && (
              <button
                onClick={enableDex}
                disabled={!activeDevice}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/15 border border-primary/40 text-[10px] font-black uppercase tracking-widest text-primary hover:bg-primary/25 transition-colors disabled:opacity-50"
              >
                <Power size={11} />
                {t('dex.start')}
              </button>
            )}
          </>
        )}
      </section>

      {/* ============ App launcher ============ */}
      {activeDevice && (
        <section className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
          <CardHeader
            icon={<Play size={14} />}
            title={t('dex.launcher.title')}
            right={
              <button onClick={refreshApps} disabled={appsLoading} className={smallBtn}>
                <RefreshCw size={11} className={appsLoading ? 'animate-spin' : ''} />
                {t('common.refresh')}
              </button>
            }
          />
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search size={11} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-600" />
              <input
                type="text"
                value={appSearch}
                onChange={(e) => setAppSearch(e.target.value)}
                placeholder={t('dex.launcher.search')}
                className="w-full bg-zinc-950/40 border border-zinc-800 rounded-lg pl-7 pr-2.5 py-1.5 text-[11px] text-zinc-200 placeholder-zinc-600 focus:outline-none focus:border-primary/50"
              />
            </div>
          </div>
          {launchNote && <p className="text-[10px] text-zinc-500">{launchNote}</p>}
          {apps === null ? (
            <p className="text-[11px] text-zinc-600">{t('dex.launcher.emptyHint')}</p>
          ) : filteredApps.length === 0 ? (
            <p className="text-[11px] text-zinc-600">{t('dex.launcher.noResults')}</p>
          ) : (
            <div className="max-h-64 overflow-y-auto custom-scrollbar space-y-1 pr-1">
              {filteredApps.map((pkg) => (
                <div key={pkg} className="flex items-center gap-2 p-1.5 rounded-lg border border-zinc-800/60 bg-zinc-950/30">
                  <span className="text-[10px] font-bold text-zinc-300 truncate flex-1" title={pkg}>{pkg}</span>
                  <button onClick={() => launchApp(pkg)} className="flex items-center gap-1 px-2 py-0.5 rounded border border-zinc-700 text-[8px] font-black uppercase tracking-tighter text-zinc-400 hover:text-primary hover:border-primary/40 transition-colors">
                    <Play size={9} />
                    {t('dex.launcher.launch')}
                  </button>
                  <button onClick={() => stopApp(pkg)} className="flex items-center gap-1 px-2 py-0.5 rounded border border-zinc-700 text-[8px] font-black uppercase tracking-tighter text-zinc-400 hover:text-red-400 hover:border-red-500/40 transition-colors">
                    <Square size={9} />
                    {t('dex.launcher.stop')}
                  </button>
                </div>
              ))}
            </div>
          )}
          {!dexRunning && apps !== null && (
            <p className="text-[10px] text-zinc-600">{t('dex.launcher.noDesktopNote')}</p>
          )}
        </section>
      )}

      {/* ============ Media controls ============ */}
      {activeDevice && (
        <section className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
          <CardHeader
            icon={<Music size={14} />}
            title={t('dex.media.title')}
            right={
              <button onClick={refreshNowPlaying} className={smallBtn}>
                <RefreshCw size={11} />
                {t('dex.media.nowPlayingRefresh')}
              </button>
            }
          />
          <p className="text-[11px] font-bold text-zinc-300 truncate">
            {nowPlaying ? `${t('dex.media.nowPlaying')}: ${nowPlaying}` : t('dex.media.noSession')}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <button onClick={() => media('previous')} className={smallBtn}><SkipBack size={11} /></button>
            <button onClick={() => media('play-pause')} className={smallBtn}><Play size={11} /><Pause size={11} /></button>
            <button onClick={() => media('next')} className={smallBtn}><SkipForward size={11} /></button>
            <div className="w-px h-4 bg-zinc-800 mx-1" />
            <button onClick={() => volume('down')} className={smallBtn}><Volume1 size={11} /></button>
            <button onClick={() => volume('up')} className={smallBtn}><Volume2 size={11} /></button>
            <button onClick={() => volume('mute')} className={smallBtn}><VolumeX size={11} /></button>
          </div>
          <p className="text-[10px] text-zinc-600">{t('dex.media.note')}</p>
        </section>
      )}

      {/* ============ File manager ============ */}
      {activeDevice && (
        <section className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
          <CardHeader
            icon={<FolderOpen size={14} />}
            title={t('dex.fm.title')}
            right={
              <button onClick={() => fmList(fmPath)} disabled={fmLoading} className={smallBtn}>
                <RefreshCw size={11} className={fmLoading ? 'animate-spin' : ''} />
                {t('common.refresh')}
              </button>
            }
          />
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={() => fmList('/sdcard')} className={smallBtn} title="/sdcard">
              <Folder size={10} /> /sdcard
            </button>
            <button
              onClick={() => fmParent && fmList(fmParent)}
              disabled={!fmParent}
              className={smallBtn}
              title={t('dex.fm.up')}
            >
              <ArrowUp size={10} />
            </button>
            <span className="text-[10px] font-bold text-zinc-400 truncate flex-1 min-w-0">{fmPath}</span>
            <div className="flex items-center gap-1">
              <input
                type="text"
                value={fmNewName}
                onChange={(e) => setFmNewName(e.target.value)}
                placeholder={t('dex.fm.newFolder')}
                className="w-32 bg-zinc-950/40 border border-zinc-800 rounded-lg px-2 py-1 text-[10px] text-zinc-200 placeholder-zinc-600 focus:outline-none focus:border-primary/50"
              />
              <button onClick={fmMkdir} disabled={!fmNewName.trim()} className={smallBtn}>
                <Plus size={10} />
              </button>
            </div>
            <button onClick={fmUpload} className={smallBtn}>
              <Upload size={10} />
              {t('dex.fm.upload')}
            </button>
          </div>
          {fmError && <p className="text-[10px] font-bold text-red-400" role="alert">{fmError}</p>}
          {fmEntries === null && !fmError && <p className="text-[11px] text-zinc-600">{t('dex.fm.empty')}</p>}
          {fmEntries && fmEntries.length === 0 && <p className="text-[11px] text-zinc-600">{t('dex.fm.emptyDir')}</p>}
          {fmEntries && fmEntries.length > 0 && (
            <div className="max-h-64 overflow-y-auto custom-scrollbar space-y-1 pr-1">
              {fmEntries.map((entry) => (
                <div key={entry.name} className="flex items-center gap-2 p-1.5 rounded-lg border border-zinc-800/60 bg-zinc-950/30">
                  <button
                    onClick={() => entry.kind === 'dir' && fmList(`${fmPath}/${entry.name}`)}
                    disabled={entry.kind !== 'dir'}
                    className="flex items-center gap-1.5 min-w-0 flex-1 text-left disabled:cursor-default group"
                  >
                    {entry.kind === 'dir'
                      ? <Folder size={12} className="text-primary shrink-0" />
                      : <File size={12} className="text-zinc-500 shrink-0" />}
                    <span className="text-[10px] font-bold text-zinc-300 truncate group-hover:text-primary transition-colors" title={entry.name}>
                      {entry.name}
                    </span>
                  </button>
                  <span className="text-[9px] text-zinc-600 tabular-nums">{entry.kind === 'dir' ? '' : formatSize(entry.size)}</span>
                  {entry.kind === 'file' && (
                    <button onClick={() => fmDownload(entry)} className="px-1.5 py-0.5 rounded border border-zinc-700 text-zinc-500 hover:text-primary hover:border-primary/40 transition-colors" title={t('dex.fm.download')}>
                      <Download size={9} />
                    </button>
                  )}
                  <button
                    onClick={() => setFmConfirmDelete(entry)}
                    className="px-1.5 py-0.5 rounded border border-zinc-700 text-zinc-500 hover:text-red-400 hover:border-red-500/40 transition-colors"
                    title={t('dex.fm.delete')}
                  >
                    <Trash2 size={9} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <p className="text-[10px] text-zinc-600 border-t border-zinc-800/50 pt-2">{t('dex.fm.scopeNote')}</p>
        </section>
      )}

      {/* File deletion confirmation */}
      {fmConfirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4" role="dialog" aria-modal="true">
          <div className="glass p-5 rounded-xl border border-zinc-800 bg-zinc-900/90 max-w-sm w-full space-y-4">
            <h4 className="text-sm font-black text-zinc-100">{t('dex.fm.confirmDeleteTitle')}</h4>
            <p className="text-[11px] text-zinc-400 leading-relaxed">
              {t('dex.fm.confirmDeleteBody', { name: fmConfirmDelete.name })}
              {fmConfirmDelete.kind === 'dir' ? ` ${t('dex.fm.confirmDeleteDir')}` : ''}
            </p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setFmConfirmDelete(null)} className={smallBtn}>{t('common.cancel')}</button>
              <button
                onClick={() => fmDelete(fmConfirmDelete)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/50 bg-red-500/10 text-[10px] font-black uppercase tracking-widest text-red-400 hover:bg-red-500/20 transition-colors"
              >
                <X size={11} />
                {t('dex.fm.confirmDelete')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
