import { Modal } from 'antd';
import WebVpnPanel from './WebVpnPanel';
import type { NetworkStatus } from '../model';

export interface WebVpnDialogProps {
  open: boolean;
  status: NetworkStatus | null;
  onClose: () => void;
  onStatusChange?: (status: NetworkStatus) => void;
  onConnected?: () => void;
  /** Shows a link to bypass WebVPN with an existing intranet connection (e.g. RVPN). */
  allowDirectOption?: boolean;
  directActive?: boolean;
  onDirectChange?: (direct: boolean) => void;
}

export default function WebVpnDialog({
  open,
  status,
  onClose,
  onStatusChange,
  onConnected,
  allowDirectOption = false,
  directActive = false,
  onDirectChange,
}: WebVpnDialogProps) {
  return <Modal
    className="desktop-modal webvpn-dialog"
    width={420}
    centered
    open={open}
    onCancel={onClose}
    title="WebVPN"
    footer={null}
    destroyOnHidden
  >
    {status
      ? <WebVpnPanel status={status} onStatusChange={onStatusChange} onConnected={onConnected} />
      : <p className="webvpn-note">正在读取网络状态…</p>}
    {allowDirectOption && onDirectChange && <div className="webvpn-dialog-footer">
      <button type="button" className="text-button" onClick={() => onDirectChange(!directActive)}>
        {directActive ? '恢复自动检测 / 使用 WebVPN' : '已通过其他方式接入内网？直接登录'}
      </button>
    </div>}
  </Modal>;
}
