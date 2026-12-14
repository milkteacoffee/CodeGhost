package cn.modelghost.codeghost;

import com.google.gson.JsonObject;
import com.intellij.diff.DiffContentFactory;
import com.intellij.diff.DiffManager;
import com.intellij.diff.requests.SimpleDiffRequest;
import com.intellij.openapi.fileChooser.FileChooserFactory;
import com.intellij.openapi.fileChooser.FileSaverDescriptor;
import com.intellij.openapi.fileEditor.OpenFileDescriptor;
import com.intellij.openapi.fileTypes.FileTypeManager;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.ui.Messages;
import com.intellij.openapi.vfs.LocalFileSystem;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/** IDE 原生文件定位、差异与导出；只接受当前工程内的真实路径。 */
public final class IdeWorkspaceHost {
    private IdeWorkspaceHost() { }

    public static Path projectPath(Project project, String relative) throws IOException {
        if (project.getBasePath() == null || relative.isBlank() || relative.length() > 4096) { throw new IOException("文件路径无效"); }
        Path root = Path.of(project.getBasePath()).toRealPath();
        Path path = root.resolve(relative).normalize();
        if (!path.startsWith(root) || Path.of(relative).isAbsolute() || relative.replace('\\', '/').split("/")[0].equals(".codeghost")) {
            throw new IOException("文件不属于当前项目");
        }
        if (Files.exists(path) && !path.toRealPath().startsWith(root)) { throw new IOException("文件链接已指向项目外部"); }
        return path;
    }

    public static void openFile(Project project, String relative, int line) throws IOException {
        Path path = projectPath(project, relative);
        var file = LocalFileSystem.getInstance().refreshAndFindFileByNioFile(path);
        if (file == null || file.isDirectory()) { throw new IOException("文件不存在或已删除"); }
        new OpenFileDescriptor(project, file, Math.max(0, line - 1), 0).navigate(true);
    }

    public static void showDiff(Project project, JsonObject file) throws IOException {
        String path = cn.modelghost.codeghost.bridge.BridgeProtocol.text(file, "path");
        projectPath(project, path);
        if ("unavailable".equals(cn.modelghost.codeghost.bridge.BridgeProtocol.text(file, "status"))) { throw new IOException("此文件无法完整比较"); }
        var factory = DiffContentFactory.getInstance();
        var type = FileTypeManager.getInstance().getFileTypeByFileName(path);
        String before = file.has("before") && !file.get("before").isJsonNull() ? file.get("before").getAsString() : "";
        String after = file.has("after") && !file.get("after").isJsonNull() ? file.get("after").getAsString() : "";
        DiffManager.getInstance().showDiff(project, new SimpleDiffRequest(path,
            factory.create(project, before, type), factory.create(project, after, type), "修改前", "当前文件"));
    }

    public static void export(Project project, String title, String content) throws IOException {
        if (content.getBytes(StandardCharsets.UTF_8).length > 350_000) { throw new IOException("导出内容过大，请从桌面版导出"); }
        String name = title.replaceAll("[\\x00-\\x1f<>:\"/\\\\|?*]", "_").strip();
        if (name.isEmpty()) { name = "CodeGhost会话"; }
        name = name.substring(0, Math.min(80, name.length())) + ".md";
        var wrapper = FileChooserFactory.getInstance().createSaveFileDialog(new FileSaverDescriptor("导出会话", "保存为 Markdown", "md"), project)
            .save(project.getBasePath() == null ? null : Path.of(project.getBasePath()), name);
        if (wrapper == null) { throw new IOException("已取消导出"); }
        Path target = wrapper.getFile().toPath();
        if (Files.exists(target) && Messages.showYesNoDialog(project, "文件已存在，是否覆盖？", "导出会话", Messages.getQuestionIcon()) != Messages.YES) {
            throw new IOException("已取消导出");
        }
        Files.writeString(target, content, StandardCharsets.UTF_8);
    }
}
