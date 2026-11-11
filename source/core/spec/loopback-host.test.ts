import { assertEquals } from '@std/assert'
import { LoopbackHost } from './loopback-host.ts'

Deno.test('loopback hosts: names that only reach this machine', () => {
  const loopback = [
    'localhost',
    'app.localhost',
    'lvh.me',
    'Auth.Khatm.LVH.ME',
    '127.0.0.1',
    '[::1]',
  ]
  for (const host of loopback) assertEquals(LoopbackHost.Matches(host), true)
})

Deno.test('loopback hosts: public names and lookalikes are refused', () => {
  const public_ = [
    'example.com',
    'notlvh.me',
    'lvh.me.example.com',
    'localhost.example.com',
  ]
  for (const host of public_) assertEquals(LoopbackHost.Matches(host), false)
})
