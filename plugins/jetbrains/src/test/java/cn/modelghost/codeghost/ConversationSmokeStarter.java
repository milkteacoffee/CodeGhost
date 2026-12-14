package cn.modelghost.codeghost;

import com.google.gson.JsonObject;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ApplicationStarter;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowManager;
import com.intellij.ui.jcef.JBCefBrowser;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import javax.swing.Timer;

/** 独立磁盘PC会话经真实JCEF、原生标签与最终CLI续做；模型仅连接本轮本机HTTP夹具。 */
public final class ConversationSmokeStarter implements ApplicationStarter {
    private Project project;
    private ToolWindow window;
    private String phase = "reference";
    private String installed = "";
    private String installedScript = "";
    private Timer timer;
    private int checks;
    private boolean finished;
    private boolean awaitingNewPanel;
    private final com.google.gson.JsonArray observations = new com.google.gson.JsonArray();
    @Override public boolean isHeadless() { return false; }

    @Override public void main(List<String> args) {
        try {
            ApplicationManager.getApplication().getService(Class.forName("com.intellij.util.net.internal.ProxyMigrationService"));
            var directory = Path.of(System.getProperty("codeghost.smoke.workspace"));
            Files.createDirectories(directory);
            CodeGhostSettings.getInstance().getState().executable = System.getenv("CODEGHOST_EXECUTABLE");
            com.intellij.ide.impl.TrustedPathsSettings.getInstance().addTrustedPath(directory.toString());
            com.intellij.openapi.util.registry.Registry.get("ide.experimental.ui.onboarding").setValue(false);
            var prefs = com.intellij.ide.util.PropertiesComponent.getInstance();
            prefs.setValue("experimental.ui.on.first.startup", "true");
            prefs.setValue("experimental.ui.onboarding.proposed.version", com.intellij.openapi.application.ApplicationInfo.getInstance()
                .getBuild().asStringWithoutProductCodeAndSnapshot());
            ApplicationManager.getApplication().executeOnPooledThread(() -> {
                try {
                    project = com.intellij.openapi.project.ex.ProjectManagerEx.getInstanceEx().openProject(directory,
                        com.intellij.ide.impl.OpenProjectTask.build().asNewProject().withProjectName("CodeGhost isolated conversation"));
                    if (project == null) { throw new AssertionError("独立项目未能打开"); }
                    ToolWindowManager.getInstance(project).invokeLater(() -> {
                        var frame = com.intellij.openapi.wm.WindowManager.getInstance().getFrame(project);
                        if (frame != null) { frame.setLocation(-3000, 0); }
                        window = ToolWindowManager.getInstance(project).getToolWindow("CodeGhost");
                        window.show(() -> { timer = new Timer(250, event -> tick()); timer.start(); });
                    });
                } catch (Throwable error) { finish(error); }
            });
            var timeout = new Timer(150000, event -> finish(new AssertionError("对话流程超时：" + phase)));
            timeout.setRepeats(false); timeout.start();
        } catch (Throwable error) { finish(error); }
    }

    private CodeGhostPanel current() {
        return (CodeGhostPanel) window.getContentManager().getSelectedContent().getComponent();
    }

    private void tick() {
        try {
            confirmFixtureDeletion();
            if (awaitingNewPanel) {
                if (!current().sessionId().isBlank()) { return; }
                awaitingNewPanel = false;
                check(current().sessionId().isBlank(), "可见新建标签入口创建全新会话标签");
            }
            String identity = phase + ":" + System.identityHashCode(current());
            var field = CodeGhostPanel.class.getDeclaredField("workbench"); field.setAccessible(true);
            var view = (WorkbenchView) field.get(current());
            if (view == null) { return; }
            var browserField = WorkbenchView.class.getDeclaredField("browser"); browserField.setAccessible(true);
            var browser = (JBCefBrowser) browserField.get(view);
            if (!identity.equals(installed)) {
                // 二级对话会重建浏览器，观察器随新视图重绑。
                browser.getJBCefClient().addDisplayHandler(new org.cef.handler.CefDisplayHandlerAdapter() {
                    @Override public boolean onConsoleMessage(org.cef.browser.CefBrowser source,
                        org.cef.CefSettings.LogSeverity level, String message, String origin, int line) {
                        if (!message.startsWith("__CG_SMOKE__")) { return false; }
                        var data = com.google.gson.JsonParser.parseString(message.substring(12)).getAsJsonObject();
                        ApplicationManager.getApplication().invokeLater(() -> accept(data)); return true;
                    }
                }, browser.getCefBrowser());
                String script = Files.readString(Path.of(System.getProperty("codeghost.smoke.script")));
                String callback = "window.__cgReport=value=>console.info('__CG_SMOKE__'+JSON.stringify(value));";
                installedScript = "if(document.querySelector('textarea')&&window.__cgFlowPhase!=='" + phase + "'){window.__cgFlowPhase='"
                    + phase + "';" + callback + "window.__cgSelectedSession=" + new com.google.gson.Gson().toJson(current().sessionId())
                    + ";window.__cgAutonomous=" + "fullauto".equals(System.getenv("CODEGHOST_SMOKE_PERMISSION"))
                    + ";window.__cgPhase='" + phase + "';" + script + "}";
                installed = identity;
            }
            browser.getCefBrowser().executeJavaScript(installedScript, "", 0);
        } catch (Throwable error) { finish(error); }
    }

    private void accept(JsonObject data) {
        if (finished) { return; }
        try {
            if (data.has("phase") && data.get("phase").getAsString().equals("reference-ready")) {
                exerciseFileReferences(); return;
            }
            if (data.has("error")) {
                var diagnostic = new JsonObject();
                for (String name : List.of("webReady", "discovering", "runtimeDiscoveryCompleted")) {
                    var field = CodeGhostPanel.class.getDeclaredField(name); field.setAccessible(true);
                    diagnostic.addProperty(name, field.getBoolean(current()));
                }
                var field = CodeGhostPanel.class.getDeclaredField("webQuery"); field.setAccessible(true);
                diagnostic.addProperty("queryActive", field.get(current()) != null);
                field = CodeGhostPanel.class.getDeclaredField("browser"); field.setAccessible(true);
                diagnostic.addProperty("browserBusy", ((WorkspaceBrowser) field.get(current())).busy());
                data.add("nativeDiagnostic", diagnostic);
            }
            if (data.has("phase") && data.get("phase").getAsString().equals("open")) {
                boolean historyClean = observations.asList().stream().map(item -> item.getAsJsonObject())
                    .anyMatch(item -> item.has("historyClean") && item.get("historyClean").getAsBoolean());
                data.addProperty("historyClean", historyClean);
            }
            observations.add(data.deepCopy());
            if (data.has("error")) { throw new AssertionError(data.get("error").getAsString()); }
            if (!data.get("phase").getAsString().equals(phase)) { return; }
            switch (phase) {
                case "reference" -> {
                    check(data.has("referencesVisible") && data.get("referencesVisible").getAsBoolean(), "原生文件菜单引用已在真实JCEF输入区显示并保留原草稿");
                    phase = "open";
                }
                case "open" -> {
                    check(observations.asList().stream().map(item -> item.getAsJsonObject()).anyMatch(item -> item.has("phase")
                        && item.get("phase").getAsString().equals("settings") && item.has("status")
                        && item.get("status").getAsString().equals("passed")), "真实JCEF设置保存、用量、项目与诊断通过本地核心");
                    check(data.has("historyClean") && data.get("historyClean").getAsBoolean(), "历史列表隐藏输入区与旧任务统计");
                    check(current().sessionId().equals("pc-resume-fixture"), "历史点击打开PC原会话");
                    check(window.getContentManager().getContentCount() == 1 && CodeGhostToolWindowFactory.conversations(project, selectedId()).size() == 2,
                        "PC历史在当前一级标签内的二级对话打开"); phase = "continue";
                }
                case "continue" -> {
                    check(current().sessionId().equals("pc-resume-fixture"), "续聊保持原会话ID");
                    if ("fullauto".equals(System.getenv("CODEGHOST_SMOKE_PERMISSION"))) {
                        check(CodeGhostSettings.getInstance().getState().permissionMode.equals("fullauto"), "可见菜单自主模式已保存到宿主配置");
                    }
                    check(!current().isRunning(), "模型与工具完成后任务正常收尾"); phase = "rename";
                }
                case "rename" -> {
                    var selected = CodeGhostToolWindowFactory.conversations(project, selectedId()).asList().stream()
                        .map(item -> item.getAsJsonObject()).filter(item -> item.get("selected").getAsBoolean()).findFirst().orElseThrow();
                    check(selected.get("label").getAsString().equals("PC与插件同步名称")
                        && !window.getContentManager().getSelectedContent().getDisplayName().equals("PC与插件同步名称"), "共享对话改名不覆盖一级标签名称");
                    String id = selectedId();
                    CodeGhostToolWindowFactory.openPanel(project, true);
                    CodeGhostToolWindowFactory.selectPanel(project, id, false);
                    CodeGhostToolWindowFactory.panelAction(project, "moveRight", id, "");
                    check(CodeGhostToolWindowFactory.panels(project).get(1).getAsJsonObject().get("selected").getAsBoolean(), "真实标签右移且不销毁面板");
                    CodeGhostToolWindowFactory.panelAction(project, "moveLeft", id, "");
                    check(CodeGhostToolWindowFactory.panels(project).get(0).getAsJsonObject().get("selected").getAsBoolean(), "真实标签左移");
                    var field = CodeGhostPanel.class.getDeclaredField("workbench"); field.setAccessible(true);
                    var view = (WorkbenchView) field.get(current());
                    var browserField = WorkbenchView.class.getDeclaredField("browser"); browserField.setAccessible(true);
                    var browser = (JBCefBrowser) browserField.get(view);
                    awaitingNewPanel = true; phase = "fresh";
                    browser.getCefBrowser().executeJavaScript("document.querySelector('button[aria-label=\"新建标签页\"]').click()", "", 0);
                }
                case "fresh" -> {
                    check(!current().sessionId().isBlank() && !current().sessionId().equals("pc-resume-fixture"), "新标签实际执行并获得独立会话ID");
                    check(!current().isRunning(), "新会话实际执行完成"); phase = "delete";
                }
                case "delete" -> { check(current().sessionId().isBlank(), "删除共享会话解除当前标签绑定"); finish(null); }
                default -> throw new AssertionError("未知验收阶段");
            }
        } catch (Throwable error) { finish(error); }
    }

    private String selectedId() {
        for (var item : CodeGhostToolWindowFactory.panels(project)) {
            if (item.getAsJsonObject().get("selected").getAsBoolean()) { return item.getAsJsonObject().get("id").getAsString(); }
        }
        throw new AssertionError("缺少选中标签");
    }

    /** 独立合成文件经真实ActionManager和面板，不访问用户文件树或执行模型。 */
    private void exerciseFileReferences() throws Exception {
        var manager = com.intellij.openapi.actionSystem.ActionManager.getInstance();
        var action = manager.getAction("CodeGhost.SendFiles");
        check(action instanceof SendFilesAction, "原生文件引用动作已注册");
        var root = Path.of(project.getBasePath());
        var file = Files.writeString(root.resolve("引用示例 file.ts"), "export const local = true;\n");
        var folder = Files.createDirectories(root.resolve("引用目录"));
        var filesystem = com.intellij.openapi.vfs.LocalFileSystem.getInstance();
        var virtualFile = filesystem.refreshAndFindFileByNioFile(file);
        var virtualFolder = filesystem.refreshAndFindFileByNioFile(folder);
        check(virtualFile != null && virtualFolder != null, "合成文件和目录已进入IDE文件系统");
        var context = com.intellij.openapi.actionSystem.impl.SimpleDataContext.builder()
            .add(com.intellij.openapi.actionSystem.CommonDataKeys.PROJECT, project)
            .add(com.intellij.openapi.actionSystem.CommonDataKeys.VIRTUAL_FILE_ARRAY,
                new com.intellij.openapi.vfs.VirtualFile[] { virtualFile, virtualFolder }).build();
        var event = com.intellij.openapi.actionSystem.AnActionEvent.createFromDataContext("ProjectViewPopup", null, context);
        var menu = (com.intellij.openapi.actionSystem.ActionGroup) manager.getAction("ProjectViewPopupMenu");
        check(java.util.Arrays.asList(menu.getChildren(event)).contains(action), "项目树真实右键菜单包含引用动作");
        var tabs = (com.intellij.openapi.actionSystem.ActionGroup) manager.getAction("EditorTabPopupMenu");
        check(java.util.Arrays.asList(tabs.getChildren(event)).contains(action), "编辑器标签真实右键菜单包含引用动作");
        action.update(event);
        check(event.getPresentation().isEnabledAndVisible(), "多选本地文件和目录可引用");
        check(action.getActionUpdateThread() == com.intellij.openapi.actionSystem.ActionUpdateThread.BGT, "文件菜单更新不占用EDT查询磁盘");
        var empty = com.intellij.openapi.actionSystem.AnActionEvent.createFromDataContext("ProjectViewPopup", null,
            com.intellij.openapi.actionSystem.impl.SimpleDataContext.getProjectContext(project));
        action.update(empty); check(!empty.getPresentation().isVisible(), "无文件选择不显示无效入口");
        var excessive = com.intellij.openapi.actionSystem.impl.SimpleDataContext.builder()
            .add(com.intellij.openapi.actionSystem.CommonDataKeys.PROJECT, project)
            .add(com.intellij.openapi.actionSystem.CommonDataKeys.VIRTUAL_FILE_ARRAY,
                java.util.Collections.nCopies(ContextDraft.MAX_REFERENCES + 1, virtualFile).toArray(com.intellij.openapi.vfs.VirtualFile[]::new)).build();
        var overflow = com.intellij.openapi.actionSystem.AnActionEvent.createFromDataContext("ProjectViewPopup", null, excessive);
        action.update(overflow); check(!overflow.getPresentation().isEnabled(), "超过引用上限的选择不可执行");
        var single = com.intellij.openapi.actionSystem.impl.SimpleDataContext.builder()
            .add(com.intellij.openapi.actionSystem.CommonDataKeys.PROJECT, project)
            .add(com.intellij.openapi.actionSystem.CommonDataKeys.VIRTUAL_FILE, virtualFile).build();
        var singleEvent = com.intellij.openapi.actionSystem.AnActionEvent.createFromDataContext("EditorTabPopup", null, single);
        action.update(singleEvent); check(singleEvent.getPresentation().isEnabled(), "编辑器标签单文件上下文可引用");
        var outside = filesystem.refreshAndFindFileByNioFile(Files.writeString(root.getParent().resolve("outside-reference.ts"), "outside"));
        var foreign = com.intellij.openapi.actionSystem.impl.SimpleDataContext.builder()
            .add(com.intellij.openapi.actionSystem.CommonDataKeys.PROJECT, project)
            .add(com.intellij.openapi.actionSystem.CommonDataKeys.VIRTUAL_FILE, outside).build();
        var foreignEvent = com.intellij.openapi.actionSystem.AnActionEvent.createFromDataContext("ProjectViewPopup", null, foreign);
        action.update(foreignEvent); check(!foreignEvent.getPresentation().isEnabled(), "项目外文件不能经右键扩展上下文范围");
        action.actionPerformed(event);
        action.actionPerformed(event);
    }

    private void confirmFixtureDeletion() {
        if (!phase.equals("delete")) { return; }
        for (var candidate : java.awt.Window.getWindows()) {
            if (candidate instanceof javax.swing.JDialog dialog && dialog.isShowing() && dialog.getTitle().equals("确认操作")) {
                clickConfirmation(dialog);
            }
        }
    }

    private com.intellij.openapi.actionSystem.AnAction findNewAction(java.awt.Container root) {
        for (var child : root.getComponents()) {
            if (child instanceof com.intellij.openapi.actionSystem.impl.ActionButton button
                && "新建标签页".equals(button.getAction().getTemplatePresentation().getText())) { return button.getAction(); }
            if (child instanceof java.awt.Container nested) {
                var found = findNewAction(nested); if (found != null) { return found; }
            }
        }
        return null;
    }

    private void clickConfirmation(java.awt.Container root) {
        for (var child : root.getComponents()) {
            if (child instanceof javax.swing.JButton button && List.of("Yes", "是", "确定").contains(button.getText())) { button.doClick(); return; }
            if (child instanceof java.awt.Container nested) { clickConfirmation(nested); }
        }
    }

    private void check(boolean condition, String label) { if (!condition) { throw new AssertionError(label); } checks++; }
    private void finish(Throwable error) {
        if (finished) { return; } finished = true;
        if (timer != null) { timer.stop(); }
        var report = new JsonObject(); report.addProperty("exitCode", error == null ? 0 : 6);
        report.addProperty("realContentManager", true); report.addProperty("realJcef", true); report.addProperty("checks", checks);
        report.addProperty("phase", phase); report.add("observations", observations);
        if (error != null) { report.addProperty("error", error.toString()); error.printStackTrace(); }
        try { Files.writeString(Path.of(System.getProperty("codeghost.smoke.report")), report.toString()); }
        catch (Exception failure) { failure.printStackTrace(); }
        if (project != null) {
            var frame = com.intellij.openapi.wm.WindowManager.getInstance().getFrame(project);
            if (frame != null) { frame.dispose(); }
        }
        // EDT须先返回，IDE索引关闭钩子才能取得读锁。
        new Thread(() -> System.exit(error == null ? 0 : 6), "codeghost-smoke-exit").start();
    }
}
