import './design/typography.css';
import './design/dialogs.css';
import './pages/Setting/setting.css';
import { NotificationProvider } from './context/NotificationContext';
import './design/notifications.css';
import './pages/Login/login.css';
import { createControlTheme, TOOLTIP_DELAY } from './design/theme';
import './design/controls.css';
import { useEffect, useLayoutEffect, useMemo, useState, lazy, Suspense } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ConfigProvider, App as AntApp } from 'antd'
import { createRoot } from 'react-dom/client'
import { useMediaQuery } from 'react-responsive'
import zhCN from 'antd/locale/zh_CN';
import App from './App'
import './global.css'
import './components/Workspace.css'
import './pages/Home/home.css'
import './pages/Download/download.css'
import './pages/Score/score.css'
import './components/WindowChrome.css'
import './design/scrollbars.css'
import './design/scroll-affordance.css'
import './components/ResourceList.css'
import './pages/Todo/todo.css'
import { DEFAULT_FONT_SIZE, type Config, type FontSize } from './model';
import { ConfigProvider as AppConfigProvider, useConfig } from './context/ConfigContext'
import { DownloadProvider } from './context/DownloadContext'

const ControlsPreview = import.meta.env.DEV && import.meta.env.VITE_UI_PREVIEW === 'true'
  ? lazy(() => import('./preview/ControlsPreview')) : null;

type AppliedAppearance = { theme: Config['theme']; fontSize: FontSize };

function ConfigAppearance({ onChange }: { onChange: (appearance: AppliedAppearance) => void }) {
  const { config, ready, loadingConfig } = useConfig();
  useLayoutEffect(() => {
    // Also release startup when both the disk read and runtime fallback fail,
    // so the existing error and retry UI remains available.
    if (ready || !loadingConfig) onChange({ theme: config.theme, fontSize: config.font_size });
  }, [config.theme, config.font_size, ready, loadingConfig, onChange]);
  return null;
}

export function Main() {
  const nativeLinux = isTauri() && /Linux/.test(navigator.platform) && !/Android/.test(navigator.userAgent);
  const [nativeHeaderHeight, setNativeHeaderHeight] = useState(nativeLinux ? 38 : 0);
  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--native-header-height', `${nativeHeaderHeight}px`);
  }, [nativeHeaderHeight]);
  useEffect(() => {
    if (!nativeLinux) return;
    let disposed = false;
    let receivedEvent = false;
    const unlisten = listen<number>('native-chrome-height', ({ payload }) => {
      receivedEvent = true;
      if (!disposed) setNativeHeaderHeight(Math.max(0, payload));
    });
    // Subscribe before reading so a resize cannot disappear between the two.
    void unlisten.then(() => invoke<number>('get_native_chrome_height')).then(height => {
      if (!disposed && !receivedEvent) setNativeHeaderHeight(Math.max(0, height));
    }).catch(console.error);
    return () => { disposed = true; void unlisten.then(stop => stop()).catch(console.error); };
  }, [nativeLinux]);


  const systemDarkMode = useMediaQuery({
    query: '(prefers-color-scheme: dark)'
  })
  const [appearance, setAppearance] = useState<AppliedAppearance | null>(null);
  const appliedTheme = appearance?.theme ?? null;
  const isDarkMode = appliedTheme === 'dark' || (appliedTheme === 'system' && systemDarkMode);
  useLayoutEffect(() => {
    if (appliedTheme !== null) document.documentElement.dataset.theme = isDarkMode ? 'dark' : 'light';
  }, [appliedTheme, isDarkMode]);


  useEffect(() => {
    if (import.meta.env.PROD) {
      // disable context menu
      const disableContextMenu = (e: MouseEvent) => {
        e.preventDefault()
      }

      document.addEventListener('contextmenu', disableContextMenu)

      return () => {
        document.removeEventListener('contextmenu', disableContextMenu)
      }
    }
  }, [])

  useEffect(() => {
    if (appliedTheme === null || !isTauri()) return;
    let disposed = false;
    // Apply both the native material and custom chrome before revealing the
    // first frame. Hidden WebViews may suspend requestAnimationFrame.
    void (async () => {
      await getCurrentWindow().setTheme(appliedTheme === 'system' ? null : appliedTheme).catch(console.error);
      if (disposed) return;
      if (/Win|Linux/.test(navigator.platform)) {
        await invoke('set_window_chrome_theme', { dark: isDarkMode }).catch(console.error);
      }
      if (disposed) return;
      if (/Win/.test(navigator.platform)) {
        const available = await invoke<boolean>('has_native_backdrop').catch(() => false);
        if (disposed) return;
        document.documentElement.dataset.nativeBackdrop = available ? 'true' : 'false';
      }
      await invoke('show_main_window');
    })().catch(console.error);
    return () => { disposed = true; };
  }, [appliedTheme, isDarkMode]);

  const controls = createControlTheme(isDarkMode, appearance?.fontSize ?? DEFAULT_FONT_SIZE);
  const notificationConfig = useMemo(() => ({
    placement: 'topRight' as const,
    top: Math.max(12, 56 - nativeHeaderHeight),
    stack: { threshold: 3 },
    duration: 6,
    pauseOnHover: true,
  }), [nativeHeaderHeight]);
  return (
    <ConfigProvider
      locale={zhCN}
      variant="filled"
      theme={controls.theme}
      tooltip={{ mouseEnterDelay: TOOLTIP_DELAY, trigger: ['hover', 'focus'] }}
    >
      <style>{controls.css}</style>
      <AntApp notification={notificationConfig}>
        <NotificationProvider>
          <AppConfigProvider>
            <ConfigAppearance onChange={setAppearance} />
            {appearance !== null && <DownloadProvider>
              {ControlsPreview && new URLSearchParams(location.search).has('controls')
                ? <Suspense fallback={null}><ControlsPreview /></Suspense> : <App />}
            </DownloadProvider>}
          </AppConfigProvider>
        </NotificationProvider>
      </AntApp>
    </ConfigProvider>
  )
}

const container = document.getElementById('root');
if (container) {
  const root = import.meta.hot?.data.reactRoot ?? createRoot(container);
  if (import.meta.hot) import.meta.hot.data.reactRoot = root;
  root.render(
    <Main />
  )
}
