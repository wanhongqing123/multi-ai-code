import { CloudOfflineIcon, DeviceDesktopIcon, GlobeIcon } from '@primer/octicons-react'

// Local queue entries have no device ID. In the picker and recipient chip,
// keep remote IDs available on hover and to readers for same-named sessions.
export function DeviceIndicator({ device, localDevice, unavailable }: {
  device?: string
  localDevice?: string
  unavailable?: boolean
}) {
  const remote = device && device !== localDevice
  const label = unavailable ? '协作对象不可用' : remote ? '远端设备 · ' + device : '本机'
  const Icon = unavailable ? CloudOfflineIcon : remote ? GlobeIcon : DeviceDesktopIcon
  const kind = unavailable ? 'offline' : remote ? 'remote' : 'local'
  return (
    <span className={'peer-device ' + kind} role="img" aria-label={label} title={label}>
      <Icon size={16} aria-hidden="true" />
    </span>
  )
}
