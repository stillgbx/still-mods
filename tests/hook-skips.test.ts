import { expect, test } from 'claude-code/testing'

// An organization's mod (sec-default) can send an event past the user tier, so still-mods' hooks on
// prompt.compose, classic.Stop and classic.SessionStart may never run; these tests raise nothing of
// those events and check the second road each feature takes.

const TOOL = 'mcp__still-mods__plan_progress'
const RULES = '# Progress bars'

// $.tool.call's input type spans every tool of the build, past what the checker follows here
const call = ($: any, input: Record<string, unknown>): Promise<any> => $.tool.call(input)

test('the bar rules go out once as context when prompt.compose never ran', async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('tool.call', () => ({ result: {} }))

  expect(JSON.stringify(await call($, { tool: 'Bash', command: 'touch a' }))).toContain(RULES)
  expect(JSON.stringify(await call($, { tool: 'Bash', command: 'touch b' }))).not.toContain(RULES)
})

test('reading shell calls and failed edits are not counted as changes', async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('tool.call', (_, e: any) => (e.tool === 'Edit' ? { isError: true, result: 'refused' } : { result: {} }))

  // the rules ride on the first counted change, so none of these may carry them
  for (const command of [
    'cd /d/repo; sed -n 1,40p a.ts; grep -n foo b.ts | head -5',
    'T="x"; git -C /repo status --short && git log --oneline -3 2>&1',
    'find . -name "*.ts" | wc -l',
    'Get-ChildItem -Recurse | Select-String foo',
  ]) {
    expect(JSON.stringify(await call($, { tool: 'Bash', command }))).not.toContain(RULES)
  }
  expect(JSON.stringify(await call($, { tool: 'Edit', file_path: '/a.ts', old_string: 'a', new_string: 'b' }))).not.toContain(RULES)

  // an in-place sed is a change
  expect(JSON.stringify(await call($, { tool: 'Bash', command: 'sed -i s/a/b/ a.ts' }))).toContain(RULES)
})

for (const command of ['grep foo a > out.txt', 'git commit -m x', 'find . -delete', 'echo $(rm a)', 'npm install']) {
  test(`"${command}" counts as a change`, async ($, on) => {
    on('session.id', () => ({ value: 's1' }))
    on('tool.call', () => ({ result: {} }))

    expect(JSON.stringify(await call($, { tool: 'Bash', command }))).toContain(RULES)
  })
}

test('an open bar whose answer asks a question waits on the person when classic.Stop never ran', async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('clock.now', () => ({ value: 1_000 }))
  on('session.usage', () => ({ value: { context: null, rateLimits: [] } as any }))
  on('turn.complete', (_, e: any) => ({ text: e.answer }))
  // a bar entering needs_input plays the decision sound
  const played: string[] = []
  on('audio.play', (_, e: any) => {
    played.push(String(e.clip?.asset))
    return { value: undefined }
  })

  await call($, { tool: TOOL, id: 'fix', title: 'Fix', stages: [{ name: 'Work', steps: [{ title: 'Edit', status: 'active' }] }] })
  expect(played.some(a => a.includes('decision'))).toBe(false)
  await $.turn.complete({ turnId: 't1', answer: 'Which file should I change?', reason: 'answer', durationMs: 10, isAborted: false } as any)

  expect(played.some(a => a.includes('decision'))).toBe(true)
})
