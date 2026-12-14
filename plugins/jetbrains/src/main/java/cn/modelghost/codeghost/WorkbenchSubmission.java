package cn.modelghost.codeghost;

import java.util.Objects;

/** 等待运行程序期间保存本次发送的归属；此记录不授予运行或文件权限。 */
public record WorkbenchSubmission(String id, String text, long deadline, String context) {
    public static void requireBinding(String expectedSession, String expectedWorkspace,
                                      String session, String workspace) {
        if (!Objects.equals(expectedSession, session) || !Objects.equals(expectedWorkspace, workspace)) {
            throw new IllegalArgumentException("会话或项目已变化，任务未发送，输入已保留。");
        }
    }

    public void requireCurrent(String currentContext, String draft) {
        if (!context.equals(currentContext) || !text.equals(draft)) {
            throw new IllegalArgumentException("任务上下文或输入已变化，本次未发送，请确认后重试。");
        }
    }
}
