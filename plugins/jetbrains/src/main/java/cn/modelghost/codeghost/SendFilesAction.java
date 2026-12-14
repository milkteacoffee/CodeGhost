package cn.modelghost.codeghost;

import com.intellij.openapi.actionSystem.ActionUpdateThread;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.actionSystem.CommonDataKeys;
import com.intellij.openapi.project.DumbAwareAction;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.openapi.wm.ToolWindowManager;
import java.nio.file.Path;
import java.util.Arrays;
import org.jetbrains.annotations.NotNull;

/** 文件树和编辑器标签的引用入口；这里只取选中路径，内容读取仍由原有核心按需处理。 */
public final class SendFilesAction extends DumbAwareAction {
    private static VirtualFile[] selected(AnActionEvent event) {
        var files = event.getData(CommonDataKeys.VIRTUAL_FILE_ARRAY);
        if (files != null) { return files; }
        var file = event.getData(CommonDataKeys.VIRTUAL_FILE);
        return file == null ? new VirtualFile[0] : new VirtualFile[] { file };
    }

    @Override
    public void actionPerformed(@NotNull AnActionEvent event) {
        var project = event.getProject();
        var files = selected(event).clone();
        if (project == null || project.isDisposed() || files.length == 0) { return; }
        var window = ToolWindowManager.getInstance(project).getToolWindow("CodeGhost");
        if (window == null) { return; }
        window.activate(() -> {
            if (project.isDisposed()) { return; }
            var selected = window.getContentManager().getSelectedContent();
            if (selected != null && selected.getComponent() instanceof CodeGhostPanel panel) { panel.addFiles(files); }
        });
    }

    @Override
    public void update(@NotNull AnActionEvent event) {
        var project = event.getProject();
        var files = selected(event);
        boolean visible = project != null && !project.isDisposed() && project.getBasePath() != null && files.length > 0;
        boolean enabled = visible && files.length <= ContextDraft.MAX_REFERENCES;
        if (enabled) {
            Path root = Path.of(project.getBasePath()).toAbsolutePath().normalize();
            enabled = Arrays.stream(files).allMatch(file -> file != null && file.isValid() && file.isInLocalFileSystem()
                && Path.of(file.getPath()).toAbsolutePath().normalize().startsWith(root));
        }
        event.getPresentation().setVisible(visible);
        event.getPresentation().setEnabled(enabled);
        event.getPresentation().setDescription(files.length > ContextDraft.MAX_REFERENCES
            ? "单次最多引用12项，请减少所选文件或目录" : "将所选项目文件或目录加入当前CodeGhost输入框，不会立即发送");
    }

    @Override
    public @NotNull ActionUpdateThread getActionUpdateThread() { return ActionUpdateThread.BGT; }
}
