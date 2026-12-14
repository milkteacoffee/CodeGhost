package cn.modelghost.codeghost;

import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/** 画像文件仅由用户选择后读写，不执行内容，不覆盖已有文件。 */
public final class WorkProfileArchive {
    private static final int MAX_BYTES = 2 * 1024 * 1024;
    private WorkProfileArchive() { }

    public static String read(Path path) throws IOException {
        checkPath(path);
        byte[] bytes;
        try (var stream = Files.newInputStream(path)) { bytes = stream.readNBytes(MAX_BYTES + 1); }
        if (bytes.length > MAX_BYTES) { throw new IllegalArgumentException("画像文件不能超过2MB"); }
        String content = StandardCharsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes)).toString();
        validate(content);
        return content;
    }

    public static void write(Path path, String content) throws IOException {
        checkPath(path); validate(content);
        Path staged = Files.createTempFile(path.getParent(), ".codeghost-profile-", ".tmp");
        try {
            Files.writeString(staged, content, StandardCharsets.UTF_8);
            try (var channel = java.nio.channels.FileChannel.open(staged, java.nio.file.StandardOpenOption.WRITE)) {
                channel.force(true);
            }
            Files.move(staged, path);
        } finally { Files.deleteIfExists(staged); }
    }

    private static void checkPath(Path path) {
        if (!path.isAbsolute() || !path.getFileName().toString().endsWith(".json")) {
            throw new IllegalArgumentException("请选择JSON绝对路径");
        }
    }

    private static void validate(String content) {
        if (content.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES || content.indexOf('\0') >= 0) {
            throw new IllegalArgumentException("画像文件不能超过2MB或包含NUL");
        }
        var value = JsonParser.parseString(content).getAsJsonObject();
        if (!value.has("format") || !"codeghost-work-profiles".equals(value.get("format").getAsString())
            || !value.has("version") || value.get("version").getAsInt() != 1
            || !value.has("profiles") || !value.get("profiles").isJsonArray()) {
            throw new IllegalArgumentException("不支持的画像文件格式");
        }
    }
}
