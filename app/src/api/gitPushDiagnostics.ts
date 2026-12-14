export function redactGitPushOutput(raw: string): string {
  return raw.replace(/(https?:\/\/)[^\s/@]+(?::[^\s/@]*)?@/gi, '$1[redacted]@');
}

export function describeGitPushFailure(raw?: string): string {
  const detail = redactGitPushOutput(raw || 'Git 未返回推送错误详情');
  let hint = '推送未确认成功；本地 origin 引用不是实时远端核验，不要据此重复提交或报告已上线。';
  if (/sandbox|沙箱|access denied|拒绝访问|operation not permitted/i.test(detail)) {
    hint = '执行环境或文件权限拒绝了此次操作；保留沙箱限制，检查具体被拒路径，不提权或关闭沙箱重试。';
  } else if (/authentication|could not read username|publickey|invalid username|terminal prompts disabled|credential|鉴权/i.test(detail)) {
    hint = 'Git 远端鉴权失败；检查已配置的凭据或 SSH 认证，不将密钥写进命令、日志或仓库。';
  } else if (/non-fast-forward|fetch first|remote rejected|pre-receive hook|\[rejected\]/i.test(detail)) {
    hint = '远端拒绝更新；先核对远端变化或仓库保护规则，不自动强推、合并或改写历史。';
  } else if (/no upstream|no configured push destination|has no upstream|没有上游/i.test(detail)) {
    hint = '当前分支尚未配置推送目标；确认远端与分支后再设置，不猜测仓库地址。';
  } else if (/could not resolve|failed to connect|timed? out|connection.*(reset|refused|closed)|ssl certificate|unable to access/i.test(detail)) {
    hint = '远端网络或 TLS 连接失败，不能归因于沙箱；检查网络与证书，不关闭证书校验或自动重复推送。';
  }
  return `${detail}\n${hint}`;
}
