import { LoadingOutlined } from '@ant-design/icons';
import OverflowText from './OverflowText';

export default function FetchState({ label, inline = false }: { label: string; inline?: boolean }) {
  return <div className={`fetch-state ${inline ? 'fetch-state-inline' : ''}`} role="status" aria-live="polite">
    <LoadingOutlined spin aria-hidden="true" />{inline ? <OverflowText text={label} /> : <span>{label}</span>}
  </div>;
}
