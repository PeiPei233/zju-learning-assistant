import type { ReactNode } from 'react';
import { useConfig } from '../context/ConfigContext';
import EmptyState from './EmptyState';
import FetchState from './FetchState';

export default function ConfigReadState({ icon: _icon }: { icon?: ReactNode }) {
  const { loadingConfig, loadError, refreshConfig } = useConfig();
  return loadingConfig ? <FetchState label="正在读取设置…" /> :
    <EmptyState variant="error" detail={loadError} action={<button type="button" className="text-button" onClick={refreshConfig}>重试读取设置</button>}>
      读取设置失败
    </EmptyState>;
}
