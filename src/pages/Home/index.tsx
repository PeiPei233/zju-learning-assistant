import UpdateIndicator, { type UpdateIndicatorState } from '../../components/UpdateIndicator';
import { useScores } from '../../hooks/useScores';
import { useTodos } from '../../hooks/useTodos';
import Todo from '../Todo';
import { refreshedSelection, sameSelection } from '../../utils';
import PreviewMenu from "../../preview/PreviewMenu";
import { useDesktopApp } from '../../context/NotificationContext';
import ModuleFrame from '../../components/ModuleFrame';
import PlatformIcon from '../../components/PlatformIcon';
import { getPreviewData, isPreview } from '../../previewMode';
import WindowChrome, { isMacDesktop } from '../../components/WindowChrome';
import { PanelContext } from '../../context/PanelContext';
import { QuestionCircleOutlined } from '@ant-design/icons';
import React, { useEffect, useState, useRef, useCallback, useId } from 'react'
import { Tooltip, Badge } from 'antd';
import { invoke, listen, exit, shell } from '../../bridge';

import { BarChartOutlined, CarryOutOutlined, LogoutOutlined, DownloadOutlined, SettingOutlined } from '@ant-design/icons';
import Learning from '../Learning'
import Classroom from '../Classroom'
import Score from '../Score'
import Setting from '../Setting'
import Download from '../Download';
import { LearningTask, resolveCourseFolders } from '../../downloadManager';

import { LearningCourse, Progress, Upload, VersionInfo } from '../../model';
import dayjs from 'dayjs'

import { useConfig } from '../../context/ConfigContext';
import { useDownloadList, useDownloadManager, useDownloadNavigation } from '../../context/DownloadContext';
import { isFileExtensionExcluded } from '../../utils';

interface HomeProps {
  setIsLogin: (isLogin: boolean) => void;
  currentUsername: string;
  setCurrentUsername: (username: string) => void;
  setAutoLoginUsername: (username: string) => void;
  setAutoLoginPassword: (password: string) => void;
  currentVersion: string;
  latestVersionData: VersionInfo | null;
  updateIndicator?: UpdateIndicatorState;
  onUpdateAction: () => void;
  setOpenVersionModal: (open: boolean) => void;
}

const RAIL_TOOLTIP_GRACE_MS = 280;

interface RailTooltips {
  openId: string | null;
  warm: boolean;
  change: (id: string, open: boolean) => void;
  dismiss: () => void;
}

function RailButton({ tooltip, tooltips, onClick, onPointerEnter, onPointerLeave, onKeyUp, onBlur, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { tooltip: string | null; tooltips: RailTooltips }) {
  const id = useId();
  const { openId, warm, change, dismiss } = tooltips;
  const open = openId === id;
  const dismissed = useRef(false);
  const pointerInside = useRef(false);
  // Suppress opening before pointer focus and keep it suppressed after activation (including modal focus restore).
  const dismissTooltip = () => {
    dismissed.current = true;
    dismiss();
  };
  useEffect(() => {
    if (!tooltip && open) change(id, false);
  }, [tooltip, open, change, id]);

  return <Tooltip title={tooltip} placement="right" mouseEnterDelay={warm ? 0 : undefined}
    open={!!tooltip && open} onOpenChange={next => {
      if (!next) change(id, false);
      else if (!dismissed.current && pointerInside.current) change(id, true);
    }}>
    <button {...props}
      onPointerEnter={event => {
        pointerInside.current = true;
        dismissed.current = false;
        onPointerEnter?.(event);
      }}
      onPointerLeave={event => {
        pointerInside.current = false;
        onPointerLeave?.(event);
      }}
      onKeyUp={event => {
        if (event.key === 'Tab') {
          dismissed.current = false;
          if (tooltip) change(id, true);
        }
        onKeyUp?.(event);
      }}
      onBlur={event => {
        change(id, false);
        onBlur?.(event);
      }}
      onPointerDown={dismissTooltip}
      onClick={event => { dismissTooltip(); onClick?.(event); }} />
  </Tooltip>;
}

const getDefaultSelectedUploadKeys = (uploads: Upload[], excludedExtensions: readonly string[] = []): React.Key[] => (
  uploads
    .filter((item) => !isFileExtensionExcluded(item.file_name, excludedExtensions))
    .map((item) => item.reference_id)
)

const moduleOrder = ['learning', 'classroom', 'score', 'todo', 'download', 'setting'];

export default function Home({
  setIsLogin,
  currentUsername,
  setCurrentUsername,
  setAutoLoginUsername,
  setAutoLoginPassword,
  currentVersion,
  latestVersionData,
  updateIndicator,
  onUpdateAction,
  setOpenVersionModal
}: HomeProps) {

  const { modal, notification } = useDesktopApp()
  const { savedConfig: config, ready } = useConfig();
  const configReady = useRef(ready); configReady.current = ready;
  const downloadManager = useDownloadManager();

  // Destructure tasks and count here
  const { count: downloadingCount, tasks: downloadTasks } = useDownloadList();
  const { pageRequested, consumePageRequest } = useDownloadNavigation();

  const [panelCollapsed, setPanelCollapsed] = useState(() => localStorage.getItem('context-panel-collapsed') === 'true');
  const [panelWidth, setPanelWidth] = useState(() => {
    const stored = Number(localStorage.getItem('context-panel-width'));
    return stored >= 200 && stored <= 420 ? stored : 280;
  });
  const resizePanel = (width: number) => { setPanelWidth(width); localStorage.setItem('context-panel-width', String(width)); };
  const togglePanel = () => {
    clearTimeout(peekTimer.current);
    if (peek) setCurrent(peek);
    setPeek(null);
    setPanelCollapsed(value => { localStorage.setItem('context-panel-collapsed', String(!value)); return !value; });
  };
  const [current, setCurrent] = useState(() => {
    const page = isPreview ? new URLSearchParams(location.search).get('page') : null;
    return page && moduleOrder.includes(page) ? page : 'learning';
  })
  const [visited, setVisited] = useState([current]);
  const [{ peek, switchingPeek }, setPeekState] = useState<{ peek: string | null; switchingPeek: boolean }>({ peek: null, switchingPeek: false });
  const setPeek = useCallback((next: string | null) => {
    setPeekState(previous => previous.peek === next ? previous : { peek: next, switchingPeek: previous.peek !== null && next !== null });
  }, []);
  const peekTimer = useRef<ReturnType<typeof setTimeout>>();
  const [railTooltipId, setRailTooltipId] = useState<string | null>(null);
  const [railWarm, setRailWarm] = useState(false);
  const pointerInRail = useRef(false);
  const leaveRail = () => {
    pointerInRail.current = false;
    setRailWarm(false);
  };
  const changeRailTooltip = useCallback((id: string, open: boolean) => {
    if (open) {
      setRailTooltipId(id);
      if (pointerInRail.current) setRailWarm(true);
    } else {
      setRailTooltipId(current => current === id ? null : current);
    }
  }, []);
  const railTooltips: RailTooltips = {
    openId: railTooltipId,
    warm: railWarm,
    change: changeRailTooltip,
    dismiss: () => {
      setRailTooltipId(null);
      setRailWarm(false);
    },
  };
  useEffect(() => {
    if (!railWarm || railTooltipId) return;
    // Keep the rail warm across the gaps between buttons.
    const timer = setTimeout(() => setRailWarm(false), RAIL_TOOLTIP_GRACE_MS);
    return () => clearTimeout(timer);
  }, [railWarm, railTooltipId]);
  const pointerInPeek = useRef(false);
  const keyboardInPeek = useRef(false);
  const keepPeek = () => clearTimeout(peekTimer.current);
  const dismissPeek = useCallback(() => {
    clearTimeout(peekTimer.current);
    peekTimer.current = setTimeout(() => {
      if (pointerInPeek.current) return;
      if (keyboardInPeek.current && document.activeElement?.closest('.context-panel')) return;
      setPeek(null);
    }, 240);
  }, [setPeek]);
  const hoverModule = (page: string) => {
    if (!panelCollapsed) return;
    clearTimeout(peekTimer.current);
    peekTimer.current = setTimeout(() => {
      setVisited(pages => pages.includes(page) ? pages : [...pages, page]);
      setPeek(page);
    }, 160);
  };
  const railPreview = (page: string) => ({
    'data-module': page,
    'aria-expanded': panelCollapsed ? peek === page : current === page,
    onPointerEnter: (event: React.PointerEvent) => { if (event.pointerType !== 'touch') { pointerInPeek.current = true; hoverModule(page); } },
    onPointerLeave: dismissPeek,
    onFocus: (event: React.FocusEvent) => { keyboardInPeek.current = event.currentTarget.matches(':focus-visible'); hoverModule(page); },
    onBlur: dismissPeek,
  });
  useEffect(() => () => clearTimeout(peekTimer.current), []);
  useEffect(() => {
    if (!peek) { pointerInPeek.current = false; return; }
    const containsPointer = (target: EventTarget | null) => target instanceof Element
      && !!target.closest('.context-panel, .navigation-rail, .ant-select-dropdown, .ant-picker-dropdown, .ant-dropdown');
    // Track actual pointer movement, not blur/leave caused by disabled controls,
    // layout changes or a popup being removed after selection.
    const move = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const wasKeyboard = keyboardInPeek.current;
      keyboardInPeek.current = false;
      const inside = containsPointer(event.target);
      if (inside === pointerInPeek.current && !wasKeyboard) return;
      pointerInPeek.current = inside;
      if (inside) clearTimeout(peekTimer.current);
      else dismissPeek();
    };
    const leaveWindow = (event: PointerEvent) => {
      if (event.relatedTarget !== null) return;
      pointerInPeek.current = false;
      dismissPeek();
    };
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      keyboardInPeek.current = false;
      if (containsPointer(target)) {
        pointerInPeek.current = true;
        clearTimeout(peekTimer.current);
      } else if (!target.closest('.navigation-rail, .ant-modal-root')) {
        clearTimeout(peekTimer.current); setPeek(null);
      }
    };
    const escape = (event: KeyboardEvent) => {
      keyboardInPeek.current = true;
      if (event.key === 'Escape') {
        clearTimeout(peekTimer.current); setPeek(null);
        // Avoid focus-trigger reopening after Escape.
        (document.activeElement as HTMLElement)?.blur?.();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerout', leaveWindow);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerout', leaveWindow);
      document.removeEventListener('keydown', escape);
    };
  }, [peek, dismissPeek, setPeek]);
  const [classroomRefreshRequest, setClassroomRefreshRequest] = useState(0);
  const [downloadResetFilterRequest, setDownloadResetFilterRequest] = useState(0);
  const [caldavRequest, setCaldavRequest] = useState(0);
  const navigate = useCallback((page: string) => {
    setVisited(pages => pages.includes(page) ? pages : [...pages, page]);
    setCurrent(page);
    clearTimeout(peekTimer.current);
    setPeek(null);
  }, [setPeek]);
  useEffect(() => {
    if (pageRequested) {
      setDownloadResetFilterRequest(request => request + 1);
      navigate('download');
      consumePageRequest();
    }
  }, [pageRequested, consumePageRequest, navigate]);

  const { score, loadingScore, scoreError, scoreStaleHint, scoreConfigError, lastSyncScore, totalGp, totalCredit, handleSyncScore } = useScores();

  const [courseList, setCourseList] = useState<LearningCourse[]>(() => getPreviewData()?.courses || [])
  const [selectedCourseKeys, setSelectedCourseKeys] = useState<React.Key[]>(() => getPreviewData()?.courses.map(item => item.id) || [])
  const [loadingUploadList, setLoadingUploadList] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [uploadsEmpty, setUploadsEmpty] = useState(false)
  const [uploadsFromAutoDownload, setUploadsFromAutoDownload] = useState(false)
  const [uploadList, setUploadList] = useState<Upload[]>(() => getPreviewData()?.uploads || [])
  const [selectedUploadKeys, setSelectedUploadKeys] = useState<React.Key[]>(() => getPreviewData()?.uploads.slice(0, 3).map(item => item.reference_id) || [])
  const [syncingUpload, setSyncingUpload] = useState(false)
  const [lastSyncUpload, setLastSyncUpload] = useState<string | null>(null)

  const syncUploadTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const uploadRequestInFlight = useRef(false)
  const uploadRun = useRef(0)
  const uploadFetchGeneration = useRef(0)
  const courseListRef = useRef(courseList)
  courseListRef.current = courseList
  const selectedCourseKeysRef = useRef(selectedCourseKeys)
  const configRef = useRef(config)
  const todos = useTodos();

  useEffect(() => {
    configRef.current = config
    if (ready) downloadManager.maxConcurrentTasks = config.max_concurrent_tasks
  }, [config, ready, downloadManager])

  useEffect(() => {
    setAutoLoginUsername('')
    setAutoLoginPassword('')
    invoke<boolean>('check_login').then((res) => {
      if (!res) setIsLogin(false)
    }).catch(() => setIsLogin(false))

    // DownloadManager publishes list and count changes through useDownloadList.


    const unlistenProgress = listen<Progress>('download-progress', (res) => {
      downloadManager.updateProgress(res.payload)
    })

    const unlistenClose = listen('close-requested', () => {
      if (!configRef.current.tray) exit(0)
    })

    return () => {
      stopSyncUpload()
      // downloadManager.cleanUp() // Do NOT clean up on unmount, as manager is global singleton now
      unlistenProgress.then((fn) => fn())
      unlistenClose.then((fn) => fn())
    }
  }, [setAutoLoginPassword, setAutoLoginUsername, setIsLogin, downloadManager])

  useEffect(() => {
    if (currentUsername) return
    let cancelled = false
    invoke<string>('get_current_username').then((username) => {
      if (!cancelled && username) setCurrentUsername(username)
    }).catch(() => { })
    return () => { cancelled = true }
  }, [currentUsername, setCurrentUsername])

  const logoutInFlight = useRef(false);
  const logout = () => {
    if (logoutInFlight.current) return;
    const doLogout = async () => {
      if (logoutInFlight.current) return;
      logoutInFlight.current = true;
      stopSyncUpload();
      setSyncingUpload(false);
      try {
        if (!await downloadManager.cleanUp()) {
          notification.error({ title: '退出登录失败', description: '下载任务尚未全部停止，请在下载列表查看任务状态后重试。' });
          return;
        }
        await invoke('logout');
        setIsLogin(false);
      } catch (err) {
        notification.error({ title: '退出登录失败', description: String(err) });
      } finally {
        logoutInFlight.current = false;
      }
    };
    if (downloadingCount > 0 || syncingUpload) {
      modal.confirm({
        className: 'desktop-modal desktop-confirm',
        width: 400,
        centered: true,
        closable: true,
        mask: { closable: true },
        icon: null,
        title: '停止后台任务并退出登录？',
        content: `退出后将停止${[syncingUpload && '课件同步', downloadingCount > 0 && `${downloadingCount} 项下载任务`].filter(Boolean).join('、')}。`,
        okText: '停止并退出',
        cancelText: '取消',
        cancelButtonProps: { autoInsertSpace: false },
        focusable: { autoFocusButton: 'cancel' },
        onOk: doLogout
      })
    } else doLogout()
  }

  const onMenuClick = ({ key }: { key: string }) => {
    if (key === 'logout') logout()
    else navigate(key)
  }

  const onCourseSelectionChange = (keys: React.Key[]) => {
    const previous = selectedCourseKeysRef.current
    selectedCourseKeysRef.current = keys
    if (uploadRequestInFlight.current && !sameSelection(previous, keys)) {
      uploadFetchGeneration.current++
      uploadRequestInFlight.current = false
      setLoadingUploadList(false)
    }
    setSelectedCourseKeys(keys)
    setUploadsEmpty(false)
    if (uploadList.length === 0) setUploadError(null)
  }

  const isCurrentUploadFetch = (run: number, fetchId: number) =>
    run === uploadRun.current && fetchId === uploadFetchGeneration.current && configReady.current

  const applyUploadResult = async (uploads: Upload[], syncUpload: boolean, run: number, fetchId: number) => {
    if (!isCurrentUploadFetch(run, fetchId)) return
    const selectedKeys = getDefaultSelectedUploadKeys(uploads, configRef.current.excluded_upload_extensions)
    const autoDownload = syncUpload && configRef.current.auto_download
    let remaining = uploads
    if (autoDownload && selectedKeys.length) {
      const selected = uploads.filter(item => selectedKeys.includes(item.reference_id))
      const paths = await resolveCourseFolders(selected)
      if (!isCurrentUploadFetch(run, fetchId)) return
      selected.forEach((item, index) => downloadManager.addTask(new LearningTask(item, paths[index], true), true))
      remaining = uploads.filter(item => !selectedKeys.includes(item.reference_id))
    }
    setUploadError(null)
    setUploadsEmpty(remaining.length === 0)
    setUploadsFromAutoDownload(autoDownload && remaining.length > 0)
    setUploadList(remaining)
    setSelectedUploadKeys(previous => refreshedSelection(previous, remaining.map(item => item.reference_id), configRef.current.auto_select_all_courseware, autoDownload ? [] : selectedKeys))
    if (syncUpload) setLastSyncUpload(dayjs().format('YYYY-MM-DD HH:mm:ss'))
  }

  const updateUploadList = () => {
    if (logoutInFlight.current || !configReady.current || uploadRequestInFlight.current) return
    const courses = courseList.filter((item) => selectedCourseKeysRef.current.includes(item.id))
    if (courses.length === 0) {
      notification.error({ title: '请选择课程' })
      return
    }
    const run = uploadRun.current
    const fetchId = ++uploadFetchGeneration.current
    uploadRequestInFlight.current = true
    setUploadsEmpty(false)
    setLoadingUploadList(true)
    invoke<Upload[]>('get_uploads_list', { courses, syncUpload: syncingUpload }).then(async (res) => {
      await applyUploadResult(res, syncingUpload, run, fetchId)
      if (!isCurrentUploadFetch(run, fetchId)) return
      notification.destroy('learning-uploads-error')
    }).catch((err) => {
      if (!isCurrentUploadFetch(run, fetchId)) return
      setUploadError(String(err))
      notification.error({ key: 'learning-uploads-error', title: '获取课件列表失败', description: String(err) })
    }).finally(() => {
      if (fetchId !== uploadFetchGeneration.current) return
      uploadRequestInFlight.current = false
      setLoadingUploadList(false)
    })
  }

  const startSyncUpload = () => {
    clearTimeout(syncUploadTimer.current)
    const run = ++uploadRun.current
    const scheduleNext = () => {
      clearTimeout(syncUploadTimer.current)
      syncUploadTimer.current = setTimeout(syncUploadTask, Math.floor(Math.random() * 60000) + 60000)
    }
    const syncUploadTask = () => {
      if (run !== uploadRun.current) return
      // Manual refresh takes priority: skip this tick rather than queueing a request.
      if (!configReady.current || uploadRequestInFlight.current) { scheduleNext(); return }
      const courses = courseListRef.current.filter((item) => selectedCourseKeysRef.current.includes(item.id))
      if (!courses.length) { scheduleNext(); return }
      const fetchId = ++uploadFetchGeneration.current
      uploadRequestInFlight.current = true
      setLoadingUploadList(true)
      invoke<Upload[]>('get_uploads_list', { courses, syncUpload: true }).then(uploads => applyUploadResult(uploads, true, run, fetchId)).catch((err) => {
        if (!isCurrentUploadFetch(run, fetchId)) return
        setUploadError(String(err))
        notification.error({ title: '同步课件失败', description: String(err) })
      }).finally(() => {
        if (fetchId === uploadFetchGeneration.current) {
          uploadRequestInFlight.current = false
          setLoadingUploadList(false)
        }
        if (run === uploadRun.current) scheduleNext()
      })
    }
    syncUploadTask()
  }

  const stopSyncUpload = () => {
    uploadRun.current++
    uploadFetchGeneration.current++
    clearTimeout(syncUploadTimer.current)
    syncUploadTimer.current = undefined
    uploadRequestInFlight.current = false
    setLoadingUploadList(false)
  }

  const handleSwitchSyncUpload = (checked: boolean) => {
    if (logoutInFlight.current || (checked && !configReady.current)) return
    if (checked && !courseList.some(item => selectedCourseKeys.includes(item.id))) return
    setSyncingUpload(checked)
    if (checked) startSyncUpload()
    else stopSyncUpload()
  }

  const shortcutHandlerRef = useRef<(event: KeyboardEvent) => void>();
  React.useLayoutEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const primaryModifier = isMacDesktop ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!primaryModifier || event.altKey || event.shiftKey || event.isComposing || event.defaultPrevented) return;
      const modalOpen = Array.from(document.querySelectorAll('.ant-modal-wrap')).some(
        wrap => wrap.getClientRects().length > 0 && getComputedStyle(wrap).visibility !== 'hidden',
      );
      if (modalOpen) return;

      const key = event.key.toLowerCase();
      if (event.code === 'Backslash' || key === '\\') {
        event.preventDefault();
        togglePanel();
      } else if (/^[1-6]$/.test(key)) {
        event.preventDefault();
        navigate(moduleOrder[Number(key) - 1]);
      } else if (key === 'f') {
        const page = document.querySelector('.module-page:not([hidden]):not(.module-peeking)');
        const searchSelector = '.resource-search input:not(:disabled)';
        const input = page?.querySelector<HTMLInputElement>(`.workspace-main ${searchSelector}`)
          ?? page?.querySelector<HTMLInputElement>(`.context-panel ${searchSelector}`);
        if (input) {
          event.preventDefault();
          input.focus();
          input.select();
        }
      } else if (key === 'r') {
        event.preventDefault();
        switch (current) {
          case 'learning':
            if (configReady.current && !loadingUploadList && courseListRef.current.some(item => selectedCourseKeysRef.current.includes(item.id))) updateUploadList();
            break;
          case 'classroom':
            setClassroomRefreshRequest(value => value + 1);
            break;
          case 'score':
            if (!loadingScore) handleSyncScore();
            break;
          case 'todo':
            if (!todos.loading && !todos.exporting) void todos.refresh(true);
            break;
        }
      }
    };
    shortcutHandlerRef.current = handleKeyDown;
  });
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => shortcutHandlerRef.current?.(event);
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  return (
    <PanelContext.Provider value={{ collapsed: panelCollapsed, toggle: togglePanel, width: panelWidth, setWidth: resizePanel, peek, switchingPeek, keepPeek, dismissPeek, activateModule: setCurrent }}>
      <WindowChrome navigation />
      <div className="desktop-shell">
        <nav className="navigation-rail" aria-label="主导航"
          onPointerOver={event => {
            if (event.currentTarget.contains(event.target as Node)) pointerInRail.current = event.pointerType !== 'touch';
          }}
          onPointerOut={event => {
            // A portaled tooltip is a React descendant outside the rail's DOM.
            if (pointerInRail.current && !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) leaveRail();
          }}
          onPointerLeave={leaveRail}>

          {[
            { key: 'learning', label: '学在浙大', icon: <PlatformIcon platform="learning" />, active: syncingUpload },
            { key: 'classroom', label: '智云课堂', icon: <PlatformIcon platform="classroom" />, active: false },
            { key: 'score', label: '成绩查询', icon: <BarChartOutlined />, active: false },
            { key: 'todo', label: '待办事项', icon: <CarryOutOutlined />, active: false },
          ].map(item => <RailButton key={item.key} tooltips={railTooltips} tooltip={panelCollapsed ? null : `${item.label}${item.active ? ' · 自动同步已开启' : ''}`}
              {...railPreview(item.key)} className={`rail-button ${current === item.key ? 'active' : ''}`} aria-label={`${item.label}${item.active ? ' · 自动同步已开启' : ''}`}
              aria-current={current === item.key ? 'page' : undefined} onClick={() => navigate(item.key)}>
            <Badge className="status-badge" dot={item.active}>{item.icon}</Badge>
          </RailButton>)}
          <div className="rail-spacer" />
          <PreviewMenu navigation />
          {updateIndicator && <RailButton tooltips={railTooltips} tooltip={updateIndicator.label}
            className={`rail-button rail-update rail-update-${updateIndicator.stage}`} aria-label={updateIndicator.label}
            disabled={updateIndicator.stage === 'installing'} aria-busy={updateIndicator.stage === 'installing' || undefined}
            onClick={onUpdateAction}>
            <UpdateIndicator state={updateIndicator} />
          </RailButton>}
          <RailButton tooltips={railTooltips} tooltip="帮助" className="rail-button" aria-label="帮助" onClick={() => shell.open('https://github.com/PeiPei233/zju-learning-assistant').catch(err => notification.error({ title: '打开帮助失败', description: String(err) }))}><QuestionCircleOutlined /></RailButton>
          <RailButton tooltips={railTooltips} tooltip={panelCollapsed ? null : `下载列表${downloadingCount ? ` · ${downloadingCount} 项进行中` : ''}`} {...railPreview('download')} className={`rail-button ${current === 'download' ? 'active' : ''}`} aria-current={current === 'download' ? 'page' : undefined} aria-label={`下载列表${downloadingCount ? ` · ${downloadingCount} 项进行中` : ''}`} onClick={() => navigate('download')}><Badge className="status-badge" count={downloadingCount} size="small"><DownloadOutlined /></Badge></RailButton>
          <RailButton tooltips={railTooltips} tooltip={panelCollapsed ? null : '设置'} {...railPreview('setting')} className={`rail-button ${current === 'setting' ? 'active' : ''}`} aria-current={current === 'setting' ? 'page' : undefined} aria-label="设置" onClick={() => navigate('setting')}><SettingOutlined /></RailButton>
          <RailButton tooltips={railTooltips} tooltip={`退出登录${currentUsername ? ` · ${currentUsername}` : ''}`} className="rail-button" aria-label={`退出登录${currentUsername ? ` · ${currentUsername}` : ''}`} onClick={() => onMenuClick({ key: 'logout' })}><LogoutOutlined /></RailButton>
        </nav>
        <div className="module-host">
          {visited.includes('learning') && <ModuleFrame name="learning" current={current}><Learning
            syncing={syncingUpload}
            lastSync={lastSyncUpload}
            loadingUploadList={loadingUploadList}
            uploadError={uploadError}
            uploadsEmpty={uploadsEmpty}
            uploadsFromAutoDownload={uploadsFromAutoDownload}
            uploadList={uploadList}
            setUploadList={setUploadList}
            handleSwitchSync={handleSwitchSyncUpload}
            updateUploadList={updateUploadList}
            selectedUploadKeys={selectedUploadKeys}
            setSelectedUploadKeys={setSelectedUploadKeys}
            selectedCourseKeys={selectedCourseKeys}
            setSelectedCourseKeys={onCourseSelectionChange}
            courseList={courseList}
            setCourseList={setCourseList}
          /></ModuleFrame>}
          {visited.includes('classroom') && <ModuleFrame name="classroom" current={current}><Classroom refreshRequest={classroomRefreshRequest} /></ModuleFrame>}
          {visited.includes('score') && <ModuleFrame name="score" current={current}><Score
            lastSync={lastSyncScore}
            totalGp={totalGp}
            totalCredit={totalCredit}
            loading={loadingScore}
            error={scoreError}
            staleHint={scoreStaleHint}
            configError={scoreConfigError}
            score={score}
            handleSync={handleSyncScore}
          /></ModuleFrame>}
          {visited.includes('todo') && <ModuleFrame name="todo" current={current}><Todo {...todos} onOpenCalDav={() => { setCaldavRequest(value => value + 1); navigate('setting'); }} /></ModuleFrame>}
          {visited.includes('download') && <ModuleFrame name="download" current={current}>
            <Download resetFilterRequest={downloadResetFilterRequest} taskList={downloadTasks} downloadManager={downloadManager} />
          </ModuleFrame>}
          {visited.includes('setting') && <ModuleFrame name="setting" current={current}>
            <Setting onOpen={() => navigate('setting')} active={current === 'setting'} caldavRequest={caldavRequest} currentUsername={currentUsername} currentVersion={currentVersion} latestVersionData={latestVersionData} setOpenVersionModal={setOpenVersionModal} />
          </ModuleFrame>}
        </div>
      </div>
    </PanelContext.Provider>
  )
}
