import { useContext, type ReactNode } from 'react';
import ActionTooltip from './ActionTooltip';
import { PanelContext } from '../context/PanelContext';
import PanelIcon from './PanelIcon';

export default function PanelHeading({ children, className = '' }: { children: ReactNode; className?: string }) {
  const { collapsed, toggle } = useContext(PanelContext);
  return <div className={`panel-heading ${className}`}>
    {children}
    {collapsed && <ActionTooltip title="固定展开侧栏">
      <button className="panel-pin icon-button" aria-label="固定展开侧栏" onClick={toggle}><PanelIcon collapsed={false} /></button>
    </ActionTooltip>}
  </div>;
}
