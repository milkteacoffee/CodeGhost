const english: Record<string, string> = {
  '用量': 'Usage', '记忆': 'Memory', '技能': 'Skills', '子 Agent': 'Agents', '知识库': 'Knowledge',
  '先看计划': 'Plan first', '自动识别 CodeGhost': 'Detect CodeGhost', '选择程序': 'Choose executable',
  '免安装版也会自动识别，无需修改文件名。': 'Portable builds are detected without renaming the executable.',
  '外观': 'Appearance', '环境': 'Environment', '行为': 'Behavior', '模型': 'Models', '设置': 'Settings',
  '界面主题': 'Theme', '跟随 IDE': 'Follow IDE', '浅色': 'Light', '深色': 'Dark', '字体大小': 'Font size',
  '界面语言': 'Language', '强调色': 'Accent color', 'HTTP 代理': 'HTTP proxy', '直连地址': 'Bypass proxy for',
  '默认执行模式': 'Default execution mode', '更改审批': 'Approve changes', '安全自动': 'Safe auto',
  '逐项审批': 'Ask each time', '只读': 'Read only', '单轮运行上限（分钟）': 'Run limit (minutes)',
  '供应商与模型': 'Providers and models', '添加供应商': 'Add provider', '启用供应商': 'Enable provider',
  '服务地址': 'Base URL', '接口协议': 'Protocol', 'OpenAI 兼容': 'OpenAI compatible',
  '模型 ID': 'Model ID', '上下文 Tokens': 'Context tokens', '视觉': 'Vision', '添加模型': 'Add model',
  '取消': 'Cancel', '保存模型': 'Save models', '保存设置': 'Save settings', '检查': 'Check',
  'CodeGhost CLI 路径': 'CodeGhost CLI path', 'Node.js 工具路径（可选）': 'Node.js tool path (optional)',
  '选择 CodeGhost 运行程序。Node.js 路径用于项目命令，留空使用现有环境。': 'Choose the CodeGhost executable. Leave the Node.js path empty to use the existing environment.',
  '选择 CLI 路径后，返回对话并重新打开设置。': 'Choose the CLI path, then reopen settings.',
  '已启用': 'Enabled', '已停用': 'Disabled', '设置已保存': 'Settings saved', '模型设置已保存': 'Models saved',
};

export function uiText(language: string, value: string) { return language === 'en' ? english[value] ?? value : value; }
