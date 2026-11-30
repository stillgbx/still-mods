// Plan progress bars, from plan-progress by Kirill Serditov (https://github.com/zycck/claude-mods, MIT):
// see NOTICE. Combined into still-mods with options, translations and a few additions.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentRun, Plan, PlanStage, PlanState, PlanStep, StepStatus } from '../types'
import { stack } from './band'
import { palette, type PaletteName } from './palettes'
import { formatUsd, type Locale, resolveLocale, strings, systemLocale } from './i18n'

const TOOL = 'mcp__still-mods__plan_progress'
const plans = atom({ plugin: 'still-mods', key: 'plans' } as const, [])
const MAX_BARS = 5
// a space as wide as a digit, so '  0%' and '100%' take the same room
const FIGURE_SPACE = String.fromCharCode(0x2007)
const isOpen = atom({ plugin: 'still-mods', key: 'isOpen' } as const, true)
const tick = atom({ plugin: 'still-mods', key: 'tick' } as const, 0)
const STRIP_H = 18
const STRIP_GAP = 3
const MAX_STRIPS = 4 // past this, the finished ones fold into one "+N more" strip
const FOLD_MS = 5000 // finished strips stay this long, failed ones stay until the bar closes

// set from the palette option when the module registers
const STATE_COLOR: Record<PlanState, string> = { running: '#8B7CF6', needs_input: '#E09A1E', error: '#E5484D', done: '#30A46C' }
const STATE_GLYPH: Record<PlanState, string> = { running: '●', needs_input: '?', error: '!', done: '✓' }
const STATUSES: StepStatus[] = ['pending', 'active', 'done', 'error', 'skipped']
const TRACK_H = 22
const NARROW = 360

// how hard the module holds the model to its bars, the planEnforcement option:
// strict refuses a call and sends a turn back; soft refuses nothing but reminds early, again and
// again while no bar is open, and carries a forgotten bar over to the next prompt; off leaves the
// bars to the model
export type Enforcement = 'strict' | 'soft' | 'off'
let enforcement: Enforcement = 'soft'
// the labels' language: the language option, else read at session.start
let language = 'auto'
// the sound theme, the sounds option: a folder of sounds/, or off
export type SoundTheme = 'soft' | 'classic' | 'off'
let soundTheme: SoundTheme = 'soft'
let locale: Locale = 'en'
const L = () => strings(locale)

const RULES_BODY = `Tasks needing more than ~3 edits or commands get a bar via ${TOOL}: create it once with the full breakdown (2-10 stages with short steps, or kind "todo" for one flat list; titles of at most 4 words, in the user's language), then update it with short calls only: {id, next:true} when the active step is finished, or {id, done:[...], active:"..."}, {id, failed:"...", note}. Send state "needs_input" with a note before asking the user to decide. Never describe the bars to the user.`
const rules = () =>
  enforcement === 'off'
    ? `# Progress bars
Optional: for long multi-step tasks you may show a bar via ${TOOL}. ${RULES_BODY.slice(RULES_BODY.indexOf('create it once'))}`
    : `# Progress bars
${RULES_BODY}`

type Raw = Record<string, unknown>
const str = (v: unknown, max = 120) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const status = (v: unknown): StepStatus => (STATUSES.includes(v as StepStatus) ? (v as StepStatus) : 'pending')
const list = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : []) as Raw[]
const isFinished = (s: StepStatus) => s === 'done' || s === 'skipped'

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

// short updates: {next:true}, {done:[titles]}, {active:title}, {failed:title} against the stored plan
function applyOps(stages: PlanStage[], input: Raw): PlanStage[] {
  const next = stages.map(s => ({ ...s, steps: s.steps.map(st => ({ ...st })) }))
  const steps = next.flatMap(s => s.steps)
  const find = (title: string) => steps.find(st => same(st.title, title))
  if (input.next === true) {
    const at = steps.findIndex(st => st.status === 'active') >= 0 ? steps.findIndex(st => st.status === 'active') : steps.findIndex(st => !isFinished(st.status))
    const cur = steps[at]
    if (cur) cur.status = 'done'
    const following = steps.slice(at + 1).find(st => st.status === 'pending')
    if (following) following.status = 'active'
  }
  for (const t of Array.isArray(input.done) ? input.done : []) {
    const st = typeof t === 'string' ? find(t) : undefined
    if (st) st.status = 'done'
  }
  const active = typeof input.active === 'string' ? find(input.active) : undefined
  if (active) {
    const at = steps.indexOf(active)
    steps.forEach((st, i) => {
      if (st.status === 'active' && i !== at) st.status = i < at ? 'done' : 'pending'
    })
    active.status = 'active'
  }
  const failed = typeof input.failed === 'string' ? find(input.failed) : undefined
  if (failed) failed.status = 'error'

  return next
}

function normalize(input: Raw, prev: Plan | null, now: number, id: string): Plan {
  const isPartial = list(input.stages).length === 0 && prev !== null
  const stages: PlanStage[] = isPartial ? applyOps(prev.stages, input) : list(input.stages)
    .map(s => ({
      name: str(s.name, 80) || 'Stage',
      steps: list(s.steps).map(st => ({
        title: str(st.title) || 'Step',
        status: status(st.status),
        substeps: list(st.substeps).map(sub => ({ title: str(sub.title) || '…', status: status(sub.status) })),
      })),
    }))
    .filter(s => s.steps.length > 0) as PlanStage[]
  const title = str(input.title, 80) || prev?.title || 'Plan'
  const steps = stages.flatMap(s => s.steps)
  const isAllDone = steps.length > 0 && steps.every(s => isFinished(s.status))
  const asked = input.state as PlanState
  const failedNow = typeof input.failed === 'string'
  const state: PlanState = ['running', 'needs_input', 'error', 'done'].includes(asked) ? asked : isAllDone ? 'done' : failedNow ? 'error' : 'running'

  return {
    id,
    title,
    kind: input.kind === 'todo' || (isPartial && prev?.kind === 'todo') ? 'todo' : 'plan',
    stages,
    state,
    note: str(input.note, 160) || null,
    startedAt: prev && prev.title === title ? prev.startedAt : now,
  }
}

const clean = (s: string) =>
  s
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]/g, '')
    .replace(/^\s*(\d+[.)]|[-*+]|\[[ xX]\])\s+/, '')
    .replace(/^(\d+[.)]|\[[ xX]\])\s+/, '')
    .trim()

function parsePlan(markdown: string, now: number): Plan | null {
  let title = ''
  const headed: PlanStage[] = []
  const items: { depth: number; text: string }[] = []
  for (const line of markdown.split(/\r?\n/)) {
    const h = line.match(/^(#{1,4})\s+(.*)$/)
    if (h) {
      const text = clean(h[2] ?? '')
      if (h[1] === '#' && !title) title = text
      else headed.push({ name: text, steps: [] })
      continue
    }
    const li = line.match(/^(\s*)(\d+[.)]|[-*+])\s+(.*)$/)
    if (!li) continue
    const depth = Math.floor((li[1] ?? '').replace(/\t/g, '  ').length / 2)
    const text = clean(li[3] ?? '').slice(0, 120)
    if (!text) continue
    items.push({ depth, text })
    const stage = headed[headed.length - 1]
    if (!stage) continue
    const step = stage.steps[stage.steps.length - 1]
    if (depth === 0 || !step) stage.steps.push({ title: text, status: 'pending', substeps: [] })
    else step.substeps.push({ title: text, status: 'pending' })
  }
  let stages = headed.filter(s => s.steps.length > 0)
  if (stages.length === 0) {
    if (items.some(i => i.depth > 0)) {
      for (const item of items) {
        const stage = stages[stages.length - 1]
        if (item.depth === 0 || !stage) stages.push({ name: item.text, steps: [] })
        else stage.steps.push({ title: item.text, status: 'pending', substeps: [] })
      }
      stages = stages.map(s => (s.steps.length ? s : { ...s, steps: [{ title: s.name, status: 'pending', substeps: [] }] }))
    } else if (items.length > 0) {
      stages = [{ name: 'Tasks', steps: items.map(i => ({ title: i.text, status: 'pending' as StepStatus, substeps: [] })) }]
    }
  }
  if (stages.length === 0) return null
  const first = stages[0]?.steps[0]
  if (first) first.status = 'active'

  return { id: 'plan', title: title || 'Plan', kind: stages.length === 1 ? 'todo' : 'plan', stages, state: 'running', note: null, startedAt: now }
}

function st(title: string, s: StepStatus): PlanStep {
  return { title, status: s, substeps: [] }
}

// sample bars for /still-mods-progress-demo, one picked at random each time and added to the others
const tr = (en: string, fr: string) => (locale === 'fr' ? fr : en)

const DEMOS: ((now: number) => Omit<Plan, 'id'>)[] = [
  // several stages, mid-way
  now => ({
    title: tr('Orders module', 'Module commandes'),
    kind: 'plan',
    state: 'running',
    note: null,
    startedAt: now - 260_000,
    stages: [
      { name: tr('Analysis', 'Analyse'), steps: [st(tr('Read modules', 'Lire les modules'), 'done'), st(tr('Find dependencies', 'Dépendances'), 'done'), st(tr('List changes', 'Lister les changements'), 'done')] },
      {
        name: tr('DB migration', 'Migration BDD'),
        steps: [st(tr('Table schema', 'Schéma des tables'), 'done'), st(tr('Create migration', 'Créer la migration'), 'done'), st(tr('Move data', 'Migrer les données'), 'active'), st(tr('Indexes', 'Index'), 'pending')],
      },
      { name: 'API', steps: [st('Endpoints', 'pending'), st('Validation', 'pending'), st(tr('Access rules', "Règles d'accès"), 'pending')] },
      { name: tr('Interface', 'Interface'), steps: [st(tr('List page', 'Page liste'), 'pending'), st(tr('Order card', 'Fiche commande'), 'pending'), st(tr('Filters', 'Filtres'), 'pending')] },
      { name: tr('Verify', 'Vérification'), steps: [st('Tests', 'pending'), st('Build', 'pending')] },
    ],
  }),
  // a flat todo list, just started
  now => ({
    title: tr('Fix login bugs', 'Bugs de connexion'),
    kind: 'todo',
    state: 'running',
    note: null,
    startedAt: now - 45_000,
    stages: [
      {
        name: tr('Tasks', 'Tâches'),
        steps: [
          st(tr('Reproduce the timeout', 'Reproduire le timeout'), 'done'),
          st(tr('Refresh the token', 'Rafraîchir le jeton'), 'active'),
          st(tr('Remember me', 'Se souvenir de moi'), 'pending'),
          st(tr('Error messages', "Messages d'erreur"), 'pending'),
          st(tr('Regression tests', 'Tests de non-régression'), 'pending'),
        ],
      },
    ],
  }),
  // waiting for a decision
  now => ({
    title: tr('Payment provider', 'Prestataire de paiement'),
    kind: 'plan',
    state: 'needs_input',
    note: tr('Stripe or Adyen?', 'Stripe ou Adyen ?'),
    startedAt: now - 520_000,
    stages: [
      { name: tr('Compare', 'Comparer'), steps: [st(tr('Fees', 'Frais'), 'done'), st(tr('Countries', 'Pays'), 'done'), st(tr('Pick one', 'Choisir'), 'active')] },
      { name: tr('Integrate', 'Intégrer'), steps: [st('SDK', 'pending'), st('Webhooks', 'pending')] },
      { name: tr('Ship', 'Livrer'), steps: [st(tr('Sandbox tests', 'Tests sandbox'), 'pending'), st(tr('Go live', 'Mise en prod'), 'pending')] },
    ],
  }),
  // stopped on a failure
  now => ({
    title: tr('Release 2.4', 'Version 2.4'),
    kind: 'plan',
    state: 'error',
    note: tr('Build failed on Windows', 'Build en échec sous Windows'),
    startedAt: now - 900_000,
    stages: [
      { name: tr('Prepare', 'Préparer'), steps: [st('Changelog', 'done'), st(tr('Bump version', 'Version'), 'done')] },
      { name: 'Build', steps: [st('Linux', 'done'), st('macOS', 'done'), st('Windows', 'error')] },
      { name: tr('Publish', 'Publier'), steps: [st(tr('Upload', 'Envoi'), 'pending'), st(tr('Announce', 'Annonce'), 'pending')] },
    ],
  }),
  // finished
  now => ({
    title: tr('Docs refresh', 'Mise à jour de la doc'),
    kind: 'todo',
    state: 'done',
    note: null,
    startedAt: now - 1_800_000,
    stages: [{ name: tr('Tasks', 'Tâches'), steps: [st('README', 'done'), st(tr('API reference', 'Référence API'), 'done'), st(tr('Examples', 'Exemples'), 'done')] }],
  }),
]

// a template not on screen yet when one is left, under an id of its own so it adds a bar
// what each sample has cost so far, in US dollars, in the order of DEMOS
const DEMO_SPENT = [1.27, 0.18, 0.46, 2.35, 0.62]

// a template not on screen yet when one is left, under an id of its own so it adds a bar; its cost
// is made up: a start that far back in the session's ledger, or the whole for a finished one
function demoPlan(now: number, shown: Plan[], usd: number | null): Plan {
  const titles = new Set(shown.map(p => p.title))
  const made = DEMOS.map((make, i) => ({ plan: make(now), spent: DEMO_SPENT[i] ?? 0.5 }))
  const fresh = made.filter(d => !titles.has(d.plan.title))
  const pool = fresh.length > 0 ? fresh : made
  const pick = pool[Math.floor(Math.random() * pool.length)] ?? made[0]!
  const isDone = pick.plan.state === 'done'
  return {
    ...pick.plan,
    id: `demo-${now.toString(36)}`,
    costStart: usd == null ? null : usd - pick.spent,
    cost: isDone ? pick.spent : null,
  }
}

// ---------- drawing ----------

type Where = { pos: number; total: number; stage: number; step: number; stageSize: number }

function where(p: Plan): Where {
  const steps = p.stages.flatMap((s, i) => s.steps.map((step, j) => ({ i, j, step })))
  const at = steps.findIndex(x => !isFinished(x.step.status))
  const pos = p.state === 'done' || at < 0 ? steps.length : at
  const cur = steps[Math.min(pos, steps.length - 1)]
  const stage = cur?.i ?? 0

  return { pos, total: steps.length, stage, step: pos >= steps.length ? (p.stages[stage]?.steps.length ?? 0) : (cur?.j ?? 0) + 1, stageSize: p.stages[stage]?.steps.length ?? 0 }
}

// the step at work: the active one, else the first not finished
function currentStep(p: Plan): PlanStep | undefined {
  const steps = p.stages.flatMap(s => s.steps)
  return steps.find(st => st.status === 'active') ?? steps.find(st => !isFinished(st.status))
}

// the knob's text colour on a fill: white, or near black on a fill too light for it
function inkOn(fill: string) {
  const [r, g, b] = hex(fill).map(v => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  })
  const lum = 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0)
  // white while it keeps 3:1 (WCAG's floor for bold text), as on the default colours; dark past that
  return 1.05 / (lum + 0.05) >= 3 ? '#fff' : '#1c1b22'
}

const hex = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16))
const mix = (a: number[], b: number[], m: number) => a.map((v, i) => Math.round(v + ((b[i] ?? 0) - v) * m))
const rgb = (c: number[]) => `rgb(${c.join(',')})`
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)
const hash = (a: number, b: number, k: number) => {
  const x = Math.sin(a * 127.1 + b * 311.7 + k * 74.7) * 43758.5453
  return x - Math.floor(x)
}
const textWidth = (s: string, px = 6.7) => [...s].reduce((w, ch) => w + (/[　-鿿]/.test(ch) ? 12 : /[ilI.,:;'|!]/.test(ch) ? 3.4 : /[mwMWШЩЖМ]/.test(ch) ? 9.5 : px), 0)

const ICON_PATH: Partial<Record<PlanState, string>> = {
  needs_input: 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01',
  error: 'M18 6 6 18M6 6l12 12',
  done: 'M20 6 9 17l-5-5',
}

// last drawn head position per plan, so a redraw glides from where the bar was
const lastHead = new Map<string, number>()

function trackSvg(p: Plan, W: number): string {
  const H = TRACK_H
  const w = where(p)
  const done = p.state === 'done'
  // the fill is exactly the finished share: a fresh plan starts empty
  const frac = done ? 1 : Math.min(1, w.pos / Math.max(1, w.total))
  const fx = frac * W
  const key = p.id
  const from = lastHead.get(key) ?? fx
  lastHead.set(key, fx)

  const acc = hex(STATE_COLOR[p.state])
  const light = mix(acc, [255, 255, 255], 0.32)
  const grey = [132, 130, 138]
  const ease = 'calcMode="spline" keyTimes="0;1" keySplines=".2 .8 .2 1"'
  const glide = Math.abs(from - fx) > 0.5

  const bounds: number[] = []
  let acc2 = 0
  p.stages.forEach((s, i) => {
    acc2 += s.steps.length
    if (i < p.stages.length - 1) bounds.push((acc2 / w.total) * W)
  })

  // pixels: 3px grid, 7 rows, denser and closer to the state colour towards the head
  const buckets = [0, 1, 2, 3, 4].map(b => {
    const m = b / 4
    const dense = done ? 0.8 : 0.22 + 0.78 * Math.pow(m, 1.5)
    return { color: rgb(done ? light : mix(grey, light, m)), opacity: (0.35 + 0.65 * dense).toFixed(2) }
  })
  let px = ''
  for (let col = 0; col * 3 < fx; col++) {
    const x = col * 3
    const u = Math.min(1, (x + 1.5) / fx)
    const dense = done ? 0.8 : 0.22 + 0.78 * Math.pow(u, 1.5)
    const bucket = done ? 4 : Math.min(4, Math.floor(Math.min(1, Math.pow(u, 0.9) * 1.1) * 4.99))
    for (let r = 0; r < 7; r++) {
      if (hash(col, r, 1) > dense + 0.1) continue
      px += `<rect x="${x}" y="${1 + r * 3}" class="b${bucket} t${Math.floor(hash(col, r, 2) * 4)}"/>`
    }
  }

  let marks = ''
  let k = 0
  p.stages.forEach((s, i) => {
    s.steps.forEach((_, j) => {
      if (k > 0) {
        const x = (k / w.total) * W
        const isStage = j === 0
        // stage boundaries are full-height lines, steps are short ticks; bright once passed
        const passed = x < fx - 1
        const h = isStage ? H : 8
        const fill = passed ? rgb(mix(light, [255, 255, 255], 0.45)) : '#8A8984'
        const opacity = passed ? (isStage ? 0.95 : 0.6) : isStage ? 0.7 : 0.45
        marks += `<rect x="${(x - (isStage ? 1 : 0.75)).toFixed(1)}" y="${(H - h) / 2}" width="${isStage ? 2 : 1.5}" height="${h}" rx=".75" fill="${fill}" opacity="${opacity}"/>`
      }
      k++
    })
    void i
  })

  // knob: a pill with stage and count, or a round dot with the stage number when narrow
  const isNarrow = W < NARROW
  const color = STATE_COLOR[p.state]
  // the knob's text and icon: white on a dark fill, near black on a light one (pastel palettes)
  const ink = inkOn(color)
  const icon = ICON_PATH[p.state]
  const single = p.stages.length === 1
  const number = single ? Math.min(w.total, w.pos + 1) : w.stage + 1
  let knob = ''
  let kw = H
  if (isNarrow) {
    const label = done ? '' : String(number)
    knob = `<circle cx="0" cy="${H / 2}" r="${H / 2}" fill="${color}"/>${
      done ? `<path d="${ICON_PATH.done}" transform="translate(-6 5) scale(.5)" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>` : `<text x="0" y="${H / 2 + 4.2}" text-anchor="middle" class="kt">${label}</text>`
    }`
  } else {
    // one stage (a todo list): the step at work names the knob; several: the stage at work
    const name = done ? L().done : single ? (currentStep(p)?.title ?? p.stages[0]?.name ?? L().tasks) : (p.stages[w.stage]?.name ?? '')
    const agents = p.agents ?? []
    const base = p.id === AGENTS ? `${w.pos}/${w.total}` : done ? `${w.total}/${w.total}` : single ? `${number}/${w.total}` : `${w.step}/${w.stageSize}`
    const agentCount = agents.length > 0 && p.id !== AGENTS ? ` · ${agents.filter(a => a.state === 'done').length}/${agents.length} agents` : ''
    const count = base + agentCount
    const iconW = icon ? 16 : 0
    const countW = textWidth(count, 6.5)
    const maxW = Math.max(80, W * 0.55)
    let shown = name
    while (shown.length > 3 && 20 + iconW + textWidth(shown) + 6 + countW > maxW) shown = shown.slice(0, -1)
    if (shown !== name) shown = shown.trimEnd() + '…'
    kw = Math.round(20 + iconW + textWidth(shown) + 6 + countW)
    const left = -kw / 2 + 10
    knob = `<rect x="${-kw / 2}" y="0" width="${kw}" height="${H}" rx="${H / 2}" fill="${color}"/>`
    if (icon) knob += `<path d="${icon}" transform="translate(${left} 5) scale(.5)" fill="none" stroke="${ink}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>`
    knob += `<text x="${left + iconW}" y="${H / 2 + 4.2}" class="kt">${esc(shown)}<tspan class="kc" dx="6">${count}</tspan></text>`
  }
  const clampX = (x: number) => Math.max(kw / 2, Math.min(W - kw / 2, x))
  const kx = clampX(fx)
  const kFrom = clampX(from)

  const style = `<style>
.b0{fill:${buckets[0]?.color};fill-opacity:${buckets[0]?.opacity}}.b1{fill:${buckets[1]?.color};fill-opacity:${buckets[1]?.opacity}}
.b2{fill:${buckets[2]?.color};fill-opacity:${buckets[2]?.opacity}}.b3{fill:${buckets[3]?.color};fill-opacity:${buckets[3]?.opacity}}
.b4{fill:${buckets[4]?.color};fill-opacity:${buckets[4]?.opacity}}
rect[class]{width:2px;height:2px}
.t0,.t1,.t2,.t3{animation:tw ${done ? 3.2 : 2.2}s ease-in-out infinite}
.t1{animation-duration:${done ? 3.8 : 2.8}s;animation-delay:-.7s}.t2{animation-duration:${done ? 4.4 : 1.9}s;animation-delay:-1.3s}.t3{animation-duration:${done ? 3.5 : 3.3}s;animation-delay:-.4s}
@keyframes tw{0%,100%{opacity:1}50%{opacity:${done ? 0.8 : 0.45}}}
.kt{font:500 12px 'Anthropic Sans',ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;fill:${ink}}
.kc{font-weight:400;fill-opacity:.75}
@media (prefers-reduced-motion:reduce){.t0,.t1,.t2,.t3{animation:none}}
</style>`
  const glideFill = glide ? `<animate attributeName="width" from="${from.toFixed(1)}" to="${fx.toFixed(1)}" dur=".45s" ${ease} fill="freeze"/>` : ''
  const glideKnob = glide ? `<animateTransform attributeName="transform" type="translate" from="${kFrom.toFixed(1)} 0" to="${kx.toFixed(1)} 0" dur=".45s" ${ease} fill="freeze"/>` : ''

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${style}
<defs><clipPath id="pill"><rect width="${W}" height="${H}" rx="${H / 2}"/></clipPath><clipPath id="fill"><rect width="${fx.toFixed(1)}" height="${H}">${glideFill}</rect></clipPath>
<linearGradient id="base" x1="0" x2="${fx.toFixed(1)}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${rgb(acc)}" stop-opacity="${done ? 0.3 : 0.05}"/><stop offset="1" stop-color="${rgb(acc)}" stop-opacity=".33"/></linearGradient></defs>
<g clip-path="url(#pill)"><rect width="${W}" height="${H}" fill="#808080" fill-opacity=".16"/>
<g clip-path="url(#fill)"><rect width="${fx.toFixed(1)}" height="${H}" fill="url(#base)"/>${px}</g>${marks}</g>
<g transform="translate(${kx.toFixed(1)} 0)">${glideKnob}${knob}</g></svg>`
}

const AGENT_COLOR: Record<AgentRun['state'], string> = {
  running: STATE_COLOR.running,
  waiting: STATE_COLOR.needs_input,
  done: STATE_COLOR.done,
  error: STATE_COLOR.error,
}

function applyPalette(name: PaletteName | undefined) {
  const p = palette(name)
  Object.assign(STATE_COLOR, { running: p.running, needs_input: p.waiting, error: p.error, done: p.done })
  Object.assign(AGENT_COLOR, { running: p.running, waiting: p.waiting, error: p.error, done: p.done })
}

const elapsed = (ms: number) => {
  const sec = Math.max(0, Math.round(ms / 1000))
  return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`
}

// which strips show: all of a small batch; in a big one the unfinished first, the rest folded into one line
function visibleAgents(p: Plan, now: number): { shown: AgentRun[]; hidden: AgentRun[] } | null {
  const list = p.agents ?? []
  if (list.length === 0) return null
  const hasError = list.some(a => a.state === 'error')
  if (p.agentsDoneAt && now - p.agentsDoneAt > FOLD_MS && !hasError) return null
  if (list.length <= MAX_STRIPS) return { shown: list, hidden: [] }
  const keep = new Set(list.filter(a => a.state !== 'done').slice(0, MAX_STRIPS - 1).map(a => a.id))
  for (const a of [...list].reverse()) {
    if (keep.size >= MAX_STRIPS - 1) break
    keep.add(a.id)
  }
  return { shown: list.filter(a => keep.has(a.id)), hidden: list.filter(a => !keep.has(a.id)) }
}

// what each strip showed last time it was drawn, so a change morphs from the old status instead of jumping
const lastStrip = new Map<string, { tool: string; color: string }>()
const MORPH = '.2s'

const stripsHeight = (n: number) => n * STRIP_H + (n - 1) * STRIP_GAP

// one tinted strip per agent: state colour, name, what it does now and for how long; not a progress bar
function stripsSvg(v: { shown: AgentRun[]; hidden: AgentRun[] }, W: number, now: number): string {
  const isNarrow = W < NARROW
  const rows: string[] = []
  v.shown.forEach((a, i) => {
    const c = AGENT_COLOR[a.state]
    const y = i * (STRIP_H + STRIP_GAP)
    const indent = a.depth > 0 ? 12 : 0
    let px = ''
    if (a.state === 'running') {
      for (let col = 0; col * 3 < W; col++) {
        for (let r = 0; r < 4; r++) {
          if (hash(col + i * 41, r, 5) > 0.2) continue
          px += `<rect x="${col * 3}" y="${y + 3 + r * 3.6}" class="t${Math.floor(hash(col, r, 6) * 4)}" fill="${c}" fill-opacity=".32"/>`
        }
      }
    }
    const nameRoom = isNarrow ? W - 30 - indent : W * 0.5
    let name = (a.depth > 0 ? '↳ ' : '') + a.title
    while (name.length > 4 && textWidth(name, 6.2) > nameRoom) name = name.slice(0, -1)
    if (name !== (a.depth > 0 ? '↳ ' : '') + a.title) name = name.trimEnd() + '…'
    const nameX = 19 + indent
    const toolX = nameX + textWidth(name, 6.2) + 8
    const time = elapsed((a.endedAt ?? now) - a.startedAt)
    // a status change: the old word blurs out while the new one blurs in, and the tint flows to the new colour
    const was = lastStrip.get(a.id)
    lastStrip.set(a.id, { tool: a.tool, color: c })
    const isToolChanged = was !== undefined && was.tool !== a.tool
    const flow = (attr: string) => (was && was.color !== c ? `<animate attributeName="${attr}" from="${was.color}" to="${c}" dur="${MORPH}" fill="freeze"/>` : '')
    const tool = isNarrow
      ? ''
      : (isToolChanged ? `<text x="${toolX}" y="${y + 12.5}" class="sn mo" style="fill:${was.color}">${esc(was.tool)}</text>` : '') +
        `<text x="${toolX}" y="${y + 12.5}" class="sn${isToolChanged ? ' mi' : ''}" style="fill:${c}">${esc(a.tool)}</text>` +
        `<text x="${W - 9}" y="${y + 12.5}" text-anchor="end" class="sn st">${time}</text>`
    rows.push(
      `<rect x="0" y="${y}" width="${W}" height="${STRIP_H}" rx="${STRIP_H / 2}" fill="${c}" fill-opacity=".15">${flow('fill')}</rect>${px}` +
        `<circle cx="${10 + indent}" cy="${y + STRIP_H / 2}" r="3" fill="${c}"${a.state === 'running' ? ' class="sd"' : ''}>${flow('fill')}</circle>` +
        `<text x="${nameX}" y="${y + 12.5}" class="sn">${esc(name)}</text>` +
        tool,
    )
  })
  if (v.hidden.length > 0) {
    const y = v.shown.length * (STRIP_H + STRIP_GAP)
    const doneCount = v.hidden.filter(a => a.state === 'done').length
    rows.push(
      `<rect x="0" y="${y}" width="${W}" height="${STRIP_H}" rx="${STRIP_H / 2}" fill="#808080" fill-opacity=".14"/>` +
        `<text x="10" y="${y + 12.5}" class="sn st">${esc(L().moreAgents(v.hidden.length))} · ${esc(L().nDone(doneCount))}</text>`,
    )
  }
  return `<style>.sn{font:400 11.5px 'Anthropic Sans',ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;fill:#F0EEFC}.st{fill-opacity:.65}
.sd{animation:sp 1.1s ease-in-out infinite}@keyframes sp{50%{opacity:.3}}
.mi{animation:mi ${MORPH} ease-out both}@keyframes mi{from{opacity:0;filter:blur(3px)}}
.mo{animation:mo ${MORPH} ease-in both}@keyframes mo{to{opacity:0;filter:blur(3px)}}
@media (prefers-reduced-motion:reduce){.sd,.mi,.mo{animation:none}.mo{opacity:0}}</style>${rows.join('')}`
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

// ---------- engine glue ----------

// the engine's player first (afplay on macOS); PowerShell where it cannot play
function play($: EngineInterface, name: 'decision' | 'error' | 'done') {
  if (soundTheme === 'off') return
  const file = `${$.plugin.root}/sounds/${soundTheme}/${name}.wav`.replace(/\//g, '\\')
  void $.audio.play({ asset: `sounds/${soundTheme}/${name}.wav` }).catch(() =>
    $.process
      .run(['powershell', '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `(New-Object Media.SoundPlayer '${file}').PlaySync()`], { timeoutMs: 5000 })
      .catch(() => undefined),
  )
}

// the agents bar is the mod's own; the model never owes it an update
const AGENTS = 'agents:auto' // slug() never yields ':', so no model id can take it
const isOpenPlan = (p: Plan) => p.id !== AGENTS && p.state === 'running' && !p.stages.flatMap(s => s.steps).every(s => isFinished(s.status))

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'plan'

// adds or replaces one bar by id; keeps at most MAX_BARS, dropping finished ones first
// computed inside update() from the latest list, so concurrent writers (parallel agents) do not drop each other
function placeBar(list: readonly Plan[], next: Plan): Plan[] {
  const prev = list.find(p => p.id === next.id)
  // an update keeps its row; a new bar goes to the bottom
  const rest = prev ? list.map(p => (p.id === next.id ? next : p)) : [...list, next]
  while (rest.length > MAX_BARS) {
    const doneAt = rest.findIndex(p => p.state === 'done')
    rest.splice(doneAt >= 0 ? doneAt : 0, 1)
  }
  return rest
}

function chime($: EngineInterface, prev: PlanState | undefined, next: PlanState) {
  if (next === prev) return
  if (next === 'needs_input') play($, 'decision')
  if (next === 'error') play($, 'error')
  if (next === 'done') play($, 'done')
}

async function putPlan($: EngineInterface, next: Plan) {
  let prev: Plan | undefined
  const usd = await sessionUsd($)
  await update($, plans, list => {
    prev = list.find(p => p.id === next.id)
    // the cost runs from the bar's opening; it is fixed when the bar first turns done
    const costStart = prev ? (prev.costStart ?? null) : (next.costStart ?? usd)
    const isDoneNow = next.state === 'done' && prev?.state !== 'done'
    const cost = next.cost ?? (isDoneNow && costStart != null && usd != null ? usd - costStart : (prev?.cost ?? null))
    return placeBar(list, { ...next, costStart, cost: next.state === 'done' ? cost : null })
  })
  chime($, prev?.state, next.state)
  if (!prev) await update($, isOpen, () => true)
}

// an amount as two lines, the figure and then its currency: "2,53 $" or "$2.53" -> ["2,53", "$"]
function splitCurrency(amount: string) {
  if (!amount) return []
  const figure = amount.replace(/\s*\$\s*/, '')
  return [figure, '$']
}

// a bar's cost: fixed once it is done, else the session's cost since it opened; null under half a cent
function spentOn(p: Plan, usdNow: number | null) {
  const spent = p.state === 'done' ? p.cost : p.costStart != null && usdNow != null ? usdNow - p.costStart : null
  return spent != null && spent >= 0.005 ? spent : null
}

// what the session has cost so far in US dollars, or null where the host keeps no ledger
async function sessionUsd($: EngineInterface) {
  const usage = await $.session.usage()
  return typeof usage.cost?.usd === 'number' ? usage.cost.usd : null
}

// ---------- agents: drawn from engine events alone, no model calls ----------
// each subagent lives on a bar as one state strip: the open task bar it was started under,
// the bar of its parent agent, or the mod's own "Agents" bar when no task is open.
// Module maps: a reload forgets running agents, whose strips then stay until the bar is closed.
const agentHome = new Map<string, string>() // agentId -> bar id
const toolUses = new Map<string, string>() // tool_use_id -> agentId, to find who waits on a permission
const waiting = new Set<string>()
let foldUntil = 0 // keep ticking until finished strips have folded

// the mod's own bar mirrors its agents as steps, finished first, so percent and count read done/total
function syncAuto(p: Plan, now: number): Plan {
  const agents = p.agents ?? []
  const isOver = agents.length > 0 && agents.every(a => a.state === 'done' || a.state === 'error')
  const agentsDoneAt = isOver ? (p.agentsDoneAt ?? now) : null
  if (p.id !== AGENTS) return { ...p, agentsDoneAt }
  const rank = (a: AgentRun) => (a.state === 'done' ? 0 : a.state === 'error' ? 1 : 2)
  const steps: PlanStep[] = [...agents]
    .sort((a, b) => rank(a) - rank(b))
    .map(a => ({ title: a.title, status: a.state === 'done' ? 'done' : a.state === 'error' ? 'error' : 'active', substeps: [] }))
  const state: PlanState = isOver
    ? agents.some(a => a.state === 'error') ? 'error' : 'done'
    : agents.some(a => a.state === 'waiting') ? 'needs_input' : 'running'
  return { ...p, agentsDoneAt, stages: [{ name: 'Agents', steps }], state }
}

function addRun(p: Plan, run: AgentRun, parentId: string | undefined, now: number): Plan {
  // a batch that has finished makes room for the next one
  const list = p.agentsDoneAt ? [] : [...(p.agents ?? [])]
  let at = list.length
  const parentAt = parentId ? list.findIndex(a => a.id === parentId) : -1
  if (parentAt >= 0) {
    at = parentAt + 1
    while (at < list.length && (list[at]?.depth ?? 0) > 0) at++
  }
  list.splice(at, 0, run)
  return syncAuto({ ...p, agents: list, agentsDoneAt: null }, now)
}

// changes one agent's strip inside the latest list; sounds follow the bar's state
async function editAgent($: EngineInterface, agentId: string, change: (a: AgentRun) => AgentRun) {
  const home = agentHome.get(agentId)
  if (!home) return
  const now = await $.clock.now()
  let before: PlanState | undefined
  let after: PlanState | undefined
  let isFolding = false
  await update($, plans, list =>
    list.map(p => {
      if (p.id !== home || !p.agents?.some(a => a.id === agentId)) return p
      before = p.state
      const next = syncAuto({ ...p, agents: p.agents.map(a => (a.id === agentId ? change(a) : a)) }, now)
      after = next.state
      isFolding = !p.agentsDoneAt && next.agentsDoneAt !== null
      return next
    }),
  )
  if (isFolding) foldUntil = now + FOLD_MS + 1500
  if (before !== undefined && after !== undefined) chime($, before, after)
}

async function dropPlan($: EngineInterface, id: string) {
  lastHead.delete(id)
  for (const p of await read($, plans)) if (p.id === id) for (const a of p.agents ?? []) lastStrip.delete(a.id)
  await update($, plans, list => list.filter(p => p.id !== id))
}

const STEP_SCHEMA = {
  type: 'object',
  required: ['title', 'status'],
  properties: {
    title: { type: 'string' },
    status: { enum: STATUSES },
    substeps: {
      type: 'array',
      items: { type: 'object', required: ['title', 'status'], properties: { title: { type: 'string' }, status: { enum: STATUSES } } },
    },
  },
}

// only calls that change something count as work for the enforcement below; reading and searching are free
const WORK_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell'])
// commands that only read; the engine marks a lone `ls` read-only, not `cd x; grep y | head`
const READ_COMMANDS = new Set([
  'cd', 'pushd', 'popd', 'pwd', 'ls', 'dir', 'tree', 'cat', 'head', 'tail', 'less', 'more', 'wc', 'grep', 'egrep', 'fgrep', 'rg',
  'find', 'sed', 'awk', 'cut', 'sort', 'uniq', 'tr', 'echo', 'printf', 'which', 'type', 'file', 'stat', 'du', 'df', 'diff', 'cmp',
  'jq', 'test', '[', 'true', 'basename', 'dirname', 'realpath', 'readlink', 'date', 'git',
  // PowerShell, lower-cased
  'get-childitem', 'gci', 'get-content', 'gc', 'select-string', 'sls', 'get-item', 'test-path', 'get-location', 'set-location',
  'select-object', 'where-object', 'measure-object', 'sort-object', 'format-table', 'format-list', 'write-output', 'write-host',
])
const READ_GIT = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'blame', 'describe', 'grep', 'shortlog'])
// a flag that makes an otherwise reading command write
const WRITING_FLAG: Record<string, RegExp> = {
  sed: /(^|\s)(-[a-zA-Z]*i|--in-place)/,
  sort: /(^|\s)(-o|--output)/,
  find: /(^|\s)-(exec|execdir|delete|ok|fprint)/,
}

// a shell command made only of reading commands, joined by ;, &&, || or pipes, with no redirect into a file
// and no command substitution; anything unsure counts as a change
function isReadingShell(command: string): boolean {
  const text = command.replace(/\d?>&\d/g, '').replace(/\d?>\s*(\/dev\/null|\$null)/g, '')
  if (/[>`]|\$\(/.test(text)) return false
  return text.split(/&&|\|\||[;|\n]/).every(part => {
    const words = part.trim().replace(/^([A-Za-z_][A-Za-z0-9_]*=("[^"]*"|'[^']*'|\S*)\s*)+/, '').split(/\s+/).filter(Boolean)
    const head = words[0]?.replace(/^["']|["']$/g, '').split(/[\\/]/).pop()?.toLowerCase()
    if (head === undefined) return true
    if (!READ_COMMANDS.has(head)) return false
    const rest = words.slice(1).join(' ')
    if (WRITING_FLAG[head]?.test(rest)) return false
    if (head !== 'git') return true
    // git: the first word that is not an option (-C <dir>, -c <k=v>) is the subcommand
    const args = words.slice(1)
    let i = 0
    while (i < args.length && args[i]!.startsWith('-')) i += args[i] === '-C' || args[i] === '-c' ? 2 : 1
    return READ_GIT.has(args[i] ?? '')
  })
}

const WORK_BEFORE_PLAN = 3 // the 4th changing call without a plan is refused once
const CALLS_BEFORE_NUDGE = 6 // working calls without a plan update before a reminder
// soft: the 2nd changing call without a bar brings the first reminder, then every 2nd, at most 3 a turn
const SOFT_FIRST = 2
const SOFT_EVERY = 2
const SOFT_MAX = 3
// a reminder the model can act on at once: the tool may be deferred, its schema not loaded yet
const askForBar = (changes: number) =>
  `still-mods: ${changes} changes in this turn and no progress bar. Create one now with ${TOOL} (load it first with ToolSearch "select:${TOOL}" if it is deferred), then go on.`


export function registerPlanProgress(on: Parameters<Register>[0], options: { enforcement?: Enforcement; language?: string; sounds?: SoundTheme; palette?: PaletteName }) {
  applyPalette(options.palette)
  enforcement = options.enforcement ?? 'soft'
  soundTheme = options.sounds ?? 'soft'
  language = options.language ?? 'auto'
  // a matcher, so other features may hook session.start too
  on('session.start', { isInteractive: [true, false] }, async ($, e, next) => {
    await startPlanProgress($)
    return next(e)
  })

  // the bars sit above whatever the hooks beneath draw
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const bars = await planBars($, e)
    const rest = await next(e)
    return stack($.ui.resolve(e).Box, [['plan-bars', bars], ['below-plans', rest]]) ?? rest
  })

  // per-turn bookkeeping; module variables are fine here, a reload just starts a fresh count
  let workCalls = 0
  let sinceUpdate = 0
  let isPlanTouched = false
  let hasRefused = false
  let isWaitingOnBackground = false
  let reminders = 0
  // soft: changes the last turn made without any bar, said once with the next prompt
  let carried = 0
  // an organization's mod (sec-default) can send an event past this tier, so the hooks it may skip
  // have a second road: the session of the last main turn, and whether classic.Stop ran for this turn
  let turnSession: string | null = null
  let hasStopRun = false

  // the end of a main turn, from classic.Stop or, when that was skipped, from turn.complete: a soft turn
  // that changed several things with no bar at all is recalled with the next prompt
  const carry = (isAnyOpen: boolean) => {
    if (enforcement === 'soft') carried = !isPlanTouched && workCalls >= WORK_BEFORE_PLAN && !isAnyOpen ? workCalls : 0
  }

  on('turn.start', async ($, e, next) => {
    // a subagent's turn starts inside the main one: the main turn's counts go on
    if (e.agentId) return next(e)
    turnSession = await $.session.id()
    hasStopRun = false
    workCalls = 0
    sinceUpdate = 0
    isPlanTouched = false
    hasRefused = false
    isWaitingOnBackground = false
    reminders = 0

    return next(e)
  })

  // the rule lives in the cached system prompt; a message only carries one short line when bars are open,
  // and the person answering clears any "needs input" without a model call
  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind !== 'composer') return next(e)
    const lines: string[] = []
    // a turn of this session ran and prompt.compose did not: the rules go with this prompt; a new session
    // waits for its first changing call, by which time its system prompt has been rendered
    if (turnSession !== null && turnSession === (await $.session.id())) lines.push(...(await missingRules($)))
    if (carried > 0) {
      lines.push(`still-mods: your last turn made ${carried} changes without a progress bar. If this request takes several steps, create one with ${TOOL} before the first change.`)
      carried = 0
    }
    const list = await read($, plans)
    if (list.some(p => p.state === 'needs_input')) {
      await update($, plans, all => all.map(p => (p.state === 'needs_input' ? { ...p, state: 'running' as const, note: null } : p)))
    }
    const open = list.filter(p => p.state !== 'done' && p.id !== AGENTS)
    if (open.length === 0) return lines.length > 0 ? next({ ...e, context: [...(e.context ?? []), ...lines] }) : next(e)
    const line = `still-mods open bars: ${open
      .map(p => {
        const w = where(p)
        return `${p.id} (${p.stages[w.stage]?.name ?? ''} ${w.step}/${w.stageSize})`
      })
      .join(', ')}`

    return next({ ...e, context: [...(e.context ?? []), ...lines, line] })
  })

  // watches the main loop's changing calls: refuses once when multi-step work starts without a bar,
  // and reminds to update the bar when it goes stale mid-turn
  on('tool.call', async ($, e, next) => {
    // a subagent's call only names its current tool on its strip; no gate, no reminders
    if (e.agentId) {
      const agentId = e.agentId
      if (!agentHome.has(agentId)) return next(e)
      await editAgent($, agentId, a => ({ ...a, state: 'running', tool: e.tool }))
      if (e.tool_use_id) toolUses.set(e.tool_use_id, agentId)
      const ran = await next(e)
      if (e.tool_use_id) toolUses.delete(e.tool_use_id)
      if (waiting.delete(agentId)) await editAgent($, agentId, a => (a.state === 'waiting' ? { ...a, state: 'running' } : a))
      return ran
    }
    if (!WORK_TOOLS.has(e.tool)) return next(e)
    isWaitingOnBackground = (e as unknown as Raw).run_in_background === true
    // a shell call that only reads (cd, ls, git status, grep | head) is neither gated nor counted
    const command = (e as unknown as Raw).command
    if ((e.tool === 'Bash' || e.tool === 'PowerShell') && typeof command === 'string' && isReadingShell(command)) return next(e)
    const hasLivePlan = isPlanTouched || (await read($, plans)).some(isOpenPlan)
    const asksForBar = enforcement !== 'off' && !hasLivePlan && !hasRefused && workCalls >= WORK_BEFORE_PLAN
    if (asksForBar) {
      hasRefused = true
      if (enforcement === 'strict') return { deny: `still-mods: several changes ahead. Create a bar with ${TOOL} first, then retry.` }
    }
    const ran = await next(e)
    // a call the engine ran read-only is not work, nor one that failed: an edit the tool or the
    // permission check refused changed nothing
    if (ran.deny !== undefined || ran.isReadOnly || ran.isError) return ran
    workCalls += 1
    sinceUpdate += 1
    const extra = await missingRules($)
    // soft: the call ran; while no bar is open the model is told, early and again, to create one
    const isSoftDue = enforcement === 'soft' && !hasLivePlan && workCalls >= SOFT_FIRST && (workCalls - SOFT_FIRST) % SOFT_EVERY === 0 && reminders < SOFT_MAX
    if (isSoftDue) {
      reminders += 1
      extra.push(askForBar(workCalls))
    } else if (enforcement !== 'off' && hasLivePlan && sinceUpdate >= CALLS_BEFORE_NUDGE) {
      sinceUpdate = 0
      extra.push(`still-mods: bar is stale, send {id, next:true} or {id, done, active}.`)
    }

    return extra.length > 0 ? { ...ran, context: [...(ran.context ?? []), ...extra] } : ran
  })

  // an open bar at the end of a turn: a question to the user marks it waiting on its own;
  // only a turn that did work and left the bar unexplained is sent back once
  on('classic.Stop', async ($, e, next) => {
    hasStopRun = true
    const result = await next(e)
    if (result.block) return result
    const isBusy = e.stop_hook_active || isWaitingOnBackground || (e.background_tasks?.length ?? 0) > 0
    const { isAnyOpen, unexplained: open } = await settleBars($, e.last_assistant_message, isBusy)
    carry(isAnyOpen)
    // only strict sends the turn back; soft and off leave the open bar as it is
    if (open.length === 0 || enforcement !== 'strict' || (workCalls === 0 && !isPlanTouched)) return result

    return {
      ...result,
      block: `still-mods: ${open.map(p => p.id).join(', ')} still open. Update each with ${TOOL}: {id, next:true}, or state "done", "needs_input" or "error" with a note.`,
    }
  })

  // a compaction renders the system prompt anew; until prompt.compose runs again the rules may be gone
  on('classic.SessionStart', { source: ['compact'] }, async ($, e, next) => {
    rulesSession = null
    return next(e)
  })

  on('prompt.compose', async ($, e, next) => {
    rulesSession = await $.session.id()
    const result = await next(e)

    return { sections: [...result.sections, { id: 'still-mods:rules', text: rules(), scope: 'session' as const }] }
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    const raw = e as unknown as Raw
    const now = await $.clock.now()
    const list = await read($, plans)
    const id = slug(str(raw.id, 60) || str(raw.title, 80))
    const next = normalize(raw, list.find(p => p.id === id) ?? null, now, id)
    if (next.stages.length === 0) return { deny: `plan_progress: no bar "${id}" yet; create it with title and stages.` }
    isPlanTouched = true
    sinceUpdate = 0
    await putPlan($, next)
    const w = where(next)

    const active = next.stages.flatMap(st => st.steps).find(st => st.status === 'active')

    return { result: `${id}: ${Math.min(w.pos, w.total)}/${w.total}, ${next.state}${active ? `, active "${active.title}"` : ''}` }
  })

  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const live = (await read($, plans)).filter(p => p.state === 'running').pop()
    if (live) await update($, plans, list => list.map(p => (p.id === live.id ? { ...p, state: 'needs_input' as const } : p)))
    play($, 'decision')
    const ran = await next(e)
    if (live) await update($, plans, list => list.map(p => (p.id === live.id && p.state === 'needs_input' ? { ...p, state: 'running' as const } : p)))

    return ran
  })

  on('tool.call', { tool: 'ExitPlanMode' }, async ($, e, next) => {
    play($, 'decision')
    const ran = await next(e)
    const text = ran.deny === undefined && ran.isError !== true ? (ran.result as { plan?: unknown } | undefined)?.plan : undefined
    if (typeof text === 'string') {
      const parsed = parsePlan(text, await $.clock.now())
      if (parsed) await putPlan($, { ...parsed, id: slug(parsed.title) })
    }

    return ran
  })

  on('command.run', { command: 'still-mods-progress' }, async $ => {
    if ((await read($, plans)).length === 0) return { text: 'No plan yet. /still-mods-progress-demo shows a sample.' }
    const open = await read($, isOpen)
    await update($, isOpen, () => !open)

    return { text: open ? 'Progress bars hidden.' : 'Progress bars shown.' }
  })

  on('command.run', { command: 'still-mods-progress-demo' }, async $ => {
    await putPlan($, demoPlan(await $.clock.now(), await read($, plans), await sessionUsd($)))
    await update($, isOpen, () => true)

    return { text: locale === 'fr' ? 'Barre d’exemple ajoutée au-dessus du prompt.' : 'Sample bar added above the prompt.' }
  })

  on('command.run', { command: 'still-mods-progress-clear' }, async $ => {
    await update($, plans, () => [])

    return { text: 'Progress bars removed.' }
  })

  on('command.run', { command: 'still-mods-progress-sounds' }, async $ => {
    play($, 'decision')
    $.clock.after(900, () => play($, 'error'))
    $.clock.after(1800, () => play($, 'done'))

    if (soundTheme === 'off') return { text: locale === 'fr' ? 'Sons coupés (/still-mods sounds soft pour les remettre).' : 'Sounds are off (/still-mods sounds soft turns them on).' }
    return { text: locale === 'fr' ? `Sons (${soundTheme}) : décision, erreur, terminé.` : `Sounds (${soundTheme}): decision, error, done.` }
  })

  // always drawn, so the person sees the mod is loaded; dim while there is nothing to show
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const count = (await read($, plans)).length
    const open = await read($, isOpen)
    const { Box, Button } = $.ui.resolve(e)
    // other mods add their labels to modes beneath us; keep them
    const below = await next(e)
    const press = () =>
      count === 0
        ? $.ui.toast(L().pluginOn)
        : update($, isOpen, () => !open)

    return (
      <Box flexDirection="row" alignItems="center" gap={1}>
        <Button key="progress-toggle" dimColor={count === 0 || !open} label={count > 1 ? `${L().progress} ${count}` : L().progress} onPress={press} />
        {below}
      </Box>
    )
  })



  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)
    if (!('agentId' in started) || !started.agentId) return started
    const id = started.agentId
    const now = await $.clock.now()
    const parentHome = e.parentAgentId ? agentHome.get(e.parentAgentId) : undefined
    const home = parentHome ?? [...(await read($, plans))].reverse().find(isOpenPlan)?.id ?? AGENTS
    agentHome.set(id, home)
    const run: AgentRun = {
      id,
      title: (e.description || e.subagentType).slice(0, 60),
      state: 'running',
      tool: 'Starting',
      startedAt: now,
      endedAt: null,
      depth: parentHome ? 1 : 0,
    }
    let isNew = false
    await update($, plans, list => {
      if (list.some(p => p.id === home)) return list.map(p => (p.id === home ? addRun(p, run, e.parentAgentId, now) : p))
      isNew = true
      const auto: Plan = { id: AGENTS, title: 'Agents', kind: 'todo', stages: [], state: 'running', note: null, startedAt: now }
      return placeBar(list, addRun(auto, run, undefined, now))
    })
    if (isNew) await update($, isOpen, () => true)

    return started
  })

  // an agent waiting on a permission prompt turns its strip amber until the call goes on
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    const agentId = e.tool_use_id ? toolUses.get(e.tool_use_id) : undefined
    const useId = e.tool_use_id
    // the mode often settles an ask by itself in a blink; only a call still held after a moment waits on the person
    if (agentId && useId && verdict.decision === 'ask') {
      $.clock.after(600, async () => {
        if (toolUses.get(useId) !== agentId) return
        waiting.add(agentId)
        await editAgent($, agentId, a => ({ ...a, state: 'waiting', tool: L().needsApproval }))
      })
    }

    return verdict
  })

  on('turn.complete', async ($, e, next) => {
    // classic.Stop was sent past this tier: the main turn is settled here, with no sending back
    if (!e.agentId && !hasStopRun && e.reason === 'answer') carry((await settleBars($, e.answer, isWaitingOnBackground)).isAnyOpen)
    const agentId = e.agentId
    if (agentId && agentHome.has(agentId)) {
      const now = await $.clock.now()
      const isFailed = e.reason !== 'answer'
      const tool = e.reason === 'aborted' ? L().stopped : isFailed ? L().failed : L().done
      await editAgent($, agentId, a => ({ ...a, state: isFailed ? 'error' : 'done', tool, endedAt: now }))
      // the mod's own bar sounds through its state; a strip on a task bar sounds here
      if (isFailed && agentHome.get(agentId) !== AGENTS) play($, 'error')
      agentHome.delete(agentId)
      waiting.delete(agentId)
    }
    // a plan whose steps are all finished closes itself
    for (const p of await read($, plans)) {
      if (p.id === AGENTS) continue
      if (p.state === 'done') continue
      const steps = p.stages.flatMap(s => s.steps)
      if (steps.length > 0 && steps.every(s => isFinished(s.status))) await putPlan($, { ...p, state: 'done' })
    }

    return next(e)
  })
}

// the session the rules are known to have reached, through prompt.compose or a context line
let rulesSession: string | null = null

// the rules as a context line, once per session, where prompt.compose never put them in the system prompt
// (an organization's mod can send that event past this tier)
async function missingRules($: EngineInterface): Promise<string[]> {
  const id = await $.session.id()
  if (rulesSession === id) return []
  rulesSession = id
  return [rules()]
}

// the open bars at the end of a main turn: one whose answer ends on a question waits on the person;
// unexplained lists those left open with nothing said, none while the turn still waits on background work
async function settleBars($: EngineInterface, answer: string | undefined, isBusy: boolean) {
  const open = (await read($, plans)).filter(isOpenPlan)
  if (isBusy || open.length === 0) return { isAnyOpen: open.length > 0, unexplained: [] as Plan[] }
  if (/\?\s*$/.test(answer ?? '')) {
    const last = open[open.length - 1]
    if (last) await putPlan($, { ...last, state: 'needs_input' })
    return { isAnyOpen: true, unexplained: [] as Plan[] }
  }
  return { isAnyOpen: true, unexplained: open }
}

// what the plan bars need at each session.start
export async function startPlanProgress($: EngineInterface) {
  const settings = await $.settings.read()
  locale = resolveLocale(language, settings.language, systemLocale())
  await $.tool.register({
    name: 'plan_progress',
    description: 'Live progress bar above the prompt, one per id. Create with title + stages; update with short ops (next, done, active, failed) or state.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Bar id; reuse it for updates' },
        title: { type: 'string' },
        kind: { enum: ['plan', 'todo'] },
        stages: {
          type: 'array',
          description: 'Full breakdown, only when creating or restructuring',
          items: { type: 'object', required: ['name', 'steps'], properties: { name: { type: 'string' }, steps: { type: 'array', items: STEP_SCHEMA } } },
        },
        next: { type: 'boolean', description: 'Active step finished, start the next one' },
        done: { type: 'array', items: { type: 'string' }, description: 'Step titles now finished' },
        active: { type: 'string', description: 'Step title now in progress' },
        failed: { type: 'string', description: 'Step title that failed' },
        state: { enum: ['running', 'needs_input', 'error', 'done'] },
        note: { type: 'string', description: 'One line for needs_input or error' },
      },
    },
  })
  $.clock.every(1000, async () => {
    if (agentHome.size > 0 || (await $.clock.now()) < foldUntil) await update($, tick, n => n + 1)
  })
  await $.command.register({ name: 'still-mods-progress', description: 'Show or hide the progress bars' })
  await $.command.register({ name: 'still-mods-progress-demo', description: 'Show a sample plan in the progress bars' })
  await $.command.register({ name: 'still-mods-progress-sounds', description: 'Play the decision, error and done sounds' })
  await $.command.register({ name: 'still-mods-progress-clear', description: 'Remove all progress bars' })
}

// the plan bars, or null when there are none to show
export async function planBars($: EngineInterface, e: any): Promise<any> {
  const list = await read($, plans)
  if (list.length === 0 || e.props.hasSurvey || !(await read($, isOpen))) return null
  const t = $.ui.resolve(e)
  const { Box, Button, Text } = t
  const Svg = 'Svg' in t ? t.Svg : null
  const total = Math.max(320, (e.props.bodyColumns || 100) * 8)
  // every bar has the same width and is pinned to the right edge (fixed-width percent, close button),
  // so rows line up whatever their titles; the slack goes into the gap after the title.
  // Desktop reports ~8 CSS px per column; glyph, gaps, percent and the close button take ~126 px.
  const titleWidth = Math.min(Math.round(total * 0.3), Math.max(...list.map(p => Math.round(textWidth(p.title, 6.4)))))
  await read($, tick)
  const usdNow = await sessionUsd($)
  // the cost column: as wide as the widest amount, kept on one line and right-aligned, its room taken
  // from the track so every row still lines up
  const costs = list.map(p => spentOn(p, usdNow)).map(v => (v == null ? '' : formatUsd(locale, v)))
  const oneLine = Math.max(0, ...costs.map(c => [...c].length))
  // too narrow for the amounts on one line: the figure above, the currency under it
  const isTight = oneLine > 0 && total - titleWidth - 140 - (oneLine * 8 + 8) < 120
  const costLines = costs.map(c => (isTight ? splitCurrency(c) : [c]))
  const costCells = Math.max(0, ...costLines.flat().map(c => [...c].length))
  const costPx = costCells > 0 ? costCells * 8 + 8 : 0
  const trackW = Math.max(120, Math.min(1400, total - titleWidth - 140 - costPx))
  const now = await $.clock.now()
  // a hairline between task bars, so each bar and its agent strips read as one group
  const divider = `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="1"><rect width="${total}" height="1" fill="#808080" fill-opacity=".22"/></svg>`

  return (
    <Box flexDirection="column" gap={1}>
      {list.flatMap((p, i) => {
        const v = visibleAgents(p, now)
        const stripsH = v ? 5 + stripsHeight(v.shown.length + (v.hidden.length > 0 ? 1 : 0)) : 0
        const source = v
          ? `<svg xmlns="http://www.w3.org/2000/svg" width="${trackW}" height="${TRACK_H + stripsH}">${trackSvg(p, trackW)}<g transform="translate(0 ${TRACK_H + 5})">${stripsSvg(v, trackW, now)}</g></svg>`
          : trackSvg(p, trackW)
        const agentsAlt = v ? `; agents: ${(p.agents ?? []).map(a => `${a.title} ${a.state}`).join(', ')}` : ''
        const line = i > 0 && Svg ? [<Svg key={`div-${p.id}`} source={divider} alt="" width={total} height={1} />] : []
        const w = where(p)
        const pct = p.state === 'done' ? 100 : Math.round((Math.min(w.pos, w.total) / Math.max(1, w.total)) * 100)
        const color = STATE_COLOR[p.state]
        const stageName = (p.stages.length === 1 ? currentStep(p)?.title : undefined) ?? p.stages[w.stage]?.name ?? ''
        const alt =
          p.state === 'done'
            ? `${p.title}: done, ${plural(w.total, 'step')}`
            : `${p.title}: ${stageName}, step ${w.step} of ${w.stageSize}, ${pct}%${p.note ? ` — ${p.note}` : ''}${agentsAlt}`
        const bar = `${'━'.repeat(Math.round(pct / 4))}${'─'.repeat(25 - Math.round(pct / 4))}`

        return [
          ...line,
          <Box key={`bar-${p.id}`} flexDirection="row" alignItems={v ? 'flex-start' : 'center'} gap={1}>
            <Text color={color}>{STATE_GLYPH[p.state]}</Text>
            <Text wrap="truncate">{p.title}</Text>
            <Box flexGrow={1} />
            {Svg ? (
              <Svg source={source} alt={alt} width={trackW} height={TRACK_H + stripsH} />
            ) : (
              <Text>
                <Text color={color}>{bar.replace(/─/g, '')}</Text>
                <Text dimColor>{bar.replace(/━/g, '')}</Text>
                <Text color={color}>{` ${stageName} ${w.step}/${w.stageSize}`}</Text>
              </Text>
            )}
            {costCells > 0 ? (
              <Box key={`cost-${p.id}`} width={costCells} flexShrink={0} flexDirection="column" alignItems="flex-end">
                {(costLines[i] ?? []).map((line, n) => (
                  <Text key={`cost-${p.id}-${n}`} dimColor wrap="truncate">
                    {line}
                  </Text>
                ))}
              </Box>
            ) : null}
            <Text dimColor>{`${String(pct).padStart(3, FIGURE_SPACE)}%`}</Text>
            <Button key={`close-${p.id}`} plain dimColor label="✕" onPress={() => dropPlan($, p.id)} />
          </Box>,
        ]
      })}
    </Box>
  )
}
