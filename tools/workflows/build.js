export const meta = {
  name: 'tarnwald-build',
  description: 'Build or resume Tarnwald plan tasks in parallel: one builder per task, then an independent reviewer that verifies and fixes',
  whenToUse: 'Run or resume tasks from docs/superpowers/plans/ (args.tasks; see docs/handoff.md for the ready-made task lists)',
  phases: [{ title: 'Build' }, { title: 'Review' }],
}

// Usage (from a Claude Code session whose working directory is the repository root):
//   Workflow({ scriptPath: 'tools/workflows/build.js', args: { tasks: [ ... ] } })
// Each task: { id: '10', title: 'Vehicle physics and autopilot', hours: 4,
//              plan: 'main' | 'cars',   // which plan the task is in (default 'main')
//              engine: true,            // runtime (TypeScript) task of the other-cars plan
//              resume: true,            // a previous builder started it: continue, don't restart
//              notes: '...' }           // task-specific notes
// args.stopOnFailure: true starts no new agent once any agent returns nothing (it died, e.g. on the account's
// usage limit), so a usage-limit stop stays a stop instead of reviewers starting after the reset.
// docs/handoff.md lists every task with its state and ready-made args.

const MAIN = 'docs/superpowers/plans/2026-12-18-tarnwald.md'
const CARS = 'docs/superpowers/plans/2026-12-18-tarnwald-other-cars.md'
const SPEC = 'docs/superpowers/specs/2026-12-18-other-cars-design.md'

function planOf(t) {
  return t.plan === 'cars' ? CARS : MAIN
}

function reading(t) {
  if (t.plan === 'cars') {
    return `Read, in this order:
1. ${MAIN}: "Global Constraints", "How every builder works", "Shared helpers"${t.engine ? ' and the "Engine tasks" shared runtime rules' : ''} (these apply to you unchanged).
2. ${CARS}: "Global Constraints", "Review Focus", "Shared pieces already in place" and YOUR task section (Task ${t.id}).
3. ${SPEC}, then docs/design.md, docs/architecture.md, src/core/contracts.ts, src/core/cars.json and src/core/cars.ts, tools/assets/catalog.json${t.engine ? ', src/main.ts (how your factory is called and the frame order)' : ''}.`
  }
  return `Read, in this order: ${MAIN} — its "Global Constraints", "Review Focus", "How every builder works", "Shared helpers" and YOUR task section (Task ${t.id}); then docs/design.md, docs/architecture.md, src/core/contracts.ts and tools/assets/catalog.json.`
}

function resumeNote(t) {
  if (!(t.resume || args.resume)) return ''
  return `

This task was already started. A previous builder worked on it until an account usage limit stopped every builder mid-task; all of its work is committed (its milestone commits and the "Checkpoint: unfinished work of the builders stopped by the usage limit" commit). Before changing anything, read docs/handoff-tasks.md (the section for Task ${t.id}: what is done, what is left in order, what is broken, where the builder stopped), docs/handoff.md (the owner's latest decisions and what the first version needs), docs/progress/T${t.id}.md if it exists, and git log for your task's paths. Then continue from where it stopped: keep what works, finish half-written files, don't redo finished milestones, and don't repeat an approach the handoff or progress notes say was abandoned. Update docs/progress/T${t.id}.md as you go.`
}

function common(t) {
  return `You are a builder on Tarnwald, an original open-world alpine driving game for the browser (Three.js runtime; every 3D model made in headless Blender via the bpy Python module in .venv; the world baked by a Python build). Repository: the current working directory (a git repository; run every command from its root). Other builders may be working in the same working tree at the same time, each on its own task.

Your task is Task ${t.id} (${t.title}) of ${planOf(t)}.${resumeNote(t)}

${reading(t)}
They pin names, formats, axes, budgets and file ownership that other builders depend on: follow them exactly. If something in them is impossible, do the closest compatible thing and say so in your report. CLAUDE.md at the repository root has the project's standing rules.

Quality bar: the owner chose "as close to photo-real as possible". Look at every preview render or screenshot you make (Read tool on the image) and judge it against real-world references from memory; iterate on what reads as fake.

Working rules:
- Commit after each milestone using the plan's commit protocol: only your own paths; retry on index.lock; never push, amend, reset, stash or checkout other files. For the trailer, follow your session's commit-attribution instructions if it has any; otherwise end the message with the plan's Co-Authored-By line only (the plan's Claude-Session line belonged to the cloud session).
- Keep docs/progress/T${t.id}.md current (done, next, how to run, known issues).
- Share the CPU: wrap heavy commands (Blender renders and bakes, world builds, erosion, headless browser runs, big texture batches) in tools/cpu.sh, which limits how many run at once; one heavy job at a time per builder; modest preview sizes and samples.
- Keep tool output small to protect your context: send Blender/Python logs to a file and show only the tail; never print whole large files or images as text.
- Downloads only from Poly Haven / ambientCG (CC0); tools/blender/common.py helpers set the User-Agent those sites require. assets-src/cache is a download cache: if something you need is missing there, fetch it again with the helpers.
- Edit only your task's paths. Don't wait on other builders: use placeholders, stand-ins or fallbacks for anything not built yet and note it.
${t.notes ? '\nTask-specific notes:\n' + t.notes + '\n' : ''}
Work for up to about ${t.hours || 4} hours, then stop at a clean, committed, working state even if polish remains.`
}

function buildPrompt(t) {
  return common(t) + `

Your final message is your report, in plain text: what you built; files; the verification commands you ran and their actual results; what is missing or weak; proposed contract changes.`
}

function reviewPrompt(t, report) {
  const rep = report
    ? `The builder's report:\n<report>\n${report}\n</report>`
    : `The builder did not return a report (it may have run out of time or failed). Read docs/progress/T${t.id}.md, the Task ${t.id} section of docs/handoff-tasks.md and git log to see where it stopped, then finish the task.`
  return `You are the independent reviewer and finisher for Task ${t.id} (${t.title}) of ${planOf(t)} for the Tarnwald game; the repository is the current working directory. You own the same paths as the task's builder.

${rep}

${common(t).split('\n\n').slice(1).join('\n\n')}

Your job: verify independently, then fix. Don't trust the report.
1. Run the task's verification commands yourself and read the real output.
2. Check the outputs against the task's pinned decisions${t.plan === 'cars' ? ", the plan's Review Focus" : ''} and docs/architecture.md: names, hierarchy, formats, sizes, budgets, axes/model-space conventions, file-size limits, ownership.
3. Look at the previews/screenshots yourself and judge realism critically: what would a player notice as fake or broken? Render new previews where needed.
4. Fix what you find, in this order: contract/format violations > broken or missing output > realism problems > polish. Re-run the checks and commit (plan's commit protocol).

Work for up to about ${Math.max(1, Math.round((t.hours || 4) / 2))} hours. Final message: plain-text report of what you checked (with real command results), what you fixed, and what is still wrong or missing.`
}

const tasks = args.tasks
log(`Building ${tasks.map((t) => 'Task ' + t.id + (t.resume || args.resume ? ' (resume)' : '')).join(', ')}`)
let stopped = false
function run(prompt, opts) {
  if (stopped) return Promise.resolve(null)
  return agent(prompt, opts).then((r) => {
    if (r == null && args.stopOnFailure && !stopped) {
      stopped = true
      log(`${opts.label} returned nothing (usage limit or error): starting no more agents`)
    }
    return r
  })
}
const results = await pipeline(
  tasks,
  (t) => run(buildPrompt(t), { label: `build T${t.id}`, phase: 'Build' }),
  (report, t) => run(reviewPrompt(t, report), { label: `review T${t.id}`, phase: 'Review' })
    .then((review) => ({ id: t.id, title: t.title, build: report, review })),
)
return results.filter(Boolean)
