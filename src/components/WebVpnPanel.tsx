import { useCallback, useEffect, useRef, useState } from 'react';
import { Form, Input, Switch } from 'antd';
import { LoadingOutlined, LockOutlined, NumberOutlined, UserOutlined } from '@ant-design/icons';
import { invoke } from '../bridge';
import ActionButton from './ActionButton';
import type { NetworkStatus, WebVpnLoginOutcome } from '../model';

export interface WebVpnPanelProps {
  status: NetworkStatus;
  onStatusChange?: (status: NetworkStatus) => void;
  /** Called after WebVPN becomes connected (used by dialogs to close and refresh). */
  onConnected?: () => void;
}

function errorMessage(error: unknown): string {
  const text = String(error);
  return text.replace(/^Error:\s*/, '');
}

function maskedPhone(phone: string | null): string {
  if (!phone) return '';
  if (phone.includes('*')) return phone;
  return phone.length >= 11 ? `${phone.slice(0, 3)}****${phone.slice(7)}` : phone;
}

export default function WebVpnPanel({ status, onStatusChange, onConnected }: WebVpnPanelProps) {
  const [form] = Form.useForm<{ username: string; password: string; remember: boolean }>();
  const [codeForm] = Form.useForm<{ code: string }>();
  const [busy, setBusy] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<'phone' | 'totp' | null>(null);
  const [serverPhone, setServerPhone] = useState<string>(status.webvpn.phone ?? '');
  const [checking, setChecking] = useState(false);
  const [editing, setEditing] = useState(false);
  const flight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useEffect(() => {
    if (status.webvpn.pending_second_step) {
      setPending(status.webvpn.totp ? 'totp' : 'phone');
      setServerPhone(status.webvpn.phone ?? '');
    } else if (!busy) {
      setPending(null);
    }
    if (status.webvpn.last_error) setError(status.webvpn.last_error);
  }, [status.webvpn.pending_second_step, status.webvpn.totp, status.webvpn.phone, status.webvpn.last_error, busy]);

  useEffect(() => {
    const saved = status.webvpn.saved_username;
    if (!saved || (status.webvpn.connected && !editing) || pending) return;
    const current = form.getFieldValue('username');
    if (!current) form.setFieldsValue({ username: saved });
  }, [status.webvpn.saved_username, status.webvpn.connected, editing, pending, form]);

  const refreshStatus = useCallback(async () => {
    try {
      const next = await invoke<NetworkStatus>('get_network_status');
      if (mounted.current) onStatusChange?.(next);
    } catch {
      // A failed status refresh must not hide a completed connection.
    }
  }, [onStatusChange]);

  const handleOutcome = useCallback((outcome: WebVpnLoginOutcome) => {
    if (outcome.status === 'connected') {
      setError(null);
      setPending(null);
      setServerPhone('');
      setEditing(false);
      setBusy(false);
      flight.current = false;
      void refreshStatus();
      onConnected?.();
      return;
    }
    if (outcome.status === 'need_phone_code') {
      setPending('phone');
      setServerPhone(outcome.phone);
    } else {
      setPending('totp');
    }
    setBusy(false);
    flight.current = false;
    void refreshStatus();
  }, [onConnected, refreshStatus]);

  const connect = async (values: { username: string; password: string; remember?: boolean }) => {
    if (flight.current) return;
    flight.current = true;
    setBusy(true);
    setError(null);
    try {
      const outcome = await invoke<WebVpnLoginOutcome>('connect_webvpn', {
        username: values.username,
        password: values.password,
        remember: values.remember ?? true,
      });
      if (!mounted.current) return;
      handleOutcome(outcome);
    } catch (err) {
      flight.current = false;
      if (!mounted.current) return;
      setBusy(false);
      setError(errorMessage(err));
      void refreshStatus();
    }
  };

  const submitCode = async () => {
    if (flight.current) return;
    let values: { code: string };
    try {
      values = await codeForm.validateFields();
    } catch {
      return;
    }
    flight.current = true;
    setBusy(true);
    setError(null);
    try {
      const outcome = await invoke<WebVpnLoginOutcome>('submit_webvpn_second_step', {
        code: values.code.trim(),
        remember: form.getFieldValue('remember') ?? true,
      });
      if (!mounted.current) return;
      codeForm.resetFields();
      handleOutcome(outcome);
    } catch (err) {
      flight.current = false;
      if (!mounted.current) return;
      setBusy(false);
      setError(errorMessage(err));
      void refreshStatus();
    }
  };

  const cancelPending = async () => {
    if (busy) return;
    setPending(null);
    setError(null);
    try {
      await invoke('cancel_webvpn_second_step');
      await refreshStatus();
    } catch (err) {
      if (mounted.current) setError(errorMessage(err));
    }
  };

  const connectSaved = async () => {
    if (flight.current) return;
    flight.current = true;
    setBusy(true);
    setError(null);
    try {
      const outcome = await invoke<WebVpnLoginOutcome>('connect_webvpn_saved');
      if (!mounted.current) return;
      handleOutcome(outcome);
    } catch (err) {
      flight.current = false;
      if (!mounted.current) return;
      setBusy(false);
      setError(errorMessage(err));
      void refreshStatus();
    }
  };

  const disconnect = async (forgetCredentials: boolean) => {
    if (disconnecting || busy) return;
    setDisconnecting(true);
    setError(null);
    try {
      await invoke('disconnect_webvpn', { forgetCredentials });
      await refreshStatus();
    } catch (err) {
      if (mounted.current) setError(errorMessage(err));
      void refreshStatus();
    } finally {
      if (mounted.current) setDisconnecting(false);
    }
  };

  const detect = async () => {
    if (checking) return;
    setChecking(true);
    setError(null);
    try {
      const next = await invoke<NetworkStatus>('detect_network');
      if (mounted.current) onStatusChange?.(next);
    } catch (err) {
      if (mounted.current) setError(errorMessage(err));
    } finally {
      if (mounted.current) setChecking(false);
    }
  };

  const savedUsername = status.webvpn.saved_username;
  const canUseSaved = !!savedUsername && !status.webvpn.connected && pending === null;
  const directMode = status.mode === 'direct';
  const networkLabel = status.in_campus === true ? '校内网络' : status.in_campus === false ? '校外网络' : '网络环境未知';

  return <div className="webvpn-panel">
    <p className="webvpn-lead">WebVPN 使用上网账号（VPN 账号）和对应密码，与统一身份认证不是同一套账号密码。</p>
    <div className="webvpn-meta-row">
      <span className="webvpn-network-label">当前网络：<strong>{networkLabel}</strong></span>
      <button type="button" className="text-button webvpn-detect" disabled={checking || busy} aria-busy={checking || undefined} onClick={() => void detect()}>
        {checking ? <><LoadingOutlined spin aria-hidden="true" />检测中…</> : '重新检测'}
      </button>
    </div>
    {status.in_campus === null && status.error && <p className="webvpn-note" role="status">无法自动检测：{status.error}</p>}
    {directMode && <p className="webvpn-note" role="status">当前网络模式为「仅直连」，WebVPN 不会用于访问校园网服务。请在「设置」中切换为「自动」或「始终使用 WebVPN」后再连接。</p>}

    {status.webvpn.connected && !pending && !editing ? <div className="webvpn-connected-view">
      <div className="webvpn-connected" role="status">
        <span className="webvpn-status-dot" aria-hidden="true" />
        <span>已连接 WebVPN{status.webvpn.username ? ` · ${status.webvpn.username}` : ''}</span>
      </div>
      {error && <p className="webvpn-error" role="alert">{error}</p>}
      <div className="webvpn-panel-actions">
        <ActionButton variant="primary" disabled={disconnecting || busy} onClick={() => { setEditing(true); setError(null); }}>
          切换账号
        </ActionButton>
        <ActionButton variant="secondary" disabled={disconnecting || busy} aria-busy={disconnecting || undefined} onClick={() => void disconnect(false)}>
          {disconnecting ? <><LoadingOutlined spin aria-hidden="true" />正在断开</> : '断开连接'}
        </ActionButton>
      </div>
      {savedUsername && <button type="button" className="text-button webvpn-clear-credentials" disabled={disconnecting} onClick={() => void disconnect(true)}>断开并清除已保存的凭据（{savedUsername}）</button>}
    </div> : pending ? <Form layout="vertical" form={codeForm} onFinish={() => void submitCode()} className="webvpn-panel-form" requiredMark={false}>
      <p className="webvpn-note">
        {pending === 'totp'
          ? '该 WebVPN 账号启用了动态口令（TOTP）验证，请输入认证器中的 6 位验证码。'
          : `该 WebVPN 账号启用了短信验证，验证码已发送至 ${maskedPhone(serverPhone)}。请输入收到的验证码。`}
      </p>
      <Form.Item name="code" label="验证码" rules={[{ required: true, message: '请输入验证码' }]}>
        <Input prefix={<NumberOutlined />} aria-label="WebVPN 验证码" placeholder="请输入验证码" autoComplete="one-time-code" inputMode="numeric" autoFocus />
      </Form.Item>
      {error && <p className="webvpn-error" role="alert">{error}</p>}
      <div className="webvpn-panel-actions">
        <ActionButton variant="primary" type="submit" className="webvpn-submit" disabled={busy} aria-busy={busy}>
          {busy && <LoadingOutlined spin aria-hidden="true" />}{busy ? '正在验证' : '验证并连接'}
        </ActionButton>
        <ActionButton variant="secondary" disabled={busy} onClick={() => void cancelPending()}>返回重新填写账号</ActionButton>
      </div>
    </Form> : <Form layout="vertical" form={form} onFinish={values => void connect(values)} className="webvpn-panel-form" requiredMark={false}
      initialValues={{ username: savedUsername ?? '', password: '', remember: true }}
      onValuesChange={() => { if (error) setError(null); }}>
      <Form.Item name="username" label="上网账号（VPN 账号）" rules={[{ required: true, whitespace: true, message: '请输入上网账号' }]}>
        <Input prefix={<UserOutlined />} aria-label="WebVPN 上网账号" placeholder="请输入上网账号" autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus />
      </Form.Item>
      <Form.Item name="password" label="WebVPN 密码" rules={[{ required: true, message: '请输入 WebVPN 密码' }]}>
        <Input.Password prefix={<LockOutlined />} aria-label="WebVPN 密码" placeholder="与统一身份认证密码不同" autoComplete="current-password" />
      </Form.Item>
      <div className="webvpn-remember">
        <label htmlFor="webvpn-remember">记住密码（保存到系统钥匙串）</label>
        <Form.Item name="remember" valuePropName="checked" noStyle>
          <Switch id="webvpn-remember" aria-label="记住 WebVPN 密码" />
        </Form.Item>
      </div>
      {error && <p className="webvpn-error" role="alert">{error}</p>}
      <div className="webvpn-panel-actions">
        <ActionButton variant="primary" type="submit" className="webvpn-submit" disabled={busy || directMode} aria-busy={busy}>
          {busy && <LoadingOutlined spin aria-hidden="true" />}{busy ? '正在连接 WebVPN' : '连接 WebVPN'}
        </ActionButton>
        {canUseSaved && <ActionButton variant="secondary" disabled={busy || directMode} onClick={() => void connectSaved()}>
          使用已保存的凭据连接{savedUsername ? `（${savedUsername}）` : ''}
        </ActionButton>}
        {status.webvpn.connected && <ActionButton variant="secondary" disabled={busy} onClick={() => { setEditing(false); setError(null); }}>返回</ActionButton>}
      </div>
      {savedUsername && !status.webvpn.connected && <button type="button" className="text-button webvpn-clear-credentials" disabled={busy || disconnecting} onClick={() => void disconnect(true)}>清除已保存的凭据（{savedUsername}）</button>}
    </Form>}
  </div>;
}
