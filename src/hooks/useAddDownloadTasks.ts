import { App } from 'antd';
import { useRef } from 'react';
import { useDownloadManager, useDownloadNavigation } from '../context/DownloadContext';
import { Task } from '../downloadManager';
import { useConfig } from '../context/ConfigContext';

export function useAddDownloadTasks() {
  const { modal } = App.useApp();
  const downloadManager = useDownloadManager();
  const { requestDownloadPage } = useDownloadNavigation();
  const { savedConfig: config, ready } = useConfig();
  const latest = useRef({ config, ready }); latest.current = { config, ready };

  const addTasks = async <T extends Task>(tasks: T[]): Promise<T[]> => {
    if (!latest.current.ready || tasks.length === 0) return [];

    const existingCount = tasks.filter(task => downloadManager.checkTaskExists(task)).length;
    const newCount = tasks.length - existingCount;

    const doAdd = (reDownload: boolean) => {
      if (!latest.current.ready) return [];
      const added: T[] = [];
      for (const task of tasks) {
        if (!reDownload && downloadManager.checkTaskExists(task)) continue;
        if (downloadManager.addTask(task, reDownload)) added.push(task);
      }

      if (added.length && latest.current.config.auto_open_download_list) {
        requestDownloadPage();
      }
      return added;
    };

    if (existingCount > 0) {
      return new Promise<T[]>((resolve) => {
        const confirmation = modal.confirm({
          className: 'desktop-modal desktop-confirm',
          width: 400,
          centered: true,
          closable: true,
          mask: { closable: true },
          icon: null,
          title: '重新下载已有课件？',
          content: newCount > 0
            ? `所选 ${tasks.length} 个课件中有 ${existingCount} 个已在下载列表中。可全部重新下载，或仅添加其余 ${newCount} 个新课件。`
            : tasks.length === 1 ? '所选课件已在下载列表中，是否重新下载？' : `所选 ${tasks.length} 个课件均已在下载列表中，是否重新下载？`,
          okText: '重新下载',
          cancelText: newCount > 0 ? '仅添加新课件' : '取消',
          focusable: { autoFocusButton: 'cancel' },
          cancelButtonProps: newCount > 0 ? {
            autoInsertSpace: false,
            onClick: () => {
              resolve(doAdd(false));
              confirmation.destroy();
            },
          } : { autoInsertSpace: false },
          onOk: () => { resolve(doAdd(true)); },
          // Ant Design calls onCancel before the secondary button’s onClick.
          // For mixed selections, afterClose handles dismissal without a choice.
          onCancel: newCount > 0 ? undefined : () => resolve([]),
          afterClose: () => resolve([]),
        });
      });
    } else {
      return doAdd(true);
    }
  };

  return addTasks;
}
