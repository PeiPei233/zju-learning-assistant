import { useId } from 'react';

export interface UpdateIndicatorState {
  stage: 'available' | 'downloading' | 'ready' | 'installing' | 'error';
  version?: string;
  canInstall: boolean;
  percent?: number;
  label: string;
}

const UP_ARROW = 'M10 14.2V6.1M6.6 9.3L10 5.9l3.4 3.4';

export default function UpdateIndicator({ state }: { state: UpdateIndicatorState }) {
  const maskId = useId();
  const { stage, percent } = state;
  let icon;
  switch (stage) {
    case 'available':
      icon = (
        <svg className="update-icon" viewBox="0 0 20 20" fill="none">
          <circle cx="10" cy="10" r="9.1" stroke="currentColor" strokeWidth="1.65" />
          <path d={UP_ARROW} stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
      break;
    case 'downloading':
      icon = (
        <svg className="update-icon update-progress-ring" viewBox="0 0 20 20" fill="none">
          <circle cx="10" cy="10" r="9.1" stroke="currentColor" strokeWidth="1.65" opacity=".22" />
          {percent === undefined ? (
            <circle className="update-spin-arc" cx="10" cy="10" r="9.1" stroke="currentColor" strokeWidth="1.65"
              strokeLinecap="round" pathLength="100" strokeDasharray="25 100" />
          ) : (
            <circle className="update-progress-arc" cx="10" cy="10" r="9.1" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round"
              pathLength="100" strokeDasharray="100" strokeDashoffset={100 - percent} transform="rotate(-90 10 10)" />
          )}
          <path d={UP_ARROW} stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
      break;
    case 'ready':
      icon = (
        <svg className="update-icon" viewBox="0 0 20 20" fill="none">
          <path d="M18.65 12.6A9.05 9.05 0 1 1 16.4 3.6L18.6 5.9" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M18.6 1.7v4.2h-4.2" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M6.6 10.5l2.3 2.3 4.5-4.7" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
      break;
    case 'installing':
      icon = (
        <svg className="update-icon" viewBox="0 0 20 20" fill="none">
          <circle cx="10" cy="10" r="9.1" stroke="currentColor" strokeWidth="1.65" opacity=".22" />
          <circle className="update-spin-arc" cx="10" cy="10" r="9.1" stroke="currentColor" strokeWidth="1.65"
            strokeLinecap="round" pathLength="100" strokeDasharray="25 100" />
        </svg>
      );
      break;
    case 'error':
      icon = (
        <svg className="update-icon" viewBox="0 0 20 20" fill="none">
          <defs>
            <mask id={maskId}>
              <rect x="-4" y="-4" width="28" height="28" fill="#fff" />
              <circle cx="16.8" cy="3.2" r="5.3" fill="#000" />
            </mask>
          </defs>
          <g mask={`url(#${maskId})`}>
            <circle cx="10" cy="10" r="9.1" stroke="currentColor" strokeWidth="1.65" />
            <path d={UP_ARROW} stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
          </g>
          <circle cx="16.8" cy="3.2" r="4.1" fill="var(--status-error)" />
          <path d="M16.8 1.35v2.15" stroke="var(--canvas)" strokeWidth="1.35" strokeLinecap="round" />
          <circle cx="16.8" cy="5.05" r="0.72" fill="var(--canvas)" />
        </svg>
      );
      break;
  }
  return <span className={`update-indicator update-indicator-${stage}`} aria-hidden="true">{icon}</span>;
}
