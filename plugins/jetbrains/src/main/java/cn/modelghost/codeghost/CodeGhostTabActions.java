package cn.modelghost.codeghost;

import com.intellij.openapi.actionSystem.*;
import com.intellij.openapi.project.DumbAware;
import com.intellij.openapi.project.DumbAwareAction;
import com.intellij.openapi.wm.impl.content.ContentTabLabel;
import com.intellij.openapi.wm.impl.content.ToolWindowContentUi;
import org.jetbrains.annotations.NotNull;

/** 复用 IDE 原生标签右键菜单，动作绑定被点击的标签，标题栏不再堆放管理按钮。 */
public final class CodeGhostTabActions extends ActionGroup implements DumbAware {
    @Override public @NotNull ActionUpdateThread getActionUpdateThread() { return ActionUpdateThread.EDT; }

    @Override public void update(@NotNull AnActionEvent event) {
        var window = event.getData(PlatformDataKeys.TOOL_WINDOW);
        event.getPresentation().setEnabledAndVisible(window != null && window.getId().equals("CodeGhost"));
    }

    @Override public AnAction @NotNull [] getChildren(AnActionEvent event) {
        if (event == null || event.getProject() == null) { return AnAction.EMPTY_ARRAY; }
        var window = event.getData(PlatformDataKeys.TOOL_WINDOW);
        if (window == null || !window.getId().equals("CodeGhost")) { return AnAction.EMPTY_ARRAY; }
        var label = event.getData(ToolWindowContentUi.SELECTED_CONTENT_TAB_LABEL);
        var content = label instanceof ContentTabLabel tab ? tab.getContent() : window.getContentManager().getSelectedContent();
        if (content == null) { return AnAction.EMPTY_ARRAY; }
        var project = event.getProject();
        var id = CodeGhostToolWindowFactory.panelId(content);
        var actions = new java.util.ArrayList<AnAction>();
        for (var item : new String[][] {{"rename", "重命名标签页"}, {"duplicate", "复制标签页"},
            {"moveLeft", "标签左移"}, {"moveRight", "标签右移"}, {"reopen", "恢复关闭的标签"}}) {
            actions.add(DumbAwareAction.create(item[1], actionEvent -> {
                try {
                    String name = "";
                    if (item[0].equals("rename")) {
                        name = com.intellij.openapi.ui.Messages.showInputDialog(project, "标签页名称", "重命名标签页", null, content.getDisplayName(), null);
                        if (name == null) { return; }
                    }
                    CodeGhostToolWindowFactory.panelAction(project, item[0], id, name);
                } catch (IllegalArgumentException error) {
                    com.intellij.openapi.ui.Messages.showInfoMessage(project, error.getMessage(), "CodeGhost");
                }
            }));
        }
        return actions.toArray(AnAction[]::new);
    }
}
