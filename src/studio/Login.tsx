import {
  CheckIcon,
  CodeSquareIcon,
  LinkExternalIcon,
  DeviceDesktopIcon,
  SyncIcon
} from '@primer/octicons-react'
import type { Login, Action } from '../../electron/studio/types'
import logo from '../../build/icon.svg'
// The companion app mark stays outside the QR quiet zone, so even small
// mobile camera previews can identify the scanner without obscuring modules.
import maiChat from '../assets/maichat.png'

// Echo the approved six-blade mark in the illustration. Only the QR area
// changes during confirmation, so the controls don't jump as polling progresses.
function StudioArt() {
  return (
    <div className="studio-art" aria-hidden="true">
      <div className="wordmark">
        <img src={logo} width={40} alt="" />
        MaiStudio
      </div>
      <svg className="aperture" viewBox="0 0 400 480" preserveAspectRatio="xMidYMax slice">
        <defs>
          <linearGradient id="glass" x1=".18" y1=".03" x2=".72" y2="1">
            <stop stopColor="#fff" stopOpacity=".93" />
            <stop offset=".42" stopColor="#92c9ff" stopOpacity=".87" />
            <stop offset=".81" stopColor="#478dff" stopOpacity=".93" />
            <stop offset="1" stopColor="#2166fa" />
          </linearGradient>
          <linearGradient id="edge" x1=".76" y1="0" x2=".22" y2=".92">
            <stop stopColor="#fff" />
            <stop offset="1" stopColor="#fff" stopOpacity=".16" />
          </linearGradient>
          <path
            id="blade"
            d="M-73 -63 C-85 -152 -34 -241 36 -244 A246.64 246.64 0 0 1 218 -116
     C157 -161 77 -147 1 -98 C-25 -81 -47 -68 -73 -63Z"
          />
        </defs>
        <g
          transform="translate(184 432) rotate(-18) scale(1.05)"
          fill="url(#glass)"
          stroke="url(#edge)"
          strokeWidth="1"
        >
          {[0, 60, 120, 180, 240, 300].map((angle) => (
            <use key={angle} href="#blade" transform={'rotate(' + angle + ')'} />
          ))}
        </g>
      </svg>
    </div>
  )
}

type Props = { login: Login; deviceName: string; run: (a: Action) => Promise<string | undefined> }
export function LoginPage({ login, deviceName, run }: Props) {
  const scanned = login.status === 'scanned'
  const waiting = scanned || login.status === 'pending'
  const failure = {
    network: '无法连接登录服务，请检查网络',
    timeout: '登录请求超时，请重新扫码',
    authorization: '设备授权未通过，请重新扫码',
    rate: '登录请求过于频繁，请稍后再试',
    upgrade: '请更新 MaiChat 后重新扫码',
    serviceVersion: '账号服务尚未支持 MaiIM，请联系管理员更新服务',
    im: '设备 IM 授权暂不可用，请稍后重试',
    service: '登录服务请求失败，请稍后重试',
    invalid: '登录服务返回的数据无效，请重新扫码'
  }[login.reason ?? 'network']
  const hint = {
    offline: '登录服务尚未接入',
    pending: login.png ? (
      <>
        用 <b>MaiChat</b> 扫码
      </>
    ) : (
      '正在获取二维码'
    ),
    scanned: (
      <>
        请在 <b>MaiChat</b> 确认
      </>
    ),
    failed: login.httpStatus ? failure + '（' + login.httpStatus + '）' : failure,
    expired: '二维码已过期',
    sessionExpired: '工作站登录已过期，请重新扫码',
    signedOut: '工作站授权已失效，请重新扫码',
    recovering: '正在恢复工作站登录，网络恢复后会自动重试',
    denied: '已取消登录'
  }[login.status]
  return (
    <div className="signin">
      <StudioArt />
      <div className="loginPanel">
        <div className="qr-slot">
          {login.status === 'offline' ? (
            login.localAllowed ? (
              <button className="primary local" onClick={() => run({ type: 'local' })}>
                本地开发
              </button>
            ) : (
              <DeviceDesktopIcon size={32} />
            )
          ) : login.status === 'recovering' ? (
            <div className="confirmed">
              <i className="spinner" />
              <button className="outline" onClick={() => run({ type: 'logout' })}>退出登录</button>
            </div>
          ) : scanned ? (
            <div className="confirmed">
              <div className="success">
                <CheckIcon size={32} />
              </div>
              <strong className="code" aria-label="核对码">
                {login.code}
              </strong>
              <span className="row device">
                <DeviceDesktopIcon />
                {deviceName}
              </span>
            </div>
          ) : waiting ? (
            login.png ? (
              <div className="qr">
                <img src={login.png} alt="MaiChat 登录二维码" />
              </div>
            ) : (
              <i className="spinner" />
            )
          ) : (
            <button className="outline" onClick={() => run({ type: 'qr' })}>
              <SyncIcon />
              {login.status === 'failed' ? '重新连接' : '刷新二维码'}
            </button>
          )}
        </div>
        <p className="scanHint" aria-live="polite">
          {waiting && login.png && <img src={maiChat} alt="" width={24} height={24} />}
          <span>{hint}</span>
        </p>
      </div>
    </div>
  )
}

// Keep the same compact shell during both login steps. No workspace or
// composer is mounted while the account is still being resolved.
export function CodexLogin({
  phase,
  problem,
  run
}: {
  phase: import('../../electron/studio/types').CodexPhase
  problem?: string
  run: Props['run']
}) {
  const checking = phase === 'checking',
    waiting = phase === 'authorizing',
    lost = phase === 'disconnected'
  return (
    <div className="signin">
      <StudioArt />
      <div className="loginPanel auth-step">
        <div className="auth-mark" aria-hidden="true">
          {checking || waiting ? <i className="spinner" /> : <CodeSquareIcon size={30} />}
        </div>
        <h1 aria-live="polite">
          {checking
            ? '正在连接 Codex'
            : lost
              ? 'Codex 连接中断'
              : waiting
                ? '请在浏览器中登录'
                : '登录 Codex'}
        </h1>
        {problem && <p role="alert">{problem}</p>}
        {waiting ? (
          <button className="outline" onClick={() => run({ type: 'cancelModelLogin' })}>
            取消登录
          </button>
        ) : (
          !checking && (
            <button className="primary" onClick={() => run({ type: lost ? 'reconnect' : 'modelLogin' })}>
              {lost ? (
                '重新连接'
              ) : (
                <>
                  使用 ChatGPT 继续 <LinkExternalIcon size={15} />
                </>
              )}
            </button>
          )
        )}
        <button className="back" onClick={() => run({ type: 'logout' })}>
          返回 MaiStudio 登录
        </button>
      </div>
    </div>
  )
}
