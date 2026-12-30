import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { DeviceIndicator } from '../../../src/studio/DeviceIndicator'
import { DeliveryStatus } from '../../../src/studio/TaskQueue'

it('distinguishes devices by shape and keeps identifiers out of the visible name', () => {
  for (const [device, offline, icon, label] of [
    ['mac', false, 'device-desktop', '本机'],
    ['pc', false, 'globe', '远端设备 · pc'],
    ['pc', true, 'cloud-offline', '协作对象不可用']
  ] as const) {
    const html = renderToStaticMarkup(<DeviceIndicator device={device} localDevice="mac" unavailable={offline} />)
    expect(html).toContain('octicon-' + icon)
    expect(html).toContain('aria-label="' + label + '"')
    expect(html).toContain('title="' + label + '"')
    expect(html.replace(/<[^>]+>/g, '')).toBe('')
  }
})

it('keeps ordinary submissions silent without hiding queue positions or delivery problems', () => {
  const render = (status: string, position?: number) =>
    renderToStaticMarkup(<DeliveryStatus status={status} position={position} />)
  for (const status of ['排队中', '提交中', '已提交', '']) expect(render(status)).toBe('')
  expect(render('排队中', 2)).toContain('第 2 位')
  expect(render('未确认')).toContain('追加未确认')
  expect(render('启动未确认')).toContain('启动未确认')
})
