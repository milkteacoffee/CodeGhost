#[derive(Clone, Copy)]
pub(super) enum LabelOperation {
    Read,
    Grant,
    Restore,
}

pub(super) fn workspace_label_error(operation: LabelOperation, code: u32) -> String {
    const ACCESS_DENIED: u32 = 5;
    const PRIVILEGE_NOT_HELD: u32 = 1314;
    let action = match operation {
        LabelOperation::Read => "无法读取工作区完整性标签",
        LabelOperation::Grant => "无法授权工作区完整性标签",
        LabelOperation::Restore => {
            return format!("SANDBOX_WORKSPACE_RESTORE_FAILED: 工作区完整性标签恢复失败：错误码 {code}。标签恢复未确认，请暂停该目录的后续命令并联系管理员核对；这不代表命令未执行或文件已回滚。");
        }
    };
    let reason = match code {
        ACCESS_DENIED | PRIVILEGE_NOT_HELD => "Windows 权限或安全策略拒绝访问/调整目录的沙箱写入标签",
        _ => "原因未确定，请保留错误码排查",
    };
    format!("SANDBOX_WORKSPACE_PREPARATION_FAILED: {action}：错误码 {code}。命令尚未启动（不是模型或网络故障）。{reason}。请在自己有权限的本地项目目录重试，或联系管理员检查目录权限/安全策略。CodeGhost 不会自动提权，不会自动修改普通访问权限，也不会自动关闭沙箱。")
}

pub(super) fn failed_workspace_grant(code: u32, restoration: Result<(), String>) -> String {
    let original = workspace_label_error(LabelOperation::Grant, code);
    match restoration {
        Ok(()) => original,
        Err(error) => format!("{original}；{error}"),
    }
}

#[cfg(test)]
mod tests {
    use super::{failed_workspace_grant, workspace_label_error, LabelOperation};

    #[test]
    fn displayed_diagnostics_do_not_contain_patch_or_indentation_artifacts() {
        for operation in [LabelOperation::Read, LabelOperation::Grant, LabelOperation::Restore] {
            for code in [5, 1314, 123] {
                let message = workspace_label_error(operation, code);
                assert!(!message.contains('+'));
                assert!(!message.contains("  "));
            }
        }
    }

    #[test]
    fn denied_preparation_has_an_action_without_claiming_a_network_failure() {
        for operation in [LabelOperation::Read, LabelOperation::Grant] {
            let message = workspace_label_error(operation, 5);
            assert!(message.starts_with("SANDBOX_WORKSPACE_PREPARATION_FAILED:"));
            assert!(message.contains("错误码 5"));
            assert!(message.contains("命令尚未启动"));
            assert!(message.contains("不是模型或网络故障"));
            assert!(message.contains("本地项目目录"));
            assert!(message.contains("管理员"));
            assert!(message.contains("不会自动提权"));
            assert!(message.contains("不会自动修改普通访问权限"));
            assert!(message.contains("不会自动关闭沙箱"));
        }
    }

    #[test]
    fn missing_privilege_keeps_the_exact_native_code() {
        let message = workspace_label_error(LabelOperation::Grant, 1314);
        assert!(message.contains("错误码 1314"));
        assert!(message.contains("权限或安全策略"));
        assert!(message.contains("命令尚未启动"));
    }

    #[test]
    fn unknown_errors_do_not_invent_a_permission_diagnosis() {
        let message = workspace_label_error(LabelOperation::Read, 123);
        assert!(message.contains("无法读取"));
        assert!(message.contains("错误码 123"));
        assert!(message.contains("原因未确定"));
        assert!(!message.contains("权限或安全策略拒绝"));
    }

    #[test]
    fn restoration_error_never_claims_no_execution_or_rollback() {
        let message = workspace_label_error(LabelOperation::Restore, 5);
        assert!(message.starts_with("SANDBOX_WORKSPACE_RESTORE_FAILED:"));
        assert!(message.contains("工作区完整性标签恢复失败"));
        assert!(message.contains("恢复未确认"));
        assert!(message.contains("暂停"));
        assert!(message.contains("不代表命令未执行或文件已回滚"));
        assert!(!message.contains("命令尚未启动"));
    }

    #[test]
    fn failed_grant_preserves_the_original_and_failed_restoration() {
        let restore = workspace_label_error(LabelOperation::Restore, 1314);
        let message = failed_workspace_grant(5, Err(restore));
        assert!(message.contains("错误码 5"));
        assert!(message.contains("错误码 1314"));
        assert!(message.contains("恢复未确认"));
        assert!(message.contains("命令尚未启动"));
    }

    #[test]
    fn failed_grant_does_not_fabricate_a_restoration_failure() {
        let message = failed_workspace_grant(5, Ok(()));
        assert!(!message.contains("SANDBOX_WORKSPACE_RESTORE_FAILED"));
        assert!(!message.contains("恢复未确认"));
        assert!(!message.contains("恢复成功"));
    }
}
