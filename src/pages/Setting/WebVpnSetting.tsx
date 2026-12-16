import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '../../bridge';
import { useConfig } from '../../context/ConfigContext';
import { useDelayedBusy } from '../../hooks/useDelayedBusy';
import type { NetworkMode, NetworkStatus } from '../../model';
import ActionButton from '../../components/ActionButton';
import WebVpnDialog from '../../components/WebVpnDialog';
import SettingField from './SettingField';
import { LoadingOutlined, ReloadOutlined } from '@ant-design/icons';
import { Select, Switch } from 'antd';

export default function WebVpnSetting({ active }: { active: boolean }) {
  const { config, ready, isSaving, updateConfigField } = useConfig();
  const savingSettings = useDelayedBusy(isSaving());
  const [status, setStatus] = useState<NetworkStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const requestId = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const refresh = useCallback(async (probe = false) => {
    const id = ++requestId.current;
    setLoading(true);
    try {
      const next = probe ? await invoke<NetworkStatus>('detect_network') : await invoke<NetworkStatus>('get_network_status');
      if (mounted.current && id === requestId.current) {
        setStatus(next);
        setError(null);
      }
    } catch (err) {
      if (mounted.current && id === requestId.current) setError(String(err));
    } finally {
      if (mounted.current && id === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) void refresh(false);
  }, [active, refresh]);

  // Reflect runtime WebVPN changes made on the login page when entering Settings.
  useEffect(() => {
    if (!active || !ready) return;
    void refresh(false);
  }, [active, ready, refresh]);

  const modeOptions: { value: NetworkMode; label: string }[] = [
    { value: 'auto', label: '自动（推荐）' },
    { value: 'direct', label: '仅直连' },
    { value: 'webvpn', label: '始终使用 WebVPN' },
  ];
  const currentMode: NetworkMode = (config.network_mode as NetworkMode) ?? 'auto';
  const networkLabel = status === null ? '读取中…' : status.error ? '检测失败' : status.in_campus === true ? '校内网络' : status.in_campus === false ? '校外网络' : '未知';
  const webvpnState = status?.webvpn.connected ? `已连接${status.webvpn.username ? ` · ${status.webvpn.username}` : ''}` : '未连接';
  const saved = status?.webvpn.saved_username;

  if (!active) return null;

  return <div className="webvpn-settings">
    <SettingField label="网络模式" htmlFor="network-mode" description="决定如何访问学在浙大、智云课堂等校内服务。更改会在下次请求时生效。">
      {descriptionId => <Select id="network-mode" className="settings-extension-control" aria-describedby={descriptionId}
        disabled={savingSettings} value={currentMode}
        options={modeOptions}
        onChange={value => void updateConfigField('network_mode', value)} />}
    </SettingField>
    <SettingField label="当前网络环境" description={`${networkLabel}${status?.error ? `（${status.error}）` : ''}`}>
      {descriptionId => <ActionButton aria-describedby={descriptionId} disabled={loading} aria-busy={loading} onClick={() => void refresh(true)}>
        {loading ? <LoadingOutlined spin aria-hidden="true" /> : <ReloadOutlined aria-hidden="true" />}重新检测
      </ActionButton>}
    </SettingField>
    <SettingField label="WebVPN 连接" description={`${webvpnState}${saved ? ` · 已保存凭据（${saved}）` : ''}`}>
      {descriptionId => <ActionButton variant={status?.webvpn.connected ? 'secondary' : 'primary'} aria-describedby={descriptionId}
        disabled={loading} onClick={() => { setDialogOpen(true); void refresh(false); }}>
        {status?.webvpn.connected ? '管理连接' : '登录 WebVPN'}
      </ActionButton>}
    </SettingField>
    <SettingField label="登录后自动连接 WebVPN" description="校外使用自动模式时，启动后尝试使用已保存的 WebVPN 凭据连接。">
      {descriptionId => <Switch aria-label="登录后自动连接 WebVPN" aria-describedby={descriptionId}
        disabled={savingSettings} checked={config.webvpn_auto_connect}
        onChange={value => void updateConfigField('webvpn_auto_connect', value)} />}
    </SettingField>
    <SettingField label="会话失效时自动重新连接" description="WebVPN 票据过期时自动使用已保存凭据重新登录。若账号启用了二次验证，建议关闭。">
      {descriptionId => <Switch aria-label="会话失效时自动重新连接" aria-describedby={descriptionId}
        disabled={savingSettings} checked={config.webvpn_auto_reconnect}
        onChange={value => void updateConfigField('webvpn_auto_reconnect', value)} />}
    </SettingField>
    {error && <p className="setting-field-error" role="alert">{error}</p>}
    <p className="webvpn-settings-hint">
      WebVPN 使用上网账号（校园网 / VPN 账号）和对应密码，与统一身份认证账号密码不同。登录 WebVPN 后，课程、成绩、待办等请求会自动经 WebVPN 转发。
      同一终端请勿同时运行 RVPN 与 WebVPN，以免访问失败。
    </p>
    <WebVpnDialog
      open={dialogOpen}
      status={status}
      onClose={() => setDialogOpen(false)}
      onStatusChange={next => { if (mounted.current) setStatus(next); }}
      onConnected={() => { setDialogOpen(false); void refresh(false); }}
    />
  </div>;
}
