// The byte caps on a skill's core and on each worker contract stage file, which the static stage
// (tests/static_checks.mjs, its `size` check) holds the real tree to and test_skill_size.mjs runs on
// made-up skills, so each check is shown to fail.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

export const CAP = 20480;
// The skills over the cap that are not split yet (DS-228's children). Each split takes its skill
// off; a listed skill is not size-checked, so feature tickets can still grow it until then.
export const UNSPLIT = ['desk-autopilot'];
// A core its split held to a cap of its own, checked whether or not it is on UNSPLIT: desk-autopilot's
// split brought it under 40 KB, and desk-ticket's under 18 KB.
export const CORE_CAPS = { 'desk-autopilot': 40960, 'desk-ticket': 18000 };

// A skill is { name, core, refs: [file names under references/], files: { path in the skill: text } }.
export const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
export const loadSkills = (dir) => readdirSync(dir).filter((n) => n.startsWith('desk-') && existsSync(join(dir, n, 'SKILL.md'))).sort().map((name) => {
  const d = join(dir, name);
  const files = Object.fromEntries(walk(d).map((p) => [relative(d, p), readFileSync(p, 'utf8')]));
  return { name, core: files['SKILL.md'], refs: Object.keys(files).filter((p) => p.startsWith('references/')).map((p) => p.slice('references/'.length)), files };
});

// AC1, AC3: each core is within the cap unless listed, and a listed core within it must come off.
export const sizeProblems = (skills, unsplit) => [
  ...skills.flatMap(({ name, core }) => {
    const bytes = Buffer.byteLength(core);
    if (unsplit.includes(name)) return bytes <= CAP ? [`${name}/SKILL.md is ${bytes} bytes, within the ${CAP}-byte cap: take ${name} off UNSPLIT`] : [];
    return bytes > CAP ? [`${name}/SKILL.md is ${bytes} bytes, over the ${CAP}-byte cap`] : [];
  }),
  ...unsplit.filter((n) => !skills.some((s) => s.name === n)).map((n) => `UNSPLIT names ${n}, which is not a desk skill: take it off`),
];

// Each core CORE_CAPS names is within its own cap.
export const coreCapProblems = (skills, caps) => Object.entries(caps).flatMap(([name, cap]) => {
  const s = skills.find((x) => x.name === name);
  if (!s) return [`CORE_CAPS names ${name}, which is not a desk skill: take it off`];
  const bytes = Buffer.byteLength(s.core);
  return bytes > cap ? [`${name}/SKILL.md is ${bytes} bytes, over its ${cap}-byte cap`] : [];
});

// Each worker contract stage file is a core too, read whole by every worker that reaches its
// stage. A stage is { file, text }, its file name under desk-autopilot/references/.
export const STAGES = 'desk-autopilot/references';
export const loadStages = (dir) => readdirSync(join(dir, STAGES)).filter((f) => /^worker-contract-stage-.*\.md$/.test(f)).sort().map((file) => ({ file, text: readFileSync(join(dir, STAGES, file), 'utf8') }));
// AC1, AC2: each is within the cap, and one over it fails naming the file and its size.
export const stageSizeProblems = (stages) => stages.flatMap(({ file, text }) => {
  const bytes = Buffer.byteLength(text);
  return bytes > CAP ? [`${STAGES}/${file} is ${bytes} bytes, over the ${CAP}-byte cap`] : [];
});
