import React, { useEffect, useRef, useState } from 'react';
import { Tooltip, type TooltipProps } from 'antd';

type InteractiveProps = {
  onPointerEnter?: React.PointerEventHandler;
  onPointerLeave?: React.PointerEventHandler;
  onPointerDown?: React.PointerEventHandler;
  onKeyUp?: React.KeyboardEventHandler;
  onBlur?: React.FocusEventHandler;
  onClick?: React.MouseEventHandler;
};

/** Tooltip that dismisses on activation and ignores non-keyboard focus restores (e.g. closing modals/menus). */
export default function ActionTooltip({ title, children, ...props }: Omit<TooltipProps, 'open' | 'onOpenChange'> & { children: React.ReactElement<InteractiveProps> }) {
  const [open, setOpen] = useState(false);
  const dismissed = useRef(false);
  const pointerInside = useRef(false);
  const dismiss = () => {
    dismissed.current = true;
    setOpen(false);
  };
  useEffect(() => {
    if (!title) setOpen(false);
  }, [title]);

  const childProps = children.props;
  const child = React.cloneElement(children, {
    onPointerEnter: (event: React.PointerEvent) => { pointerInside.current = true; dismissed.current = false; childProps.onPointerEnter?.(event); },
    onPointerLeave: (event: React.PointerEvent) => { pointerInside.current = false; childProps.onPointerLeave?.(event); },
    onPointerDown: (event: React.PointerEvent) => { dismiss(); childProps.onPointerDown?.(event); },
    onKeyUp: (event: React.KeyboardEvent) => { if (event.key === 'Tab' && title) { dismissed.current = false; setOpen(true); } childProps.onKeyUp?.(event); },
    onBlur: (event: React.FocusEvent) => { setOpen(false); childProps.onBlur?.(event); },
    onClick: (event: React.MouseEvent) => { dismiss(); childProps.onClick?.(event); },
  });

  return (
    <Tooltip {...props} title={title} open={!!title && open}
      onOpenChange={next => {
        if (!next) setOpen(false);
        else if (!dismissed.current && pointerInside.current) setOpen(true);
      }}>
      {child}
    </Tooltip>
  );
}
