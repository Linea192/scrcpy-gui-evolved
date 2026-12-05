import React from 'react';
import { Smartphone, RefreshCw, Battery, BatteryCharging, Cpu, Maximize, Gauge, Fingerprint, Wrench, Wifi, Usb, MonitorSmartphone } from 'lucide-react';
import { useI18n } from '../i18n';

interface HomeDashboardProps {
  activeDevice: string;
  customPath?: string;
  deviceLabel?: string;
}

interface DeviceOverview {
  error?: boolean;
  message?: string;
  connection?: string;
  manufacturer?: string;
  brand?: string;
  model?: string;
  codename?: string;
  android_version?: string;
  sdk_version?: string;
  security_patch?: string;
  build_id?: string;
  build_type?: string;
  abi?: string;
  serial_prop?: string;
  battery?: { level: number | null; charging: boolean | null; powered: boolean | null };
  display?: { resolution: string | null; density: string | null };
}

function Stat({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="flex items-center gap-2.5 min-w-0">
      <span className="text-primary shrink-0">{icon}</span>
      <div className="min-w-0">
        <div className="text-[8px] font-black uppercase tracking-tighter text-zinc-500">{label}</div>
        <div className="text-[11px] font-bold text-zinc-200 truncate" title={value}>{value}</div>
      </div>
    </div>
  );
}

/**
 * Home tab: the real device dashboard. Every value shown comes from the
 * device itself via `get_device_overview` (getprop + dumpsys battery + wm
 * size/density) — nothing is invented, and missing facts simply render as
 * "—".
 */
export default function HomeDashboard({ activeDevice, customPath, deviceLabel }: HomeDashboardProps) {
  const { t } = useI18n();
  const [data, setData] = React.useState<DeviceOverview | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const refresh = React.useCallback(async () => {
    if (!activeDevice) return;
    setLoading(true);
    setError(null);
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const res: DeviceOverview = await invoke('get_device_overview', {
        device: activeDevice,
        customPath: customPath ?? null,
      });
      if (res.error) {
        setError(res.message || 'device lookup failed');
        setData(null);
      } else {
        setData(res);
      }
    } catch (e) {
      setError(String(e));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [activeDevice, customPath]);

  React.useEffect(() => {
    // Auto-refresh whenever the selected device changes (spec: device info
    // display follows the active device), and once on mount.
    refresh();
  }, [refresh]);

  if (!activeDevice) {
    return (
      <div className="glass p-6 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md flex flex-col items-center justify-center gap-3 text-center min-h-64">
        <Smartphone size={32} className="text-zinc-600" />
        <p className="text-sm font-bold text-zinc-400">{t('home.noDevice')}</p>
        <p className="text-[11px] text-zinc-600 max-w-72">{t('home.noDeviceHint')}</p>
      </div>
    );
  }

  const battery = data?.battery;
  const batteryLevel = battery?.level ?? null;
  const charging = battery?.charging ?? null;

  return (
    <div className="space-y-6">
      {/* Device identity hero */}
      <div className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-zinc-800/50 pb-2">
          <h2 className="text-[11px] font-black uppercase tracking-widest flex items-center gap-2 text-zinc-400">
            <Smartphone size={14} className="text-primary" />
            {t('home.overviewTitle')}
          </h2>
          <div className="flex gap-2 items-center ml-auto">
            <button
              onClick={refresh}
              disabled={loading}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-zinc-700 text-[9px] font-black uppercase tracking-widest text-zinc-400 hover:text-zinc-200 hover:border-zinc-500 transition-colors disabled:opacity-50"
            >
              <RefreshCw size={11} className={loading ? 'animate-spin' : ''} />
              {t('common.refresh')}
            </button>
          </div>
        </div>

        {error && (
          <p className="text-[11px] font-bold text-red-400" role="alert">{error}</p>
        )}

        <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
          <div className="text-2xl font-black text-zinc-100">
            {data?.model || deviceLabel || (loading ? t('common.loading') : '—')}
          </div>
          <div className="text-[11px] font-bold text-zinc-500">
            {data ? [data.manufacturer, data.codename].filter(Boolean).join(' · ') : ''}
          </div>
          <div className="ml-auto flex items-center gap-2">
            {data?.connection && (
              <span className="flex items-center gap-1 text-[9px] font-black uppercase tracking-tighter px-1.5 py-0.5 rounded border bg-primary/10 border-primary/40 text-primary">
                {data.connection === 'wireless'
                  ? <><Wifi size={10} />{t('home.wireless')}</>
                  : data.connection === 'emulator'
                    ? <><MonitorSmartphone size={10} />{t('home.emulatorConn')}</>
                    : <><Usb size={10} />{t('home.usb')}</>}
              </span>
            )}
            {data?.android_version && (
              <span className="text-[9px] font-black uppercase tracking-tighter px-1.5 py-0.5 rounded border border-zinc-700 text-zinc-400">
                Android {data.android_version}
              </span>
            )}
          </div>
        </div>

        {/* Battery */}
        <div className="space-y-1.5">
          <div className="flex justify-between items-center h-4">
            <div className="flex items-center gap-1.5">
              <label className="text-[9px] font-black text-zinc-500 uppercase tracking-tighter">{t('home.battery')}</label>
            </div>
            <span className={`text-[10px] font-black tabular-nums flex items-center gap-1 ${charging ? 'text-primary' : 'text-zinc-300'}`}>
              {charging === null ? '—' : charging ? <BatteryCharging size={11} /> : <Battery size={11} />}
              {batteryLevel === null ? (loading ? '' : '—') : `${batteryLevel}%`}
            </span>
          </div>
          <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-500 ${batteryLevel === null ? '' : batteryLevel <= 15 ? 'bg-red-500' : charging ? 'bg-primary' : 'bg-zinc-500'}`}
              style={{ width: `${Math.max(0, Math.min(100, batteryLevel ?? 0))}%` }}
            />
          </div>
        </div>
      </div>

      {/* Spec grid */}
      <div className="glass p-4 rounded-xl border border-zinc-800 bg-zinc-900/40 backdrop-blur-md space-y-4">
        <h3 className="text-[10px] font-black uppercase text-zinc-400 tracking-widest flex items-center gap-2 border-b border-zinc-800/50 pb-2">
          <Fingerprint size={12} className="text-primary" />
          {t('home.specsTitle')}
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-x-6 gap-y-4">
          <Stat icon={<Cpu size={13} />} label={t('home.architecture')} value={data?.abi || '—'} />
          <Stat icon={<Maximize size={13} />} label={t('home.resolution')} value={data?.display?.resolution || '—'} />
          <Stat icon={<Gauge size={13} />} label={t('home.density')} value={data?.display?.density ? `${data.display.density} dpi` : '—'} />
          <Stat icon={<Wrench size={13} />} label={t('home.build')} value={data?.build_id || '—'} />
          <Stat icon={<Fingerprint size={13} />} label={t('home.securityPatch')} value={data?.security_patch || '—'} />
          <Stat icon={<Smartphone size={13} />} label={t('home.sdk')} value={data?.sdk_version ? `API ${data.sdk_version}` : '—'} />
        </div>
        {data?.build_type && (
          <p className="text-[10px] text-zinc-600">
            {t('home.buildType')}: <span className="font-bold text-zinc-400">{data.build_type}</span>
            {data.serial_prop ? ` · ${t('home.serial')}: ${data.serial_prop}` : ''}
          </p>
        )}
      </div>
    </div>
  );
}
