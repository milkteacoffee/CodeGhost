package cn.modelghost.codeghost;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.ArrayDeque;

/** 页面重载只恢复有界的展示记录，不重发命令、审批或模型请求。 */
public final class WorkbenchReplay {
    private static final int CHARACTER_LIMIT = 1_000_000;
    private final ArrayDeque<JsonObject> events = new ArrayDeque<>();
    private int characters;
    private boolean omitted;

    public void remember(JsonObject event) {
        String type = event.has("type") ? event.get("type").getAsString() : "";
        if (java.util.List.of("reply", "draftAccepted", "heartbeat", "hello", "contextAdded").contains(type)) { return; }
        if (type.equals("clear") || type.equals("history") && !event.has("prepend")) { clear(); }
        if (type.equals("history") && event.has("prepend") && !event.get("prepend").getAsBoolean()) { clear(); }
        var copy = event.deepCopy(); events.addLast(copy); characters += copy.toString().length();
        while (characters > CHARACTER_LIMIT && !events.isEmpty()) {
            characters -= events.removeFirst().toString().length(); omitted = true;
        }
    }

    public JsonArray events() {
        var result = new JsonArray();
        if (omitted) {
            var notice = new JsonObject(); notice.addProperty("type", "replayOmitted"); result.add(notice);
        }
        events.forEach(item -> result.add(item.deepCopy())); return result;
    }
    public void clear() { events.clear(); characters = 0; omitted = false; }
}
