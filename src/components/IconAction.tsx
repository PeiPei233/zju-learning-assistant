import React from 'react';
import ActionTooltip from './ActionTooltip';
import ActionButton from './ActionButton';

export default function IconAction({ label, children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <ActionTooltip title={label}>
    <ActionButton {...props} iconOnly aria-label={props['aria-label'] || label}>{children}</ActionButton>
  </ActionTooltip>;
}
