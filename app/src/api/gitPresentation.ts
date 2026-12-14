export function isMissingGitRepository(message: string): boolean {
  return message === 'Not a git repository in the active workspace';
}

/** 只识别后端明确的非仓库结果，不把权限、损坏或不存在的路径误判为普通目录。 */
export function gitIssuePresentation(message: string): { title: string; detail: string } {
  if (isMissingGitRepository(message)) {
    return {
      title: '当前目录未初始化 Git',
      detail: '可以继续阅读、修改代码和运行测试；Git 变更审查与提交历史暂不可用。平台不会自动初始化仓库。',
    };
  }
  return { title: '无法读取 Git 项目文件夹', detail: message };
}

export function activeWorkspacePath(state: {
  sessionId: string;
  workspacePath: string;
  sessions: { work: Array<{ id: string; workspacePath?: string }> };
}): string {
  const session = state.sessions.work.find(item => item.id === state.sessionId);
  return session ? session.workspacePath || '' : state.workspacePath || '';
}
