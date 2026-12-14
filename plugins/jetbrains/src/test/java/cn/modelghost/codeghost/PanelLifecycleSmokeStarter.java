package cn.modelghost.codeghost;

import com.google.gson.JsonObject;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ApplicationStarter;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.project.ProjectManager;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowAnchor;
import com.intellij.openapi.wm.ToolWindowManager;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import javax.swing.JFrame;
import javax.swing.Timer;

/** 在隔离 IDEA 中直接操作真实 ContentManager，检查全部面板的新增、关闭与恢复。 */
public final class PanelLifecycleSmokeStarter implements ApplicationStarter {
    private Project project;
    private ToolWindow window;
    private JFrame frame;
    private int checks;
    private String originalId;
    private String secondId;
    @Override public boolean isHeadless() { return false; }
    @Override public void main(List<String> args) {
        try {
            ApplicationManager.getApplication().getService(Class.forName("com.intellij.util.net.internal.ProxyMigrationService"));
            var directory = Path.of(System.getProperty("codeghost.smoke.workspace")); Files.createDirectories(directory);
            CodeGhostSettings.getInstance().getState().executable = System.getenv("CODEGHOST_EXECUTABLE");
            com.intellij.ide.impl.TrustedPathsSettings.getInstance().addTrustedPath(directory.toString());
            // 全新隔离配置跳过 IDE 首次使用导览，不改动用户 IDE 配置。
            var preferences = com.intellij.ide.util.PropertiesComponent.getInstance();
            com.intellij.openapi.util.registry.Registry.get("ide.experimental.ui.onboarding").setValue(false);
            preferences.setValue("experimental.ui.on.first.startup", "true");
            preferences.setValue("experimental.ui.onboarding.proposed.version", com.intellij.openapi.application.ApplicationInfo.getInstance()
                .getBuild().asStringWithoutProductCodeAndSnapshot());
            ApplicationManager.getApplication().executeOnPooledThread(() -> {
                try {
                    project = com.intellij.openapi.project.ex.ProjectManagerEx.getInstanceEx().openProject(directory,
                        com.intellij.ide.impl.OpenProjectTask.build().asNewProject().withProjectName("CodeGhost panel lifecycle"));
                    if (project == null) { throw new AssertionError("隔离项目未能打开"); }
                    ToolWindowManager.getInstance(project).invokeLater(() -> {
                        frame = com.intellij.openapi.wm.WindowManager.getInstance().getFrame(project);
                        if (frame != null) { frame.setLocation(-3000, 0); }
                        window = ToolWindowManager.getInstance(project).getToolWindow("CodeGhost");
                        window.show(this::exercise);
                    });
                } catch (Throwable error) { finish(error); }
            });
            var timeout = new Timer(70000, event -> {
                Thread.getAllStackTraces().forEach((thread, stack) -> {
                    if (java.util.Arrays.stream(stack).anyMatch(item -> item.getClassName().contains("ProjectManager") || item.getClassName().contains("Trusted"))) {
                        System.err.println(thread.getName() + " " + java.util.Arrays.toString(stack));
                    }
                });
                finish(new AssertionError("隔离项目检查超时"));
            }); timeout.setRepeats(false); timeout.start();
        } catch (Throwable error) { finish(error); }
    }
    private void exercise() {
        try {
            check(window.getContentManager().canCloseContents(), "原生管理器允许关闭");
            originalId = currentId();
            check(!window.getContentManager().getSelectedContent().isCloseable(), "最后一级标签隐藏关闭入口");
            check(!window.getContentManager().removeContent(window.getContentManager().getSelectedContent(), true), "宿主直接关闭最后标签也被拦截");
            web("draft", "text", "一级标签中的原草稿");
            var original = state(originalId);
            var context = com.intellij.openapi.actionSystem.impl.SimpleDataContext.getSimpleContext(
                com.intellij.openapi.actionSystem.PlatformDataKeys.TOOL_WINDOW, window,
                com.intellij.openapi.actionSystem.impl.SimpleDataContext.getProjectContext(project));
            var menuEvent = com.intellij.openapi.actionSystem.AnActionEvent.createFromDataContext("ToolWindowContextMenu", null, context);
            var menu = (CodeGhostTabActions) com.intellij.openapi.actionSystem.ActionManager.getInstance().getAction("CodeGhost.TabActions");
            check(menu != null && java.util.Arrays.stream(menu.getChildren(menuEvent)).anyMatch(action ->
                "复制标签页".equals(action.getTemplatePresentation().getText())), "真实IDE原生右键菜单注册标签复制操作");
            CodeGhostToolWindowFactory.panelAction(project, "duplicate", originalId, "");
            String copiedId = currentId();
            check(!copiedId.equals(originalId) && state(copiedId).draft.equals("一级标签中的原草稿"), "复制一级标签保留未发送草稿并使用独立身份");
            CodeGhostToolWindowFactory.selectPanel(project, copiedId, true);
            CodeGhostToolWindowFactory.selectPanel(project, originalId, false);
            CodeGhostToolWindowFactory.openConversation(project, originalId, "", "");
            var child = ConversationLifecycle.active(original);
            check(child != original && window.getContentManager().getContentCount() == 1, "新建二级对话不新增一级标签");
            web("draft", "text", "二级独立草稿");
            CodeGhostToolWindowFactory.openConversation(project, originalId, original.conversationId, "");
            check(ConversationLifecycle.active(original) == original && original.draft.equals("一级标签中的原草稿") && child.draft.equals("二级独立草稿"), "真实视图切换保留两份草稿");
            CodeGhostToolWindowFactory.conversationAction(project, originalId, "move", child.conversationId, original.conversationId);
            check(ConversationLifecycle.entries(original).getFirst() == child, "二级对话可在一级标签内重排");
            CodeGhostToolWindowFactory.conversationAction(project, originalId, "close", child.conversationId, "");
            check(!child.conversationOpen && child.draft.equals("二级独立草稿"), "关闭二级窗口保留草稿");
            CodeGhostToolWindowFactory.conversationAction(project, originalId, "reopen", "", "");
            check(ConversationLifecycle.active(original) == child && child.draft.equals("二级独立草稿"), "真实IDE恢复二级草稿");
            CodeGhostToolWindowFactory.openConversation(project, originalId, original.conversationId, "");
            web("draft", "text", "主面板保留的草稿");
            web("newPanel", "id", "create-ack");
            secondId = currentId();
            check(!originalId.equals(secondId) && window.getContentManager().getContentCount() == 2, "网页新建实际增加原生面板");
            check(state(secondId).draft.isBlank(), "新窗口不带入主窗口草稿");
            check(window.getContentUiType() == com.intellij.openapi.wm.ToolWindowContentUiType.TABBED, "只使用原生标签布局");
            check(com.intellij.openapi.wm.impl.content.ToolWindowContentUi.isTabsReorderingAllowed(window), "原生标签允许拖动重排");
            var moving = window.getContentManager().getSelectedContent();
            moving.putUserData(com.intellij.ui.content.Content.TEMPORARY_REMOVED_KEY, true);
            window.getContentManager().removeContent(moving, false); window.getContentManager().addContent(moving, 0);
            moving.putUserData(com.intellij.ui.content.Content.TEMPORARY_REMOVED_KEY, null);
            window.getContentManager().setSelectedContent(moving);
            check(state(secondId).panelOpen && window.getContentManager().getContentCount() == 2, "拖动重排不触发关闭或销毁");
            CodeGhostToolWindowFactory.panels(project);
            check(project.getService(CodeGhostProjectState.class).getState().panelOrder.getFirst().equals(secondId), "重排顺序保存在项目标签状态");
            CodeGhostToolWindowFactory.panelAction(project, "rename", secondId, "测试窗口");
            check(window.getContentManager().getSelectedContent().getDisplayName().equals("测试窗口"), "重命名实际更新原生标签");
            CodeGhostToolWindowFactory.selectPanel(project, originalId, false);
            check(currentId().equals(originalId), "选择定位到原面板");
            CodeGhostToolWindowFactory.selectPanel(project, originalId, true);
            check(!state(originalId).panelOpen && state(originalId).draft.equals("主面板保留的草稿"), "主面板可关闭并保存草稿");
            check(window.getContentManager().getContentCount() == 1, "关闭主面板实际移除内容");
            web("newPanel", "id", "create-second");
            String third = currentId();
            check(!third.equals(originalId) && !third.equals(secondId) && state(third).draft.isBlank(), "关闭后新建是全新窗口");
            CodeGhostToolWindowFactory.panelAction(project, "closeOthers", third, "");
            check(window.getContentManager().getContentCount() == 1, "批量关闭其他窗口");
            boolean rejectedLast = false;
            try { CodeGhostToolWindowFactory.selectPanel(project, third, true); }
            catch (IllegalArgumentException expected) { rejectedLast = true; }
            check(rejectedLast && currentId().equals(third), "关闭最后一级标签被拒绝且不替换其身份");
            var later = new Timer(800, event -> verifyLastClosed()); later.setRepeats(false); later.start();
        } catch (Throwable error) { finish(error); }
    }
    private void verifyLastClosed() {
        try {
            check(window.getContentManager().getContentCount() == 1 && !window.getContentManager().getSelectedContent().isCloseable(), "最后一级标签持续保留且不可关闭");
            CodeGhostToolWindowFactory.panelAction(project, "reopen", "", "");
            check(state(currentId()).draft.equals("主面板保留的草稿"), "恢复最近有内容窗口保留原草稿");
            for (var item : CodeGhostToolWindowFactory.panels(project)) { check(item.getAsJsonObject().get("closeable").getAsBoolean(), "全部标签都有关闭能力"); }
            boolean rejected = false;
            try { CodeGhostToolWindowFactory.selectPanel(project, "other-project-id", true); }
            catch (IllegalArgumentException expected) { rejected = true; }
            check(rejected, "拒绝不存在的面板身份");
            check(CodeGhostToolWindowFactory.processes(project).isEmpty(), "无任务不虚构进程");
            rejected = false;
            try { CodeGhostToolWindowFactory.stopProcess(project, currentId(), "stale-request"); }
            catch (IllegalArgumentException expected) { rejected = true; }
            check(rejected, "拒绝过期的任务停止身份");
            rejected = false;
            try { CodeGhostToolWindowFactory.panelAction(project, "closeOthers", "other-project-id", ""); }
            catch (IllegalArgumentException expected) { rejected = true; }
            check(rejected && window.getContentManager().getContentCount() == 2, "无效窗口不能触发批量关闭");
            CodeGhostToolWindowFactory.openSession(project, "branch-fixture", "分支草稿", false, false);
            check(state(currentId()).sessionId.equals("branch-fixture") && state(currentId()).draft.equals("分支草稿"), "分支绑定独立标签且保留草稿");
            var visible = window.getContentManager().getSelectedContent().getComponent();
            check(javax.swing.SwingUtilities.isDescendingFrom(visible, window.getContentManager().getComponent()),
                "选中对话组件实际挂载在IDE内容容器中");
            finish(null);
        } catch (Throwable error) { finish(error); }
    }
    private CodeGhostProjectState.Data state(String id) {
        var root = project.getService(CodeGhostProjectState.class).getState();
        if (root.panelId.equals(id)) { return root; }
        return root.panels.stream().filter(item -> item.panelId.equals(id)).findFirst().orElseThrow();
    }
    private String currentId() {
        for (var item : CodeGhostToolWindowFactory.panels(project)) {
            if (item.getAsJsonObject().get("selected").getAsBoolean()) { return item.getAsJsonObject().get("id").getAsString(); }
        }
        throw new AssertionError("没有选中窗口");
    }
    private void web(String type, String key, String value) throws Exception {
        var content = window.getContentManager().getSelectedContent();
        var method = CodeGhostPanel.class.getDeclaredMethod("webMessage", JsonObject.class); method.setAccessible(true);
        var message = new JsonObject(); message.addProperty("type", type); message.addProperty(key, value); method.invoke(content.getComponent(), message);
    }
    private void check(boolean condition, String label) { if (!condition) { throw new AssertionError(label); } checks++; }
    private void finish(Throwable error) {
        var report = new JsonObject(); report.addProperty("exitCode", error == null ? 0 : 6);
        report.addProperty("realContentManager", true); report.addProperty("checks", checks);
        if (error != null) { report.addProperty("error", error.toString()); error.printStackTrace(); }
        try { Files.writeString(Path.of(System.getProperty("codeghost.smoke.report")), report.toString()); }
        catch (Exception failure) { failure.printStackTrace(); }
        if (frame != null) { frame.dispose(); }
        // EDT须先返回，IDE索引关闭钩子才能取得读锁。
        new Thread(() -> System.exit(error == null ? 0 : 6), "codeghost-smoke-exit").start();
    }
}
