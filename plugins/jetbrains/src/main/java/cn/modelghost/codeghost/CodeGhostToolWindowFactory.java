package cn.modelghost.codeghost;

import com.intellij.openapi.project.DumbAware;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowFactory;
import com.intellij.openapi.wm.ToolWindowManager;
import com.intellij.ui.content.ContentFactory;
import com.intellij.ui.content.ContentManagerListener;
import com.intellij.ui.content.ContentManagerEvent;
import com.intellij.openapi.util.Key;
import com.intellij.openapi.wm.ToolWindowContentUiType;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import org.jetbrains.annotations.NotNull;

public final class CodeGhostToolWindowFactory implements ToolWindowFactory, DumbAware {
    private static final Key<String> PANEL_ID = Key.create("codeghost.panel.id");
    public static String panelId(com.intellij.ui.content.Content content) {
        String id = content.getUserData(PANEL_ID);
        if (id == null) { throw new IllegalArgumentException("标签不属于 CodeGhost"); }
        return id;
    }
    @Override
    public void createToolWindowContent(@NotNull Project project, @NotNull ToolWindow toolWindow) {
        // 仅保留 IDE 原生标签，关闭、拖动和键盘操作遵循宿主交互。
        toolWindow.setContentUiType(ToolWindowContentUiType.TABBED, null);
        com.intellij.openapi.wm.impl.content.ToolWindowContentUi.setAllowTabsReordering(toolWindow, true);
        toolWindow.setToHideOnEmptyContent(false);
        toolWindow.setTitleActions(java.util.List.of());
        toolWindow.getContentManager().addContentManagerListener(new ContentManagerListener() {
            @Override public void selectionChanged(@NotNull ContentManagerEvent event) {
                var selected = toolWindow.getContentManager().getSelectedContent();
                project.putUserData(CodeGhostPanel.KEY, selected != null && selected.getComponent() instanceof CodeGhostPanel panel ? panel : null);
                if (selected != null) { project.getService(CodeGhostProjectState.class).getState().selectedPanelId = selected.getUserData(PANEL_ID); }
            }
            @Override public void contentRemoveQuery(@NotNull ContentManagerEvent event) {
                if (Boolean.TRUE.equals(event.getContent().getUserData(com.intellij.ui.content.Content.TEMPORARY_REMOVED_KEY))) { return; }
                if (toolWindow.getContentManager().getContentCount() <= 1) { event.consume(); return; }
                if (event.getContent().getComponent() instanceof CodeGhostPanel panel) {
                    if (!panel.confirmClose()) { event.consume(); return; }
                    var state = primaryState(project, event.getContent().getUserData(PANEL_ID));
                    state.panelOpen = false; state.closedAt = System.currentTimeMillis();
                }
            }
            @Override public void contentRemoved(@NotNull ContentManagerEvent event) {
                if (Boolean.TRUE.equals(event.getContent().getUserData(com.intellij.ui.content.Content.TEMPORARY_REMOVED_KEY))) { return; }
                updateCloseable(toolWindow);
                if (!toolWindow.getContentManager().isEmpty()) { return; }
                if (!project.isDisposed() && !toolWindow.isDisposed()) { openPanel(project, true); }
            }
        });
        var saved = project.getService(CodeGhostProjectState.class).getState();
        String selected = saved.selectedPanelId;
        for (var state : PanelLifecycle.open(saved)) { createPanel(project, toolWindow, state, true); }
        if (toolWindow.getContentManager().isEmpty()) { addPanel(project, toolWindow, true); }
        for (var content : toolWindow.getContentManager().getContents()) {
            if (selected.equals(content.getUserData(PANEL_ID))) { toolWindow.getContentManager().setSelectedContent(content); break; }
        }
    }

    public static void openPanel(Project project, boolean independent) {
        var window = ToolWindowManager.getInstance(project).getToolWindow("CodeGhost");
        if (window == null || project.isDisposed()) { throw new IllegalArgumentException("CodeGhost 工具窗口尚未准备好，请重新打开。"); }
        addPanel(project, window, independent); window.show();
    }

    private static void addPanel(Project project, ToolWindow window, boolean independent) {
        var saved = project.getService(CodeGhostProjectState.class).getState();
        var state = PanelLifecycle.create(saved);
        if (window.getContentManager().getSelectedContent() != null
            && window.getContentManager().getSelectedContent().getComponent() instanceof CodeGhostPanel source) { source.copyRoute(state); }
        createPanel(project, window, state, independent);
    }

    private static void createPanel(Project project, ToolWindow window, CodeGhostProjectState.Data state, boolean independent) {
        var selected = ConversationLifecycle.active(state); selected.panelOpen = true;
        var panel = new CodeGhostPanel(project, selected, () -> openPanel(project, true));
        state.panelOpen = true;
        var content = ContentFactory.getInstance().createContent(panel, PanelLifecycle.title(state), false);
        content.putUserData(PANEL_ID, state.panelId);
        content.setDisposer(panel);
        content.setCloseable(true);
        window.getContentManager().addContent(content);
        window.getContentManager().setSelectedContent(content);
        updateCloseable(window);
    }

    /** 只投影当前项目的原生面板，不向其他项目或面板共享会话内容。 */
    public static JsonArray panels(Project project) {
        var result = new JsonArray();
        var window = ToolWindowManager.getInstance(project).getToolWindow("CodeGhost");
        var manager = window == null ? null : window.getContentManagerIfCreated();
        if (manager == null) { return result; }
        for (var content : manager.getContents()) {
            String id = content.getUserData(PANEL_ID);
            if (id == null) { continue; }
            var item = new JsonObject(); item.addProperty("id", id); item.addProperty("label", content.getDisplayName());
            item.addProperty("selected", content == manager.getSelectedContent());
            item.addProperty("closeable", content.isCloseable()); result.add(item);
            if (content.getComponent() instanceof CodeGhostPanel panel) {
                item.addProperty("running", panel.isRunning()); item.addProperty("sessionId", panel.sessionId());
            }
        }
        project.getService(CodeGhostProjectState.class).getState().panelOrder = result.asList().stream()
            .map(item -> item.getAsJsonObject().get("id").getAsString()).toList();
        return result;
    }

    /** 分支在独立原生标签中打开；未发送文本只写入该标签草稿。 */
    public static void openSession(Project project, String sessionId, String draft, boolean retry, boolean reattach) {
        if (!sessionId.matches("[A-Za-z0-9_-]{1,256}") || draft.length() > 131072) { throw new IllegalArgumentException("会话身份无效"); }
        var window = ToolWindowManager.getInstance(project).getToolWindow("CodeGhost");
        if (window == null) { throw new IllegalArgumentException("工具窗口尚未准备好"); }
        if (draft.isBlank() && !retry && !reattach) {
            for (var content : window.getContentManager().getContents()) {
                if (content.getComponent() instanceof CodeGhostPanel panel && panel.sessionId().equals(sessionId)) {
                    window.getContentManager().setSelectedContent(content); window.show(); return;
                }
            }
            var selected = window.getContentManager().getSelectedContent();
            if (selected != null && selected.getComponent() instanceof CodeGhostPanel) {
                openConversation(project, selected.getUserData(PANEL_ID), "", sessionId); return;
            }
        }
        var state = PanelLifecycle.create(project.getService(CodeGhostProjectState.class).getState());
        if (window.getContentManager().getSelectedContent() != null
            && window.getContentManager().getSelectedContent().getComponent() instanceof CodeGhostPanel source) { source.copyRoute(state); }
        state.sessionId = sessionId; state.draft = draft;
        createPanel(project, window, state, true);
        ((CodeGhostPanel) window.getContentManager().getSelectedContent().getComponent()).prepareBranch(retry, reattach);
    }

    public static void sessionTitle(Project project, String panelId, String title) {
        var window = ToolWindowManager.getInstance(project).getToolWindow("CodeGhost");
        if (window == null || window.getContentManagerIfCreated() == null) { return; }
        for (var content : window.getContentManager().getContents()) {
            var primary = primaryState(project, content.getUserData(PANEL_ID));
            if (ConversationLifecycle.entries(primary).stream().anyMatch(item -> item.panelId.equals(panelId))) {
                content.setDisplayName(PanelLifecycle.title(primary)); return;
            }
        }
    }

    /** 面板身份必须在当前项目目录中存在，关闭仍经过原来的运行与草稿确认。 */
    public static void selectPanel(Project project, String id, boolean close) {
        var window = ToolWindowManager.getInstance(project).getToolWindow("CodeGhost");
        var manager = window == null ? null : window.getContentManagerIfCreated();
        if (manager != null) {
            for (var content : manager.getContents()) {
                if (!id.equals(content.getUserData(PANEL_ID))) { continue; }
                if (!close) { manager.setSelectedContent(content); return; }
                if (manager.getContentCount() <= 1) { throw new IllegalArgumentException("至少保留一个标签页，可在标签内新建对话。"); }
                if (content.isCloseable()) { manager.removeContent(content, true); return; }
            }
        }
        throw new IllegalArgumentException("会话面板已关闭，请重新选择");
    }

    /** 批量关闭仍逐个经过原生确认，取消即停止；重开不会清空已保留的草稿。 */
    public static void panelAction(Project project, String action, String id, String label) {
        var window = ToolWindowManager.getInstance(project).getToolWindow("CodeGhost");
        if (window == null) { throw new IllegalArgumentException("工具窗口尚未准备好。"); }
        var saved = project.getService(CodeGhostProjectState.class).getState();
        if (action.equals("reopen")) { createPanel(project, window, PanelLifecycle.reopen(saved), true); return; }
        var manager = window.getContentManager();
        if (action.equals("moveBefore")) {
            var contents = manager.getContents();
            var source = java.util.Arrays.stream(contents).filter(item -> id.equals(item.getUserData(PANEL_ID))).findFirst()
                .orElseThrow(() -> new IllegalArgumentException("源标签已关闭"));
            var target = java.util.Arrays.stream(contents).filter(item -> label.equals(item.getUserData(PANEL_ID))).findFirst()
                .orElseThrow(() -> new IllegalArgumentException("目标标签已关闭"));
            if (source == target) { return; }
            source.putUserData(com.intellij.ui.content.Content.TEMPORARY_REMOVED_KEY, true);
            try { manager.removeContent(source, false); manager.addContent(source, manager.getIndexOfContent(target)); manager.setSelectedContent(source); }
            finally { source.putUserData(com.intellij.ui.content.Content.TEMPORARY_REMOVED_KEY, null); }
            panels(project); return;
        }
        if (action.equals("duplicate")) {
            var source = primaryState(project, id);
            var active = ConversationLifecycle.active(source);
            for (var content : manager.getContents()) {
                if (id.equals(content.getUserData(PANEL_ID)) && content.getComponent() instanceof CodeGhostPanel panel) {
                    panel.prepareConversationSwitch();
                    var copied = PanelLifecycle.create(saved); panel.copyRoute(copied);
                    copied.sessionId = active.sessionId; copied.draft = active.draft;
                    copied.referenceJson = active.referenceJson; copied.draftAttachmentsJson = active.draftAttachmentsJson;
                    copied.panelTitle = (PanelLifecycle.title(source) + " 副本").substring(0, Math.min(80, PanelLifecycle.title(source).length() + 3));
                    createPanel(project, window, copied, true); return;
                }
            }
            throw new IllegalArgumentException("标签页已关闭");
        }
        if (action.equals("moveLeft") || action.equals("moveRight")) {
            movePanel(project, window, id, action.equals("moveLeft") ? -1 : 1); return;
        }
        if (action.equals("rename")) {
            String title = label.strip().replaceAll("[\\r\\n\\p{Cntrl}]", " ");
            if (title.isBlank() || title.length() > 80) { throw new IllegalArgumentException("窗口名称需为1至80字。"); }
            for (var content : manager.getContents()) {
                if (id.equals(content.getUserData(PANEL_ID)) && content.getComponent() instanceof CodeGhostPanel panel) {
                    primaryState(project, id).panelTitle = title; content.setDisplayName(title); return;
                }
            }
            throw new IllegalArgumentException("会话窗口已关闭。");
        }
        if (!java.util.List.of("closeOthers", "closeEmpty").contains(action)) { throw new IllegalArgumentException("不支持的窗口操作。"); }
        if (action.equals("closeOthers") && java.util.Arrays.stream(manager.getContents()).noneMatch(content -> id.equals(content.getUserData(PANEL_ID)))) {
            throw new IllegalArgumentException("当前窗口已关闭，请重新选择。");
        }
        for (var content : manager.getContents()) {
            if (!(content.getComponent() instanceof CodeGhostPanel panel)) { continue; }
            if (manager.getContentCount() > 1 && (action.equals("closeOthers") && !id.equals(content.getUserData(PANEL_ID))
                || action.equals("closeEmpty") && PanelLifecycle.empty(primaryState(project, content.getUserData(PANEL_ID))))) {
                if (!manager.removeContent(content, true)) { break; }
            }
        }
    }

    private static void movePanel(Project project, ToolWindow window, String id, int direction) {
        var manager = window.getContentManager();
        var contents = manager.getContents();
        for (int index = 0; index < contents.length; index++) {
            var content = contents[index];
            if (!id.equals(content.getUserData(PANEL_ID))) { continue; }
            int next = index + direction;
            if (next < 0 || next >= contents.length) { return; }
            content.putUserData(com.intellij.ui.content.Content.TEMPORARY_REMOVED_KEY, true);
            try { manager.removeContent(content, false); manager.addContent(content, next); manager.setSelectedContent(content); }
            finally { content.putUserData(com.intellij.ui.content.Content.TEMPORARY_REMOVED_KEY, null); }
            panels(project); return;
        }
        throw new IllegalArgumentException("此标签已关闭，请重新选择。");
    }

    /** 共享变更立即投影所有已打开标签；删除还解除关闭页绑定，防止恢复时复活旧记录。 */
    public static void sessionChanged(Project project, String sessionId, boolean deleted, String title) {
        var window = ToolWindowManager.getInstance(project).getToolWindow("CodeGhost");
        if (window != null && window.getContentManagerIfCreated() != null) {
            for (var content : window.getContentManager().getContents()) {
                if (content.getComponent() instanceof CodeGhostPanel panel) { panel.sharedSessionChanged(sessionId, deleted, title); }
            }
        }
        var root = project.getService(CodeGhostProjectState.class).getState();
        var states = new java.util.ArrayList<CodeGhostProjectState.Data>(); states.add(root); states.addAll(root.panels);
        for (var state : states) {
            for (var conversation : ConversationLifecycle.all(state)) {
                if (deleted) { conversation.sessions.removeIf(entry -> entry.id.equals(sessionId)); }
                else { conversation.sessions.stream().filter(item -> item.id.equals(sessionId)).forEach(item -> item.title = title); }
                if (conversation.sessionId.equals(sessionId)) {
                    if (deleted) { conversation.sessionId = ""; conversation.conversationTitle = ""; }
                    else { conversation.conversationTitle = title; }
                }
            }
        }
    }

    private static void updateCloseable(ToolWindow window) {
        var manager = window.getContentManager();
        for (var content : manager.getContents()) { content.setCloseable(manager.getContentCount() > 1); }
    }

    private static CodeGhostProjectState.Data primaryState(Project project, String id) {
        var root = project.getService(CodeGhostProjectState.class).getState();
        var states = new java.util.ArrayList<CodeGhostProjectState.Data>(); states.add(root); states.addAll(root.panels);
        return states.stream().filter(state -> state.panelId.equals(id)
            || state.conversations.stream().anyMatch(item -> item.panelId.equals(id))).findFirst()
            .orElseThrow(() -> new IllegalArgumentException("标签页已关闭"));
    }

    /** 一级标签不变，替换二级会话视图；运行中禁止切换，草稿和队列保留在各自槽内。 */
    public static void openConversation(Project project, String panelId, String conversationId, String sessionId) {
        var window = ToolWindowManager.getInstance(project).getToolWindow("CodeGhost");
        if (window == null) { throw new IllegalArgumentException("工作台尚未准备好"); }
        var primary = primaryState(project, panelId);
        for (var content : window.getContentManager().getContents()) {
            if (!primary.panelId.equals(content.getUserData(PANEL_ID)) || !(content.getComponent() instanceof CodeGhostPanel old)) { continue; }
            old.prepareConversationSwitch();
            var target = !conversationId.isBlank() ? ConversationLifecycle.entries(primary).stream()
                .filter(item -> item.conversationId.equals(conversationId)).findFirst().orElseThrow(() -> new IllegalArgumentException("对话窗口已关闭"))
                : !sessionId.isBlank() ? ConversationLifecycle.entries(primary).stream().filter(item -> item.sessionId.equals(sessionId))
                    .findFirst().orElseGet(() -> ConversationLifecycle.create(primary, ConversationLifecycle.active(primary)))
                    : ConversationLifecycle.create(primary, ConversationLifecycle.active(primary));
            if (!sessionId.isBlank()) { target.sessionId = sessionId; }
            primary.selectedConversationId = target.conversationId;
            com.intellij.openapi.util.Disposer.dispose(old);
            var next = new CodeGhostPanel(project, target, () -> openPanel(project, true));
            content.setComponent(next); content.setDisposer(next); window.getContentManager().setSelectedContent(content);
            project.putUserData(CodeGhostPanel.KEY, next); return;
        }
        throw new IllegalArgumentException("标签页已关闭");
    }

    public static JsonArray conversations(Project project, String panelId) {
        var primary = primaryState(project, panelId); var result = new JsonArray();
        for (var entry : ConversationLifecycle.entries(primary)) {
            var item = new JsonObject(); item.addProperty("id", entry.conversationId);
            item.addProperty("label", ConversationLifecycle.title(entry)); item.addProperty("sessionId", entry.sessionId);
            item.addProperty("selected", ConversationLifecycle.active(primary) == entry); result.add(item);
        }
        return result;
    }

    public static void conversationAction(Project project, String panelId, String action, String id, String targetId) {
        var primary = primaryState(project, panelId);
        if (action.equals("move")) { ConversationLifecycle.move(primary, id, targetId); return; }
        if (action.equals("duplicate")) {
            var source = ConversationLifecycle.entries(primary).stream().filter(item -> item.conversationId.equals(id)).findFirst()
                .orElseThrow(() -> new IllegalArgumentException("对话窗口已关闭"));
            if (!source.sessionId.isBlank()) { throw new IllegalArgumentException("已保存会话请通过共享历史复制"); }
            for (var content : ToolWindowManager.getInstance(project).getToolWindow("CodeGhost").getContentManager().getContents()) {
                if (primary.panelId.equals(content.getUserData(PANEL_ID)) && content.getComponent() instanceof CodeGhostPanel panel) { panel.prepareConversationSwitch(); }
            }
            var copied = ConversationLifecycle.duplicate(primary, source);
            openConversation(project, panelId, copied.conversationId, ""); return;
        }
        if (action.equals("rename")) {
            var target = ConversationLifecycle.entries(primary).stream().filter(item -> item.conversationId.equals(id)).findFirst()
                .orElseThrow(() -> new IllegalArgumentException("对话窗口已关闭"));
            String title = targetId.strip();
            if (!target.sessionId.isBlank() || title.isBlank() || title.length() > 120 || title.chars().anyMatch(Character::isISOControl)) {
                throw new IllegalArgumentException("对话名称无效，已有历史请通过共享会话改名");
            }
            target.conversationTitle = title; return;
        }
        if (action.equals("reopen")) {
            var target = ConversationLifecycle.reopen(primary); openConversation(project, panelId, target.conversationId, ""); return;
        }
        if (!action.equals("close")) { throw new IllegalArgumentException("对话窗口操作无效"); }
        var target = ConversationLifecycle.entries(primary).stream().filter(item -> item.conversationId.equals(id)).findFirst()
            .orElseThrow(() -> new IllegalArgumentException("对话窗口已关闭"));
        boolean selected = target == ConversationLifecycle.active(primary);
        if (selected) {
            var next = ConversationLifecycle.entries(primary).stream().filter(item -> item != target).findFirst()
                .orElseGet(() -> ConversationLifecycle.create(primary, target));
            openConversation(project, panelId, next.conversationId, "");
        }
        target.conversationOpen = false; target.conversationClosedAt = System.currentTimeMillis();
    }

    public static JsonArray processes(Project project) {
        var result = new JsonArray();
        var window = ToolWindowManager.getInstance(project).getToolWindow("CodeGhost");
        if (window == null || window.getContentManagerIfCreated() == null) { return result; }
        for (var content : window.getContentManager().getContents()) {
            if (!(content.getComponent() instanceof CodeGhostPanel panel)) { continue; }
            var snapshot = panel.processSnapshot(); if (snapshot == null) { continue; }
            snapshot.addProperty("panelId", content.getUserData(PANEL_ID)); snapshot.addProperty("label", content.getDisplayName()); result.add(snapshot);
        }
        return result;
    }

    public static void stopProcess(Project project, String id, String requestId) {
        var window = ToolWindowManager.getInstance(project).getToolWindow("CodeGhost");
        if (window != null && window.getContentManagerIfCreated() != null) {
            for (var content : window.getContentManager().getContents()) {
                if (id.equals(content.getUserData(PANEL_ID)) && content.getComponent() instanceof CodeGhostPanel panel) {
                    panel.stopProcess(requestId); return;
                }
            }
        }
        throw new IllegalArgumentException("任务窗口已关闭，请刷新进程列表。");
    }
}
