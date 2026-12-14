# 推送失败的判读

- 命令沙箱拒绝/Access denied：只说明该次具体操作和路径被拒，检查工作区授权及元数据位置，不关闭沙箱或提权绕过。
- Authentication failed/Publickey/无法读取用户名：远端认证问题。使用用户已配置的Git凭据/SSH环境，不把Token写进URL、提示词或日志，不自动弹出登录或读取凭据库。
- Could not resolve/连接中断/超时/TLS：网络或证书问题，不关闭证书校验，不无界重试；中断不能证明远端没有接收。
- non-fast-forward/remote rejected：远端历史或保护规则拒绝，先获准核对变化，不能自动force、合并或覆盖。
- 没有upstream：缺少推送目标，询问/核对目标，不猜远端地址。
- success=true且退出0：成功文本可在stdout、stderr或均为空；空stdout不是失败。对端另行核验应使用获准的实际远端查询，不用缓存origin引用代替。
- 取消/停止未确认：暂停后续写操作；保留无法确认的事实，不静默续跑或再推一次。
