import PanelHeading from '../../components/PanelHeading';
import { useConfig } from '../../context/ConfigContext';
import { useEffect, useId, useState } from 'react';
import dayjs from 'dayjs';
import { Dropdown, Input, Modal, Segmented, type MenuProps } from 'antd';
import ActionTooltip from '../../components/ActionTooltip';
import { CarryOutOutlined, CheckOutlined, CloseOutlined, DownOutlined, EditOutlined, ExclamationCircleOutlined, ExportOutlined, LoadingOutlined, PlusOutlined, ReloadOutlined, SearchOutlined, UndoOutlined } from '@ant-design/icons';
import Workspace from '../../components/Workspace';
import ActionButton from '../../components/ActionButton';
import EmptyState from '../../components/EmptyState';
import FetchState from '../../components/FetchState';
import OverflowText from '../../components/OverflowText';
import OpenActionButton from '../../components/OpenActionButton';
import { shell } from '../../bridge';
import { useDesktopApp } from '../../context/NotificationContext';
import type { useTodos } from '../../hooks/useTodos';
import type { ManualTodoInput, TodoItem } from '../../model';
import { groupTodos, todoDeadline } from './groupTodos';
import ManualTodoModal from './ManualTodoModal';

type SourceFilter = 'all' | 'zju' | 'manual';

const sourceOptions = [
  { label: '全部', value: 'all' },
  { label: '学在浙大', value: 'zju' },
  { label: '手动添加', value: 'manual' },
];

export default function Todo({ items, loading, exporting, manualSaving, error, configError, lastSync, refresh, exportTodos, saveManualTodo, toggleManualTodoCompleted, deleteManualTodo, onOpenCalDav }: ReturnType<typeof useTodos> & { onOpenCalDav: () => void }) {
  const { savedConfig: config } = useConfig();
  const { notification } = useDesktopApp();
  const descriptionPrefix = useId();
  const [source, setSource] = useState<SourceFilter>('all');
  const [course, setCourse] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingTodo, setEditingTodo] = useState<TodoItem | null>(null);
  const [now, setNow] = useState(() => dayjs());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const updateNow = () => {
      clearTimeout(timer);
      const current = dayjs();
      const currentTime = current.valueOf();
      let nextUpdate = current.startOf('day').add(1, 'day').valueOf();
      for (const item of items) {
        const deadline = todoDeadline(item)?.valueOf();
        // The deadline is overdue one millisecond after it is reached.
        if (deadline !== undefined && deadline >= currentTime) nextUpdate = Math.min(nextUpdate, deadline + 1);
      }
      setNow(current);
      timer = setTimeout(updateNow, Math.max(0, nextUpdate - Date.now()));
    };
    // Refresh after sleep or returning to the app, even when syncing is disabled.
    const onVisible = () => { if (document.visibilityState === 'visible') updateNow(); };
    updateNow();
    window.addEventListener('focus', updateNow);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', updateNow);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [items]);
  const sourceItems = items.filter(item => source === 'all' || item.source === source);
  const zjuCount = items.filter(item => item.source === 'zju').length;
  const manualCount = items.filter(item => item.source === 'manual').length;
  const courseLabel = (item: TodoItem) => item.course_name || '未分类';
  const courses = Array.from(new Set(sourceItems.map(courseLabel)));
  // If a course disappears after a sync, return to the complete current result.
  const activeCourse = courses.includes(course ?? '') ? course : null;
  const normalized = query.trim().toLocaleLowerCase();
  const visible = sourceItems.filter(item => (!activeCourse || courseLabel(item) === activeCourse) &&
    (!normalized || `${item.title}\n${item.course_name}\n${item.note ?? ''}`.toLocaleLowerCase().includes(normalized)));
  const busy = loading || exporting || manualSaving;
  const hasFilters = Boolean(normalized || activeCourse || source !== 'all');
  const emptyLabel = normalized || activeCourse ? '没有匹配的结果'
    : source === 'manual' ? '暂无手动待办'
      : source === 'zju' ? '暂无学在浙大待办'
        : '暂无待办事项';
  const activeVisible = visible.filter(item => !item.completed);
  const exportable = activeVisible.filter(item => todoDeadline(item));
  const open = (url: string) => shell.open(url).catch(err => notification.error({ title: '打开学在浙大失败', description: String(err) }));
  const todoUrl = (item: TodoItem) => item.url || `https://courses.zju.edu.cn/course/${encodeURIComponent(item.course_id)}/learning-activity#/${encodeURIComponent(item.id)}?view=scores`;
  const openEditor = (item: TodoItem | null) => { setEditingTodo(item); setEditorOpen(true); };
  const closeEditor = () => { if (!manualSaving) { setEditorOpen(false); setEditingTodo(null); } };
  const submitManualTodo = async (input: ManualTodoInput) => {
    const id = editingTodo?.source === 'manual' ? String(editingTodo.id) : null;
    try {
      await saveManualTodo(id, input);
      setEditorOpen(false);
      setEditingTodo(null);
      notification.success({ title: id ? '手动待办已更新' : '手动待办已添加' });
    } catch (err) {
      notification.error({ key: 'manual-todo-save-error', title: '保存手动待办失败', description: String(err) });
    }
  };
  const confirmDelete = (item: TodoItem) => {
    Modal.confirm({
      className: 'desktop-modal desktop-confirm',
      title: '删除手动待办？',
      content: `“${item.title}”删除后无法恢复。`,
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deleteManualTodo(String(item.id));
          setEditorOpen(false);
          setEditingTodo(null);
          notification.success({ title: '手动待办已删除' });
        } catch (err) {
          notification.error({ key: 'manual-todo-delete-error', title: '删除手动待办失败', description: String(err) });
          throw err;
        }
      },
    });
  };
  const toggleComplete = async (item: TodoItem) => {
    const completed = !item.completed;
    try {
      await toggleManualTodoCompleted(String(item.id), completed);
      notification.success({ title: completed ? '手动待办已完成' : '手动待办已恢复' });
    } catch (err) {
      notification.error({ key: 'manual-todo-complete-error', title: completed ? '标记完成失败' : '恢复待办失败', description: String(err) });
    }
  };
  const mac = document.documentElement.dataset.platform === 'macos';
  const exportDisabled = busy || !activeVisible.length;
  const exportMenu: MenuProps['items'] = [
    {
      type: 'group',
      label: `日历 · 含截止时间 (${exportable.length})`,
      children: [
        { key: 'ics', label: 'iCalendar 文件', disabled: !exportable.length },
        { key: 'caldav_calendar', label: 'CalDAV 日历', disabled: !exportable.length },
        ...(mac ? [{ key: 'calendar', label: '日历 App', disabled: !exportable.length }] : []),
      ],
    },
    { type: 'divider' },
    {
      type: 'group',
      label: `待办与提醒 · 全部 (${activeVisible.length})`,
      children: [
        { key: 'caldav_tasks', label: 'CalDAV 待办事项', disabled: !activeVisible.length },
        ...(mac ? [{ key: 'reminder', label: '提醒事项 App', disabled: !activeVisible.length }] : []),
      ],
    },
  ];
  const handleExport = (key: string) => {
    if (key.startsWith('caldav_') && (!config.caldav_server || !config.caldav_username || !config.caldav_password || !(key === 'caldav_calendar' ? config.caldav_calendar : config.caldav_task_list))) {
      notification.warning({ key: 'caldav-config-required', title: '请先配置 CalDAV', description: '填写 CalDAV 连接信息并选择导出位置后，即可导出待办。', actions: <ActionButton onClick={() => { notification.destroy('caldav-config-required'); onOpenCalDav(); }}>前往设置</ActionButton> });
      return;
    }
    void exportTodos(key, key === 'reminder' || key === 'caldav_tasks' ? activeVisible : exportable);
  };
  return <Workspace headerless title="待办事项" panel={<>
    <PanelHeading><h2>待办事项</h2></PanelHeading>
    <div className="panel-list todo-course-list resource-list resource-list-compact">
      <p className="todo-course-heading">课程</p>
      <div className="resource-rows">
        {[{ id: null, name: '全部课程', count: sourceItems.length }, ...courses.map(name => ({ id: name, name, count: sourceItems.filter(item => courseLabel(item) === name).length }))].map(item =>
          <button key={item.id ?? 'all'} className={`resource-row todo-course ${activeCourse === item.id ? 'is-selected' : ''}`} aria-pressed={activeCourse === item.id} disabled={exporting} onClick={() => setCourse(item.id)}>
            <OverflowText className="resource-name" text={item.name} /><span className="resource-meta">{item.count}</span>
          </button>)}
      </div>
    </div>
    <div className="panel-bottom"><p>{config.todo_auto_sync ? '待办自动更新，手动待办保存在本机；同步与通知可在设置中调整。' : '自动同步已关闭，已有待办仍会按设置提醒。'}</p><p>最后更新 · {lastSync || '尚未更新'}</p></div>
  </>} footer={<><span className="muted">共 {visible.length} 项待办 · 学在浙大 {zjuCount} · 手动 {manualCount}</span><button className="text-button" onClick={() => void open('https://courses.zju.edu.cn')}>打开学在浙大 <ExportOutlined /></button></>}>
    <><section className="resource-list todo-list" aria-label="待办列表" aria-busy={loading}>
      <div className="resource-toolbar">
        <div className="resource-heading"><h2>待办列表</h2><span>{activeCourse || normalized || source !== 'all' ? `${visible.length} / ${sourceItems.length}` : sourceItems.length}</span></div>
        <Input className="resource-search" aria-label="搜索待办或课程" placeholder="搜索待办或课程…" prefix={<SearchOutlined />} disabled={exporting} value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Escape' || !query || exporting) return;
            event.preventDefault();
            event.stopPropagation();
            setQuery('');
          }}
          suffix={query ? <ActionTooltip title="清除搜索"><button className="icon-button" aria-label="清除搜索" disabled={exporting} onClick={() => setQuery('')}><CloseOutlined /></button></ActionTooltip> : null} />
        <Segmented className="todo-source-filter" aria-label="按待办来源筛选" options={sourceOptions} value={source} disabled={exporting || manualSaving} onChange={value => setSource(value as SourceFilter)} />
        <div className="resource-toolbar-actions todo-actions">
          <ActionButton variant="secondary" disabled={busy} onClick={() => openEditor(null)}><PlusOutlined />添加待办</ActionButton>
          <ActionButton variant="secondary" disabled={busy} aria-busy={loading} onClick={() => void refresh(true)}><ReloadOutlined spin={loading} />{loading ? '正在刷新' : '立即刷新'}</ActionButton>
          <Dropdown trigger={['click']} disabled={exportDisabled}
            menu={{ items: exportMenu, onClick: ({ key }) => handleExport(key) }}>
            <ActionButton aria-label="导出当前结果" variant="secondary" disabled={exportDisabled} aria-busy={exporting}>
              {exporting ? <LoadingOutlined spin /> : <ExportOutlined />}导出当前结果
              <DownOutlined className="todo-export-caret" aria-hidden="true" />
            </ActionButton>
          </Dropdown>
        </div>
      </div>
      <div className="resource-selection">
        <div>{error && items.length > 0
          ? <span className="inline-status-warning" role="status"><ExclamationCircleOutlined aria-hidden="true" /><OverflowText text="待办加载失败，显示上次结果" /></span>
          : loading && items.length ? <FetchState inline label="正在更新待办…" /> : <OverflowText text="点击学在浙大待办打开网页；手动待办可编辑、完成或恢复" />}</div>
      </div>
      <div className="resource-rows">
        {loading && !items.length ? <FetchState label="正在获取待办…" /> : !visible.length ? (
          configError
            ? <EmptyState variant="error" detail={configError} action={<button type="button" className="text-button" onClick={() => void refresh(true)}>重试读取设置</button>}>读取设置失败</EmptyState>
            : !items.length && error
              ? <EmptyState variant="error" detail={error} action={<button type="button" className="text-button" onClick={() => void refresh(true)}>重试</button>}>获取待办失败</EmptyState>
              : <EmptyState icon={hasFilters ? <SearchOutlined /> : <CarryOutOutlined />} action={hasFilters ? <button type="button" className="text-button" onClick={() => { setQuery(''); setCourse(null); setSource('all'); }}>清除筛选</button> : undefined}>
                {emptyLabel}
              </EmptyState>
        ) : groupTodos(visible, now).map(group => <section key={group.label} className={`todo-group${group.label === '已截止' ? ' is-overdue' : ''}${group.label === '已完成' ? ' is-completed' : ''}`} aria-label={group.label}>
          <h3>{group.label} · {group.items.length}</h3>
          {group.items.map(item => {
            const due = todoDeadline(item);
            const descriptionId = `${descriptionPrefix}-${encodeURIComponent(String(item.course_id))}-${encodeURIComponent(String(item.id))}`;
            const description = [courseLabel(item), item.note].filter(Boolean).join(' · ');
            const content = <>
              <span className="resource-copy"><OverflowText className="resource-name" text={item.title} /><OverflowText id={`${descriptionId}-description`} className="resource-description" text={description} /></span>
              <span id={`${descriptionId}-deadline`} className="resource-meta todo-deadline">{due ? due.isSame(now, 'day') ? '今天' : due.format('YYYY-MM-DD') : '未设截止时间'}{due && <span>{due.format('HH:mm')}</span>}</span>
            </>;
            if (item.source === 'manual') return <div key={`${item.course_id}-${item.id}`} className={`resource-row todo-row todo-row-manual${item.completed ? ' is-completed' : ''}`}>
              <button type="button" className="todo-row-main" disabled={busy} onClick={() => openEditor(item)} aria-label={`编辑手动待办：${item.title}`} aria-describedby={`${descriptionId}-description ${descriptionId}-deadline`}>
                {content}
              </button>
              <div className="todo-row-actions">
                <ActionTooltip title="编辑手动待办"><button type="button" className="icon-button" disabled={busy} aria-label={`编辑：${item.title}`} onClick={() => openEditor(item)}><EditOutlined /></button></ActionTooltip>
                <ActionTooltip title={item.completed ? '恢复为未完成' : '标记为已完成'}><button type="button" className="icon-button" disabled={busy} aria-label={`${item.completed ? '恢复' : '完成'}：${item.title}`} onClick={() => void toggleComplete(item)}>{item.completed ? <UndoOutlined /> : <CheckOutlined />}</button></ActionTooltip>
              </div>
            </div>;
            return <OpenActionButton hint="打开待办页面" key={`${item.course_id}-${item.id}`} className="resource-row todo-row" disabled={busy} onClick={() => void open(todoUrl(item))} aria-label={`${item.title}，前往学在浙大`} aria-describedby={`${descriptionId}-description ${descriptionId}-deadline`}>
              {content}
            </OpenActionButton>;
          })}
        </section>)}
      </div>
    </section><ManualTodoModal open={editorOpen} item={editingTodo} courses={Array.from(new Set(items.map(item => item.course_name).filter(Boolean)))} saving={manualSaving} onCancel={closeEditor} onDelete={editingTodo?.source === 'manual' ? () => confirmDelete(editingTodo) : undefined} onSubmit={input => void submitManualTodo(input)} /></>
  </Workspace>;
}
