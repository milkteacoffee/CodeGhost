package cn.modelghost.codeghost.bridge;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.io.Reader;
import java.util.Set;

public final class BridgeProtocol {
    public static final int VERSION = 1;
    public static final int MAX_FRAME_CHARS = 524288;
    private static final Set<String> EVENTS = Set.of("hello", "start", "session", "heartbeat", "text",
        "tool", "usage", "notice", "error", "approval", "result", "activity", "thinking");

    private BridgeProtocol() { }

    public static JsonObject parse(String line) throws IOException {
        try {
            JsonObject event = JsonParser.parseString(line).getAsJsonObject();
            String type = text(event, "type");
            if (!EVENTS.contains(type)) {
                throw new IOException("运行时返回了不支持的事件，请更新 CodeGhost");
            }
            if ("hello".equals(type) && (!"CodeGhost".equals(text(event, "engine"))
                || !event.has("protocolVersion") || event.get("protocolVersion").getAsInt() != VERSION)) {
                throw new IOException("CodeGhost 协议不兼容，请更新客户端和插件");
            }
            if ("result".equals(type) && (!event.has("success") || !event.has("exitCode")
                || !event.get("success").getAsJsonPrimitive().isBoolean()
                || event.get("exitCode").getAsInt() < 0 || event.get("exitCode").getAsInt() > 6)) {
                throw new IOException("运行时结果无效，无法确认任务完成");
            }
            if ("session".equals(type) && !text(event, "sessionId").matches("[A-Za-z0-9_-]{1,256}")) {
                throw new IOException("运行时返回的会话身份无效");
            }
            return event;
        } catch (RuntimeException error) {
            throw new IOException("运行时协议无效，任务没有自动重发", error);
        }
    }

    public static String text(JsonObject object, String key) {
        return object.has(key) && !object.get(key).isJsonNull() ? object.get(key).getAsString() : "";
    }

    public static String readFrame(Reader reader) throws IOException {
        StringBuilder buffer = new StringBuilder();
        int character;
        while ((character = reader.read()) != -1) {
            if (character == '\n') {
                return buffer.toString();
            }
            if (buffer.length() >= MAX_FRAME_CHARS) {
                throw new IOException("运行时输出超过单条消息上限，已停止接收");
            }
            if (character != '\r') {
                buffer.append((char) character);
            }
        }
        if (!buffer.isEmpty()) {
            throw new IOException("运行时输出中断，消息未完整结束");
        }
        return null;
    }
}
