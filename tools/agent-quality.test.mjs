import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

// Run from the repository root. Only fixed repository tests are accepted.
const root = process.cwd();
const app = path.join(root, 'app');
const cases = {
  csv: ['scripts/local-tool-csv-roundtrip.test.mjs','src/__tests__/local-tool-library.test.ts','src/__tests__/column-recipe.test.ts'],
  csvLifecycle: ['../tools/csv-lifecycle.test.mjs'],
  encoding: ['src/__tests__/agent-file-page.test.ts','src/__tests__/text-encoding-contract.test.ts'],
  dependencies: ['src/__tests__/verification-loop.test.ts','src/__tests__/project-fact-checks.test.ts'],
  concurrent: ['src/__tests__/worktree-integration.test.ts','src/__tests__/continuation-checkpoint.test.ts'],
  interrupted: ['src/__tests__/shell-operation-recovery.test.ts','src/__tests__/container-operation-recovery.test.ts','src/__tests__/mcp-operation-recovery.test.ts'],
  falseCompletion: ['src/__tests__/verification-repair.test.ts','src/__tests__/verification-state.test.ts'],
  delivery: ['src/__tests__/agent-completion-loop.test.ts','src/__tests__/development-continuation.test.ts',
    'src/__tests__/long-development.test.ts','src/__tests__/plan-development.test.ts','src/__tests__/task-delivery.test.ts'],
};
const git = (...args) => execFileSync('git', args, {cwd:root,encoding:'utf8',windowsHide:true}).trim();
const source = git('rev-parse','HEAD');
const status = () => git('status','--porcelain','--','app','tools/agent-quality.test.mjs','tools/csv-lifecycle.test.mjs','tools/csv-columns.mjs');
const cleanBefore = !status();
const hash = createHash('sha256');
for (const file of Object.values(cases).flat()) hash.update(file).update(readFileSync(path.join(app,file)));
hash.update(readFileSync(path.join(app,'src/__tests__/workspace-version-fixture.ts')));
const startedAt = new Date().toISOString();
const rows = [];
for (const [name,files] of Object.entries(cases)) {
  const start = performance.now();
  const result = spawnSync(process.execPath, ['--import','tsx','--import','./src/__tests__/ssr-css-loader.ts',
    '--test','--test-reporter=tap',...files], { cwd:app,encoding:'utf8',windowsHide:true,timeout:120000,
    maxBuffer:8*1024*1024,env:{...process.env,TSX_TSCONFIG_PATH:path.join(app,'tsconfig.app.json')} });
  const get = key => {
    const match = result.stdout?.match(new RegExp('^# '+key+' ([0-9]+)\\r?$','m'));
    return match ? Number(match[1]) : null;
  };
  const counts = Object.fromEntries(['tests','pass','fail','skipped','cancelled','todo'].map(key=>[key,get(key)]));
  const passed = !result.error && result.status === 0 && counts.tests > 0 && counts.tests === counts.pass
    && ['fail','skipped','cancelled','todo'].every(key=>counts[key]===0);
  rows.push({name,files,passed,exitCode:result.status,elapsedMs:Math.round(performance.now()-start),...counts});
  console.log(name,passed?'passed':'failed',counts.pass,'/',counts.tests);
  if (!passed) console.error('Inspect with node --import tsx --import ./src/__tests__/ssr-css-loader.ts --test', ...files);
}
const clean = cleanBefore && !status() && git('rev-parse','HEAD')===source;
const report = {schema:1,source,clean,startedAt,node:process.version,platform:process.platform,arch:process.arch,
  fixtureSha256:hash.digest('hex'),scope:'Offline regression only. Simulated providers and host operations, no comparative user or price measurements.',
  outcome:!clean?'unverified':rows.every(row=>row.passed)?'passed':'failed',rows};
const output = path.join(root,'.dgb-local','agent-quality');
mkdirSync(output,{recursive:true});
const file = path.join(output,source.slice(0,12)+'-'+startedAt.replace(/[:.]/g,'-')+'.json');
writeFileSync(file,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(report.outcome,path.relative(root,file));
if (report.outcome!=='passed') process.exitCode=1;
