import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function validateMacosCloudRequest(event, commit, branch, architecture) {
  if (event?.repository?.private !== true) throw new Error('Mac云构建只允许使用私有仓库，不公开项目源码');
  if (branch !== 'main' || event.ref !== 'refs/heads/main') throw new Error('Mac云构建只接受main分支');
  if (event.inputs?.budget_confirmed !== true && event.inputs?.budget_confirmed !== 'true') throw new Error('请先确认云构建额度与费用，不会自动购买额度');
  if (!/^[a-f0-9]{40}$/.test(commit) || event.inputs?.source_commit !== commit) throw new Error('云构建提交必须与已确认的完整源码提交一致');
  if (!['arm64', 'x64'].includes(architecture) || event.inputs?.architecture !== architecture) throw new Error('Mac云构建架构与原生宿主不一致');
  return { commit, architecture, privateRepository: true, deployment: 'manual_verified_preview_only' };
}

export async function checkMacosCloudRequest(repository, environment = process.env) {
  if (environment.GITHUB_ACTIONS !== 'true' || !environment.GITHUB_EVENT_PATH || process.platform !== 'darwin') throw new Error('需要已授权的原生Mac GitHub Actions宿主');
  const event = JSON.parse(await readFile(environment.GITHUB_EVENT_PATH, 'utf8'));
  const git = args => execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8', timeout: 10_000 }).trim();
  return validateMacosCloudRequest(event, git(['rev-parse', 'HEAD']), git(['branch', '--show-current']), process.arch);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  checkMacosCloudRequest(resolve(import.meta.dirname, '../..')).then(report => console.log(JSON.stringify(report)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
