package cn.modelghost.codeghost;

import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.Set;

/** 保存用户主动粘贴的图片快照，临时路径只发送给本机 CLI。 */
public final class WorkbenchAttachment implements AutoCloseable {
    private final Path directory;
    private long retainedBytes;

    public WorkbenchAttachment() throws IOException { directory = Files.createTempDirectory("codeghost-ide-attachment-"); }

    /** IDE 系统目录中的面板专用缓存可跨重启恢复；不写用户项目。 */
    public WorkbenchAttachment(Path root, String panelId) throws IOException {
        if (!panelId.matches("[A-Za-z0-9-]{1,80}")) { throw new IOException("面板身份无效"); }
        Files.createDirectories(root); directory = root.resolve(panelId);
        Files.createDirectories(directory);
        if (Files.isSymbolicLink(directory) || !directory.toRealPath().getParent().equals(root.toRealPath())) { throw new IOException("附件缓存目录身份无效"); }
        try (var files = Files.list(directory)) {
            for (Path file : files.limit(1000).toList()) {
                if (Files.isRegularFile(file, java.nio.file.LinkOption.NOFOLLOW_LINKS)) { retainedBytes += Files.size(file); }
            }
        }
    }

    public boolean owns(String value) {
        try {
            Path path = Path.of(value).toAbsolutePath().normalize();
            return path.getParent().equals(directory.toAbsolutePath().normalize()) && Files.isRegularFile(path, java.nio.file.LinkOption.NOFOLLOW_LINKS)
                && path.toRealPath().getParent().equals(directory.toRealPath());
        } catch (IOException | RuntimeException error) { return false; }
    }

    public void retain(Set<String> paths) throws IOException {
        if (Files.isSymbolicLink(directory)) { throw new IOException("附件目录身份变化"); }
        try (var files = Files.list(directory)) {
            for (Path file : files.toList()) {
                if (!paths.contains(file.toString())) {
                    if (!Files.isRegularFile(file, java.nio.file.LinkOption.NOFOLLOW_LINKS)) { throw new IOException("附件文件身份变化"); }
                    Files.delete(file);
                }
            }
        }
        try (var files = Files.list(directory)) { if (files.findAny().isEmpty()) { Files.delete(directory); } }
    }

    public JsonObject capture(JsonObject input) throws IOException {
        if (!Set.of("text", "image").contains(input.get("kind").getAsString())) { throw new IllegalArgumentException("IDE附件当前支持文本和图片"); }
        String mime = input.get("mime").getAsString();
        boolean text = "text".equals(input.get("kind").getAsString());
        if (!text && !Set.of("image/png", "image/jpeg", "image/gif", "image/webp").contains(mime)) {
            throw new IllegalArgumentException("请粘贴 PNG、JPEG、GIF 或 WebP 图片");
        }
        String content = input.get("content").getAsString();
        if (content.length() > 14_000_000) { throw new IllegalArgumentException("图片不能超过 10 MiB"); }
        byte[] bytes = text ? content.getBytes(java.nio.charset.StandardCharsets.UTF_8) : Base64.getDecoder().decode(content);
        if (text && bytes.length > 2 * 1024 * 1024) { throw new IllegalArgumentException("文本附件不能超过 2 MiB"); }
        if (bytes.length > 10 * 1024 * 1024 || bytes.length == 0) { throw new IllegalArgumentException("图片大小无效"); }
        if (retainedBytes + bytes.length > 128 * 1024 * 1024) { throw new IllegalArgumentException("当前面板附件已达容量上限，请新开会话面板"); }
        String extension = text ? "txt" : mime.substring(mime.indexOf('/') + 1);
        Path file = Files.createTempFile(directory, "image-", "." + extension);
        try { Files.write(file, bytes); }
        catch (IOException error) { try { Files.deleteIfExists(file); } catch (IOException cleanup) { error.addSuppressed(cleanup); } throw error; }
        retainedBytes += bytes.length;
        JsonObject result = new JsonObject();
        String name = input.has("name") ? input.get("name").getAsString().replaceAll("[\\\\/\\r\\n]", "_") : "粘贴图片." + extension;
        result.addProperty("path", file.toString()); result.addProperty("name", name.substring(0, Math.min(180, name.length())));
        result.addProperty("mime", mime); result.addProperty("content", content);
        result.addProperty("kind", text ? "text" : "image"); result.addProperty("size", bytes.length);
        String preview = input.has("preview") ? input.get("preview").getAsString() : "";
        if (!text && preview.length() < 24000 && preview.matches("data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}")) {
            result.addProperty("preview", preview);
        }
        return result;
    }

    /** 一次图文粘贴全部成功才加入草稿，失败只回收本批自己创建的文件。 */
    public java.util.List<JsonObject> captureAll(com.google.gson.JsonArray input, long currentBytes) throws IOException {
        if (input.size() > 20 || currentBytes < 0 || currentBytes > 40L * 1024 * 1024) { throw new IllegalArgumentException("附件数量或总大小超限"); }
        var captured = new java.util.ArrayList<JsonObject>();
        long total = currentBytes;
        try {
            for (var item : input) {
                var next = capture(item.getAsJsonObject()); captured.add(next);
                total += next.get("size").getAsLong();
                if (total > 40L * 1024 * 1024) { throw new IllegalArgumentException("附件总大小不能超过40MiB，原输入已保留"); }
            }
            return java.util.List.copyOf(captured);
        } catch (IOException | RuntimeException error) {
            for (var item : captured) {
                String file = item.get("path").getAsString();
                if (owns(file)) { Files.delete(Path.of(file)); retainedBytes -= item.get("size").getAsLong(); }
            }
            throw error;
        }
    }

    @Override public void close() throws IOException {
        if (Files.isSymbolicLink(directory)) { throw new IOException("附件目录身份变化"); }
        try (var entries = Files.list(directory)) {
            for (Path file : entries.toList()) {
                if (!Files.isRegularFile(file, java.nio.file.LinkOption.NOFOLLOW_LINKS)) { throw new IOException("附件文件身份变化"); }
                Files.delete(file);
            }
        }
        Files.delete(directory);
    }
}
