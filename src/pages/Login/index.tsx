import UpdateIndicator, { type UpdateIndicatorState } from '../../components/UpdateIndicator';
import PreviewMenu from "../../preview/PreviewMenu";
import { useDesktopApp } from '../../context/NotificationContext';
import AppIcon from '../../components/AppIcon';
import WindowChrome from '../../components/WindowChrome';
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { Form, Input, Switch } from 'antd';
import { useDelayedBusy } from '../../hooks/useDelayedBusy';
import ActionButton from '../../components/ActionButton';
import ActionTooltip from '../../components/ActionTooltip';
import { shell, invoke, listen, exit } from '../../bridge';
import { isPreview } from '../../previewMode';
import WebVpnDialog from '../../components/WebVpnDialog';
import type { NetworkStatus } from '../../model';

import { UserOutlined, LockOutlined, LoadingOutlined, QuestionCircleOutlined, GlobalOutlined } from '@ant-design/icons';

interface LoginProps {
  setIsLogin: (isLogin: boolean) => void;
  setCurrentUsername: (username: string) => void;
  loginSession: MutableRefObject<number>;
  readingCredentials: boolean;
  autoLoginUsername?: string;
  autoLoginPassword?: string;
  currentVersion: string;
  updateIndicator?: UpdateIndicatorState;
  onUpdateAction: () => void;
  setOpenVersionModal: (open: boolean) => void;
}

export default function Login({
  setIsLogin,
  setCurrentUsername,
  loginSession,
  readingCredentials,
  autoLoginUsername,
  autoLoginPassword,
  currentVersion,
  updateIndicator,
  onUpdateAction,
  setOpenVersionModal
}: LoginProps) {

  const { notification } = useDesktopApp()
  const [form] = Form.useForm()

  const [loading, setLoading] = useState(false)
  const [autoLogin, setAutoLogin] = useState(false)
  const loginInFlight = useRef(false)
  const manualLoginStarted = useRef(false)
  const [network, setNetwork] = useState<NetworkStatus | null>(null)
  const [networkChecking, setNetworkChecking] = useState(true)
  const [autoConnecting, setAutoConnecting] = useState(false)
  const [webVpnOpen, setWebVpnOpen] = useState(false)
  const [forceDirect, setForceDirect] = useState(false)
  const webvpnAutoAttempted = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, [])

  useEffect(() => {
    invoke<boolean>('check_login').then((res) => {
      if (res) {
        setIsLogin(true)
      }
    }).catch(() => { })

    const unlistenClose = listen('close-requested', () => {
      exit(0)
    })

    return () => { unlistenClose.then(fn => fn()); };
  }, [setIsLogin]);

  const completeLoginSetup = useCallback((username: string, remember: boolean) => {
    const session = loginSession.current;
    let pending = false;
    const save = async () => {
      if (pending || session !== loginSession.current) return;
      pending = true;
      try {
        await invoke('complete_login_setup', { username, autoLogin: remember });
        if (session === loginSession.current) notification.destroy('login-setup-error');
      } catch (err) {
        if (session === loginSession.current) notification.warning({
          key: 'login-setup-error', title: remember ? '无法保存自动登录信息' : '无法清除自动登录信息',
          description: String(err), actions: <ActionButton onClick={() => void save()}>重试</ActionButton>,
        });
      } finally { pending = false; }
    };
    void save();
  }, [loginSession, notification]);

  const loadNetworkStatus = useCallback(async () => {
    try {
      const next = await invoke<NetworkStatus>('detect_network');
      setNetwork(next);
    } catch {
      // A failed probe still returns a status with an error in the backend; keep going.
    } finally {
      setNetworkChecking(false);
    }
  }, []);

  useEffect(() => {
    void loadNetworkStatus();
  }, [loadNetworkStatus]);

  // Off campus, try saved WebVPN credentials silently once before offering manual input.
  const networkNeedsWebVpn = network !== null && !forceDirect && (
    network.mode === 'webvpn'
    || (network.mode !== 'direct' && network.in_campus === false)
  );
  const webvpnReady = !networkChecking && (forceDirect || !networkNeedsWebVpn || (network?.webvpn.connected ?? false));
  useEffect(() => {
    if (!network || webvpnReady || webvpnAutoAttempted.current) return;
    if (!network.webvpn.saved_username || network.mode === 'direct' || !network.auto_connect || network.manual_disconnect) return;
    webvpnAutoAttempted.current = true;
    setAutoConnecting(true);
    const refresh = () => invoke<NetworkStatus>('get_network_status').then(next => { if (mounted.current) setNetwork(next); }).catch(() => undefined);
    invoke<{ status: string }>('connect_webvpn_saved')
      .then(refresh, refresh)
      .finally(() => { if (mounted.current) setAutoConnecting(false); });
  }, [network, webvpnReady]);
  // A saved login that needs SMS/TOTP verification opens the dialog for the code.
  useEffect(() => {
    if (network?.webvpn.pending_second_step && !autoConnecting) setWebVpnOpen(true);
  }, [network?.webvpn.pending_second_step, autoConnecting]);
  const openWebVpn = useCallback(() => {
    setWebVpnOpen(true);
    void invoke<NetworkStatus>('get_network_status').then(next => { if (mounted.current) setNetwork(next); }).catch(() => undefined);
  }, []);
  const applyDirectRoute = useCallback((direct: boolean) => {
    setForceDirect(direct);
    void invoke('set_network_route_override', { direct }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!autoLoginUsername || !autoLoginPassword || manualLoginStarted.current || loginInFlight.current || !webvpnReady) return;
    loginInFlight.current = true;
    setAutoLogin(true);
    form.setFieldsValue({ username: autoLoginUsername });
    notification.destroy('login-error');
    invoke('login', { username: autoLoginUsername, password: autoLoginPassword })
      .then(() => {
        setCurrentUsername(autoLoginUsername);
        setIsLogin(true);
        completeLoginSetup(autoLoginUsername, true);
      })
      .catch(err => notification.error({ key: 'login-error', title: '自动登录失败', description: String(err) }))
      .finally(() => { loginInFlight.current = false; setAutoLogin(false); });
  }, [autoLoginUsername, autoLoginPassword, setCurrentUsername, setIsLogin, notification, completeLoginSetup, form, webvpnReady]);

  const onFinish = (values: { username: string; password: string; remember: boolean }) => {
    manualLoginStarted.current = true;
    if (loginInFlight.current || !webvpnReady) return;
    loginInFlight.current = true;
    notification.destroy('login-error');
    setLoading(true);
    invoke('login', { username: values.username, password: values.password })
      .then(() => {
        setCurrentUsername(values.username);
        setIsLogin(true);
        completeLoginSetup(values.username, values.remember);
      })
      .catch(err => notification.error({ key: 'login-error', title: '登录失败', description: String(err) }))
      .finally(() => { loginInFlight.current = false; setLoading(false); });
  };

  const showReadingCredentials = useDelayedBusy(readingCredentials);
  const busy = loading || autoLogin || showReadingCredentials;
  const loginUpdateText = !updateIndicator ? '' : ({
    available: '更新',
    downloading: updateIndicator.percent === undefined ? '下载中' : `${updateIndicator.percent}%`,
    ready: '重启更新',
    installing: '正在安装',
    error: '更新失败',
  })[updateIndicator.stage];

  return <>
    <WindowChrome overlay />
    <main className="login-surface">
      <div className="login-main">
        <div className="login-content">
          <AppIcon className="login-app-icon" />
          <h1>ZJU Learning Assistant</h1>
          <p className="login-description">使用浙江大学统一身份认证登录</p>
          {networkChecking
            ? <p className="login-network-hint" role="status">正在检测网络环境…</p>
            : autoConnecting
              ? <p className="login-network-hint" role="status">正在自动连接 WebVPN…</p>
              : forceDirect
                ? <p className="login-network-hint" role="status">已选择直连方式，将直接访问校园网服务</p>
                : !webvpnReady && network && (
                  <p className="login-network-hint" role="status">{network.in_campus === true && network.mode === 'webvpn' ? '当前设置为始终使用 WebVPN，连接后即可登录' : '当前不在校园网，连接 WebVPN 后即可登录'}</p>
                )}
          <Form name="normal_login" className={`login-form${autoLogin ? ' is-auto-login' : ''}`} layout="vertical" requiredMark={false}
            onFinish={onFinish} onValuesChange={() => { manualLoginStarted.current = true; notification.destroy('login-error'); }} form={form} disabled={busy || (!webvpnReady && !forceDirect)} scrollToFirstError
            initialValues={{ username: autoLoginUsername, remember: true }}>
            <Form.Item name="username" rules={[{ required: true, whitespace: true, message: '请输入学号或工号' }]}>
              <Input prefix={<UserOutlined />} aria-label="学号 / 工号" placeholder="学号 / 工号" autoComplete="username" autoCapitalize="none" spellCheck={false} />
            </Form.Item>
            <Form.Item name="password" rules={[{ required: true, message: '请输入统一身份认证密码' }]}>
              <Input.Password prefix={<LockOutlined />} aria-label="统一身份认证密码" placeholder={autoLogin ? "使用已保存的密码" : "统一身份认证密码"} autoComplete="current-password" />
            </Form.Item>
            <div className="login-remember"><label htmlFor="normal_login_remember">下次自动登录</label>
              <Form.Item name="remember" valuePropName="checked" noStyle><Switch aria-label="下次自动登录" /></Form.Item>
            </div>
            <ActionButton className="login-submit" variant="primary" type="submit" disabled={busy} aria-busy={busy}>
              {busy && <LoadingOutlined spin />}{autoLogin ? '正在自动登录' : loading ? '正在登录' : showReadingCredentials ? '正在读取…' : '登录'}
            </ActionButton>
          </Form>
          {network?.mode !== 'direct' && <ActionButton
            className={`login-webvpn-button${network?.webvpn.connected ? ' is-connected' : ''}${!webvpnReady && !networkChecking ? ' is-needed' : ''}`}
            disabled={networkChecking || autoConnecting}
            aria-busy={networkChecking || autoConnecting || undefined}
            aria-haspopup="dialog"
            onClick={openWebVpn}
          >
            {networkChecking || autoConnecting
              ? <LoadingOutlined spin aria-hidden="true" />
              : network?.webvpn.connected
                ? <span className="webvpn-status-dot" aria-hidden="true" />
                : <GlobalOutlined aria-hidden="true" />}
            <span>
              {networkChecking ? '正在检测网络环境'
                : autoConnecting ? '正在连接 WebVPN'
                  : network?.webvpn.connected ? `WebVPN 已连接${network.webvpn.username ? ` · ${network.webvpn.username}` : ''}`
                    : '连接 WebVPN'}
            </span>
            {network && !networkChecking && !autoConnecting && !network.webvpn.connected && network.in_campus === true && <span className="login-webvpn-optional">校内可选</span>}
          </ActionButton>}
          {network && !networkChecking && !autoConnecting && network.in_campus === null && network.mode !== 'direct' && !network.webvpn.connected && network.error && (
            <p className="login-network-hint login-network-error" role="status">无法检测网络环境，可直接尝试登录；如失败可连接 WebVPN</p>
          )}
          <span className="login-live-status" role="status" aria-atomic="true">{autoLogin ? '正在自动登录' : loading ? '正在登录' : readingCredentials ? '正在读取自动登录信息' : ''}</span>
          {isPreview && <p className="login-preview-note">预览模式 · 任意填写可登录，学号 error 可测试失败。</p>}
        </div>
      </div>
      <footer className="login-footer">
        <div><span>Made by PeiPei</span><span>仅供学习交流，严禁用于商业用途</span></div>
        <div className="login-footer-actions">
          <PreviewMenu />
          {updateIndicator && <ActionTooltip title={updateIndicator.label}>
            <ActionButton className={`login-update login-update-${updateIndicator.stage}`}
              aria-label={updateIndicator.label.includes(loginUpdateText) ? updateIndicator.label : `${loginUpdateText}，${updateIndicator.label}`}
              disabled={updateIndicator.stage === 'installing'}
              aria-busy={updateIndicator.stage === 'installing' || undefined} onClick={onUpdateAction}>
              <UpdateIndicator state={updateIndicator} />{loginUpdateText}
            </ActionButton>
          </ActionTooltip>}
          <ActionButton onClick={() => shell.open('https://github.com/PeiPei233/zju-learning-assistant').catch(err => notification.error({ title: '打开帮助失败', description: String(err) }))}><QuestionCircleOutlined />帮助</ActionButton>
          <ActionTooltip title="查看版本信息">
            <ActionButton className="login-version"
              aria-label={`${currentVersion || '版本信息'}，查看版本信息`}
              onClick={() => setOpenVersionModal(true)}>
              {currentVersion || '版本信息'}
            </ActionButton>
          </ActionTooltip>
        </div>
      </footer>
    </main>
    <WebVpnDialog
      open={webVpnOpen}
      status={network}
      onClose={() => setWebVpnOpen(false)}
      onStatusChange={next => { if (mounted.current) setNetwork(next); }}
      onConnected={() => {
        setForceDirect(false);
        setWebVpnOpen(false);
        void invoke<NetworkStatus>('get_network_status').then(next => { if (mounted.current) setNetwork(next); }).catch(() => undefined);
      }}
      allowDirectOption
      directActive={forceDirect}
      onDirectChange={direct => { applyDirectRoute(direct); setWebVpnOpen(false); }}
    />
  </>;
}
