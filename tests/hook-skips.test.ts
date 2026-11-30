import { expect, test } from 'claude-code/testing'

// An organization's mod (sec-default) can send an event past the user tier, so still-mods' hooks on
// prompt.compose, classic.Stop and classic.SessionStart may never run; these tests raise nothing of
// those events and check the second road each feature takes.

const TOOL = 'mcp__still-mods__plan_progress'

test('the bar rules go out once as context when prompt.compose never ran', async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('tool.call', () => ({ result: {} }))

  const first: any = await $.tool.call({ tool: 'Bash', command: 'touch a' })
  expect(JSON.stringify(first)).toContain('# Progress bars')

  const second: any = await $.tool.call({ tool: 'Bash', command: 'touch b' })
  expect(JSON.stringify(second)).not.toContain('# Progress bars')
})

test('an open bar whose answer asks a question waits on the person when classic.Stop never ran', async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('clock.now', () => ({ value: 1_000 }))
  on('session.usage', () => ({ value: { context: null, rateLimits: [] } }))
  on('turn.complete', (_, e: any) => ({ text: e.answer }))
  // a bar entering needs_input plays the decision sound
  const played: string[] = []
  on('audio.play', (_, e: any) => {
    played.push(String(e.clip?.asset))
    return { value: undefined }
  })

  await $.tool.call({ tool: TOOL, id: 'fix', title: 'Fix', stages: [{ name: 'Work', steps: [{ title: 'Edit', status: 'active' }] }] } as any)
  expect(played.some(a => a.includes('decision'))).toBe(false)
  await $.turn.complete({ turnId: 't1', answer: 'Which file should I change?', reason: 'answer', durationMs: 10, isAborted: false } as any)

  expect(played.some(a => a.includes('decision'))).toBe(true)
})
