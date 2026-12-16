import { useCallback, useEffect, useRef, useState } from 'react';
import { Form, Input, Switch } from 'antd';
import { LoadingOutlined, LockOutlined, NumberOutlined, UserOutlined } from '@ant-design/icons';
import { invoke } from '../bridge';
import ActionButton from './ActionButton';
import type { NetworkStatus, WebVpnLoginOutcome } from '../model';

export interface WebVpnPanelProps {
  status: NetworkStatus;
  onStatusChange?: (status: NetworkStatus) => void;
  /** Compact mode fits the login page; full mode is used in Settings. */
  variant?: 'login' | 'settings';
  /** Notifies parent when the connection state changes (e.g. auto-connect finished). */
  onConnected?: () => void;
  /** For login page: hide the mode/checkbox controls that live in Settings. */
  minimal?: boolean;
  onBusyChange?: (busy: boolean) => void;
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

export default function WebVpnPanel({ status, onStatusChange, variant = 'login', onConnected, minimal = false, onBusyChange }: WebVpnPanelProps) {
  const [form] = Form.useForm<{ username: string; password: string; remember: boolean }>();
  const [codeForm] = Form.useForm<{ code: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(status.webvpn.last_error);
  const [pending, setPending] = useState<'phone' | 'totp' | null>(
    status.webvpn.pending_second_step ? (status.webvpn.totp ? 'totp' : 'phone') : null,
  );
  const [serverPhone, setServerPhone] = useState<string>(status.webvpn.phone ?? '');
  const [checking, setChecking] = useState(false);
  const [remember, setRemember] = useState(true);
  const flight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);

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
    if (!saved) return;
    const current = form.getFieldValue('username');
    if (!current) form.setFieldsValue({ username: saved });
  }, [status.webvpn.saved_username, form]);

  const refreshStatus = useCallback(async () => {
    try {
      const next = await invoke<NetworkStatus>('get_network_status');
      if (mounted.current) onStatusChange?.(next);
    } catch {
      // status refresh failure is non-fatal
    }
  }, [onStatusChange]);

  const handleOutcome = useCallback((outcome: WebVpnLoginOutcome) => {
    if (outcome.status === 'connected') {
      setError(null);
      setPending(null);
      setServerPhone('');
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
        remember: values.remember ?? remember,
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
    try {
      const values = await codeForm.validateFields();
      flight.current = true;
      setBusy(true);
      setError(null);
      const outcome = await invoke<WebVpnLoginOutcome>('submit_webvpn_second_step', {
        code: values.code.trim(),
        remember,
      });
      if (!mounted.current) return;
      codeForm.resetFields();
      handleOutcome(outcome);
    } catch (err) {
      if (err && typeof err === 'object' && 'errorFields' in err) return; // validation
      flight.current = false;
      if (!mounted.current) return;
      setBusy(false);
      setError(errorMessage(err));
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

  const detect = async () => {
    if (checking) return;
    setChecking(true);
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

  return <section className={`webvpn-panel webvpn-panel-${variant}`} aria-label="WebVPN 连接">
    {!minimal && <div className="webvpn-panel-heading">
      <div>
        <h2>WebVPN</h2>
        <p>校外访问校园网需要使用上网账号（VPN 账号）登录 WebVPN，它和统一身份认证不是同一套账号密码。</p>
      </div>
      <ActionButton className="webvpn-detect" disabled={checking || busy} aria-busy={checking} onClick={() => void detect()}>
        {checking ? <LoadingOutlined spin /> : null}重新检测网络
      </ActionButton>
    </div>}
    {minimal && <div className="webvpn-panel-inline-heading">
      <span>当前不在校园网 · 需要先连接 WebVPN</span>
      <ActionButton className="webvpn-detect" disabled={checking || busy} aria-busy={checking} onClick={() => void detect()}>
        {checking ? <LoadingOutlined spin /> : null}重新检测网络
      </ActionButton>
    </div>}
    {status.in_campus === null && status.error && <p className="webvpn-note" role="status">无法自动检测网络环境：{status.error}</p>}
    {status.webvpn.connected && !pending && <div className="webvpn-connected" role="status">
      <span className="webvpn-status-dot" aria-hidden="true" />
      <span>已连接 WebVPN{status.webvpn.username ? ` · ${status.webvpn.username}` : ''}</span>
    </div>}

    {pending ? <Form layout="vertical" form={codeForm} onFinish={() => void submitCode()} className="webvpn-panel-form" requiredMark={false}>
      <p className="webvpn-note">
        {pending === 'totp'
          ? '该 WebVPN 账号启用了动态口令（TOTP）验证，请输入认证器中的 6 位验证码。'
          : `该 WebVPN 账号启用了短信验证，验证码已发送至 ${maskedPhone(serverPhone)}。请输入收到的验证码。`}
      </p>
      <Form.Item name="code" rules={[{ required: true, message: '请输入验证码' }]}>
        <Input prefix={<NumberOutlined />} aria-label="WebVPN 验证码" placeholder="验证码" autoComplete="one-time-code" inputMode="numeric" autoFocus />
      </Form.Item>
      <div className="webvpn-panel-actions">
        <ActionButton variant="primary" type="submit" disabled={busy} aria-busy={busy}>
          {busy && <LoadingOutlined spin />}验证并连接
        </ActionButton>
        <ActionButton disabled={busy} onClick={() => { setPending(null); setError(null); }}>返回重新填写账号</ActionButton>
      </div>
    </Form> : !variant || variant === 'settings' || !status.webvpn.connected ? <Form layout="vertical" form={form} onFinish={values => void connect(values)} className="webvpn-panel-form" requiredMark={false}
      initialValues={{ username: savedUsername ?? '', password: '', remember: true }}
      onValuesChange={() => { if (error) setError(null); }}>
      <Form.Item name="username" rules={[{ required: true, whitespace: true, message: '请输入 WebVPN 账号' }]}>
        <Input prefix={<UserOutlined />} aria-label="WebVPN 账号" placeholder="上网账号（VPN 账号）" autoComplete="username" autoCapitalize="none" spellCheck={false} />
      </Form.Item>
      <Form.Item name="password" rules={[{ required: true, message: '请输入 WebVPN 密码' }]}>
        <Input.Password prefix={<LockOutlined />} aria-label="WebVPN 密码" placeholder="WebVPN 密码（与统一身份认证密码不同）" autoComplete="current-password" />
      </Form.Item>
      <div className="webvpn-remember">
        <label htmlFor={`webvpn-remember-${variant}`}>记住 WebVPN 凭据（保存到系统钥匙串）</label>
        <Form.Item name="remember" valuePropName="checked" noStyle>
          <Switch id={`webvpn-remember-${variant}`} aria-label="记住 WebVPN 凭据" checked={remember} onChange={checked => setRemember(checked)} />
        </Form.Item>
      </div>
      {error && <p className="webvpn-error" role="alert">{error}</p>}
      <div className="webvpn-panel-actions">
        <ActionButton variant="primary" type="submit" className="webvpn-connect" disabled={busy} aria-busy={busy}>
          {busy && <LoadingOutlined spin />}{busy ? '正在连接 WebVPN' : '连接 WebVPN'}
        </ActionButton>
        {!minimal && canUseSaved && <ActionButton disabled={busy} onClick={() => void connectSaved()}>使用已保存凭据连接</ActionButton>}
      </div>
    </Form> : null}
  </section>;
}
