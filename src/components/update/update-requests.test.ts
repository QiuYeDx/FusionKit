import { expect, it, vi } from 'vitest'
import type { AppUpdateState } from '@/app-update/contract'
import { UpdateRequests } from './update-requests'

const state = (phase: AppUpdateState['phase']): AppUpdateState => ({
  phase, installMode: 'in_app', currentVersion: '0.5.2', downloadSourceMode: 'auto', releaseUrl: 'https://example.test/releases',
})

it('keeps a push that finished a download before the start acknowledgement arrived', async () => {
  const requests = new UpdateRequests()
  const start = requests.request(async () => state('downloading'))
  requests.observe(state('downloaded'))
  expect(await start).toEqual({ kind: 'state', state: state('downloaded') })
})

it('keeps the final check result when only the checking event arrived before the response', async () => {
  const requests = new UpdateRequests()
  const check = requests.request(async () => state('available'))
  requests.observe(state('checking'))
  expect(await check).toEqual({ kind: 'state', state: state('available') })
})

it('does not let a late launch check or a disposed listener replace a manual result', async () => {
  const requests = new UpdateRequests()
  const launch = requests.request(async () => state('up_to_date'))
  const manual = requests.request(async () => state('available'))
  expect(await launch).toEqual({ kind: 'superseded' })
  expect(await manual).toEqual({ kind: 'state', state: state('available') })
  const stale = requests.request(() => Promise.reject(new Error('stale')))
  requests.invalidate()
  expect(await stale).toEqual({ kind: 'superseded' })
})

it('surfaces a lost acknowledgement and only reads state on recovery', async () => {
  const requests = new UpdateRequests()
  const install = vi.fn(() => Promise.reject(new Error('IPC unavailable')))
  expect(await requests.request(install)).toMatchObject({ kind: 'failure' })
  expect(await requests.request(async () => state('installing'))).toEqual({ kind: 'state', state: state('installing') })
  expect(install).toHaveBeenCalledOnce()
})
