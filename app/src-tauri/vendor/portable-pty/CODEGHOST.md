# 本地依赖变更

来源：crates.io portable-pty 0.9.0，MIT 许可证见 LICENSE.md。

仅增加 Windows CommandBuilder::set_start_suspended，默认关闭；开启时
CreateProcessW 使用 CREATE_SUSPENDED。调用方必须在管理绑定后恢复线程，
或在失败时终止进程。不要直接修改机器上的 Cargo 缓存。

上游升级时复核 cmdbuilder.rs 与 win/psuedocon.rs 的这两处扩展，
并重新运行 CodeGhost 的 ConPTY 实际进程测试。
