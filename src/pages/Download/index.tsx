import EmptyState from '../../components/EmptyState';
import { useDesktopApp } from '../../context/NotificationContext';
import ActionButton from '../../components/ActionButton';
import { useEffect, useRef, useState } from 'react';
import Workspace from '../../components/Workspace';
import PanelHeading from '../../components/PanelHeading';
import IconAction from '../../components/IconAction';
import FileTypeIcon from '../../components/FileTypeIcon';
import OverflowText from '../../components/OverflowText';
import { Progress } from 'antd';
import OpenActionButton from '../../components/OpenActionButton';
import { LoadingOutlined, FolderOpenOutlined, ReloadOutlined, CloseCircleOutlined, CloseOutlined, ClearOutlined, DownloadOutlined } from '@ant-design/icons';
import { ClassroomTask, DownloadManager, Task } from '../../downloadManager';
import { bytesToSize } from '../../utils';

const statusLabels: Record<string, string> = { pending: '等待中', downloading: '下载中', writing: '写入中', done: '已完成', failed: '失败', canceling: '正在取消…', canceled: '已取消' };

function isActive(task: Task) {
  return ['pending', 'downloading', 'writing', 'canceling'].includes(task.status);
}

function completedScale(item: Task) {
  if (item instanceof ClassroomTask) return item.totalSize > 0 ? `${item.totalSize} 页` : '';
  const size = item.totalSize > 0 ? item.totalSize : item.downloadedSize;
  return size > 0 ? bytesToSize(size) : '';
}

interface DownloadProps {
  resetFilterRequest: number;
  taskList: Task[];
  downloadManager: DownloadManager;
}

export default function Download({ taskList, downloadManager, resetFilterRequest }: DownloadProps) {
  const { modal, notification } = useDesktopApp();

  const [filter, setFilter] = useState('all');
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (resetFilterRequest > 0) setFilter('all');
  }, [resetFilterRequest]);

  const filters = [
    { key: 'all', label: '全部任务', match: (_: Task) => true },
    { key: 'active', label: '进行中', match: isActive },
    { key: 'done', label: '已完成', match: (task: Task) => task.status === 'done' },
    { key: 'failed', label: '失败与取消', match: (task: Task) => ['failed', 'canceled'].includes(task.status) },
  ];
  const currentFilter = filters.find(item => item.key === filter)!;
  const activeCount = taskList.filter(isActive).length;
  const visibleTasks = taskList.filter(currentFilter.match);
  const visibleActiveCount = visibleTasks.filter(isActive).length;
  function clearList() {
    const clearCurrent = () => downloadManager.clearTasks(currentFilter.match);
    if (visibleActiveCount === 0) {
      void clearCurrent();
      return;
    }
    modal.confirm({
      className: 'desktop-modal desktop-confirm',
      width: 400,
      centered: true,
      closable: true,
      mask: { closable: true },
      icon: null,
      title: filter === 'all' ? '停止进行中的下载并清空列表？' : '停止进行中的下载并清空当前列表？',
      content: `清空后将取消 ${visibleActiveCount} 项进行中的下载任务，并移除${filter === 'all' ? '全部' : '这些'}记录。`,
      okText: '停止并清空',
      cancelText: '取消',
      cancelButtonProps: { autoInsertSpace: false },
      focusable: { autoFocusButton: 'cancel' },
      onOk: clearCurrent,
    });
  }
  return (
    <Workspace title={currentFilter.label} panel={<>
      <PanelHeading><h2>下载列表</h2></PanelHeading>
      <nav className="context-navigation" aria-label="下载分类">{filters.map(item => <button key={item.key}
        className={filter === item.key ? 'active' : ''} aria-current={filter === item.key ? 'page' : undefined}
        onClick={() => {
          if (filter === item.key) return;
          setFilter(item.key);
          const body = contentRef.current?.closest('.workspace-body');
          if (body) body.scrollTop = 0;
        }}>{item.label}<span>{taskList.filter(item.match).length}</span></button>)}</nav>
      <div className="panel-bottom">切换页面后，下载继续在后台运行。</div>
    </>} actions={<div className="download-batch-actions">
      <ActionButton variant="secondary" disabled={!taskList.some(task => task.status === 'failed')} onClick={() => downloadManager.reDownloadAllTasks()}><ReloadOutlined />重试全部失败</ActionButton>
      <ActionButton variant="secondary" disabled={activeCount === 0} onClick={() => downloadManager.cancelAllTasks()}><CloseCircleOutlined />全部取消</ActionButton>
      <ActionButton variant="secondary" disabled={visibleTasks.length === 0} onClick={clearList}><ClearOutlined />清空当前列表</ActionButton>
    </div>}>
      <div ref={contentRef} className="download-content">
        {visibleTasks.length === 0 && <EmptyState className="download-empty" icon={<DownloadOutlined aria-hidden="true" />}>{!taskList.length ? '暂无下载任务，可在课程页面选择课件下载' : filter === 'active' ? '暂无进行中的任务' : filter === 'done' ? '暂无已完成的任务' : '暂无失败或取消的任务'}</EmptyState>}
        <div className="download-task-list" role="list" aria-label={currentFilter.label}>
          {visibleTasks.map(item => {
            const Content = item.status === 'done' ? OpenActionButton : 'div';
            const scale = item.status === 'done' ? completedScale(item) : '';
            return <div className={`download-task${item.status === 'canceled' ? ' is-canceled' : ''}`} role="listitem" key={item.id}>
              <Content className={`download-task-content ${item.status === 'done' ? 'download-task-open' : ''}`}
                type={item.status === 'done' ? 'button' : undefined}
                aria-label={item.status === 'done' ? `打开文件 ${item.name}` : undefined}
                onClick={item.status === 'done' ? () => { void downloadManager.openTask(item.id, false).catch(err => notification.error({ title: '打开文件失败', description: String(err) })); } : undefined}>
                <FileTypeIcon name={item.name} extension={item instanceof ClassroomTask ? (item.toPdf ? 'pdf' : 'png') : undefined} className="download-file-icon" />
                <span className="download-task-copy">
                  <OverflowText className="download-task-name" text={item.name} />
                  <span className={`download-task-detail ${item.status === 'failed' ? 'is-error' : ''}`}>
                    <span className="download-status">{item.status === 'canceling' || item.status === 'writing' || (item.status === 'downloading' && item.totalSize <= 0)
                      ? <><LoadingOutlined spin /> {['writing', 'canceling'].includes(item.status) ? item.getDescription() : (item.msg || (item.downloadedSize > 0 ? item.getDescription() : '正在准备下载'))}</>
                      : (statusLabels[item.status] || item.status)}{scale && ` · ${scale}`}</span>
                    {item.getDescription() !== statusLabels[item.status] && item.status !== 'done' && item.status !== 'writing' && item.status !== 'canceling' && !(item.status === 'downloading' && item.totalSize <= 0) && <span>{item.getDescription()}</span>}
                  </span>
                  {item.status === 'downloading' && item.totalSize > 0 && <Progress size="small" percent={Math.floor(item.progress * 100)} status="active" />}
                </span>
              </Content>
              <div className="download-task-actions">
                {['failed', 'canceled'].includes(item.status) && <IconAction label="重新下载" aria-label={`重新下载 ${item.name}`} onClick={() => downloadManager.reDownloadTask(item.id)}><ReloadOutlined /></IconAction>}
                {['pending', 'downloading', 'writing'].includes(item.status) && <IconAction label="取消下载" aria-label={`取消下载 ${item.name}`} onClick={() => downloadManager.cancelTask(item.id)}><CloseCircleOutlined /></IconAction>}
                {item.status === 'done' && <>
                  <IconAction label="打开文件夹" aria-label={`打开 ${item.name} 所在文件夹`} onClick={() => downloadManager.openTask(item.id, true).catch(err => notification.error({ title: '打开文件夹失败', description: String(err) }))}><FolderOpenOutlined /></IconAction>
                </>}
                {['done', 'failed', 'canceled'].includes(item.status) && <IconAction label="移除记录" aria-label={`移除 ${item.name} 的下载记录`} onClick={() => downloadManager.removeTask(item.id)}><CloseOutlined /></IconAction>}
              </div>
            </div>;
          })}
        </div>
      </div>
    </Workspace>
  );
}
