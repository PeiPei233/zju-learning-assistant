import React from 'react';
import { ExclamationCircleOutlined } from '@ant-design/icons';

/** Shared empty-state markup; error variant standardizes failure iconography, optional detail, and retry action. */
export default function EmptyState({ icon, children, detail, action, variant, className = '' }: {
  icon?: React.ReactNode;
  children: React.ReactNode;
  detail?: string | null;
  action?: React.ReactNode;
  variant?: 'error';
  className?: string;
}) {
  const isError = variant === 'error';
  const classes = [className, 'resource-empty', isError ? 'is-error' : ''].filter(Boolean).join(' ');
  return <div className={classes} role={isError ? 'alert' : undefined}>
    {icon ?? (isError ? <ExclamationCircleOutlined aria-hidden="true" /> : null)}
    <div className="resource-empty-copy">
      <p className={isError ? 'resource-empty-title' : undefined}>{children}</p>
      {detail && <p className="resource-empty-detail">{detail}</p>}
    </div>
    {action}
  </div>;
}
