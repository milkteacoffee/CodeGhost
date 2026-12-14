package cn.modelghost.codeghost;

import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;

/** EDT 内调度本地读取：相同只读查询合并，写操作保序，不把初始化当作用户操作冲突。 */
public final class WorkbenchQueries {
    public record Job(JsonObject message, List<String> ids, boolean mutation) { }
    private final LinkedHashMap<String, Job> waiting = new LinkedHashMap<>();
    private Job current;
    private long sequence;

    public static boolean mutation(JsonObject message) {
        var payload = message.has("payload") && message.get("payload").isJsonObject() ? message.getAsJsonObject("payload") : new JsonObject();
        String action = cn.modelghost.codeghost.bridge.BridgeProtocol.text(payload, "action");
        return action.matches("^(save|delete|toggle|select|sessionRename|sessionMove|sessionPin|sessionArchive|sessionDelete|sessionFork|worktreeCreate|worktreeRemove).*")
            || action.equals("review") || action.equals("gitRemote") || action.equals("refreshModels") || action.equals("createProvider") || action.equals("enhancePrompt")
            || action.equals("voiceInput") || action.equals("modelEgress") && !"read".equals(cn.modelghost.codeghost.bridge.BridgeProtocol.text(payload, "command"))
            || action.equals("workProfiles") && payload.has("request") && payload.get("request").isJsonObject()
                && !List.of("read", "preview", "export").contains(cn.modelghost.codeghost.bridge.BridgeProtocol.text(payload.getAsJsonObject("request"), "command"))
            || action.equals("personalization") && payload.has("request") && payload.get("request").isJsonObject()
                && !"read".equals(cn.modelghost.codeghost.bridge.BridgeProtocol.text(payload.getAsJsonObject("request"), "command"))
            || action.equals("externalAgent") && payload.has("request") && payload.get("request").isJsonObject()
                && !List.of("read", "status", "stop").contains(cn.modelghost.codeghost.bridge.BridgeProtocol.text(payload.getAsJsonObject("request"), "command"))
            || action.equals("codeWorkspace") && !List.of("status", "preview").contains(cn.modelghost.codeghost.bridge.BridgeProtocol.text(payload, "command"));
    }

    public void add(JsonObject message) {
        boolean write = mutation(message);
        var normalized = message.deepCopy(); normalized.remove("id");
        String key = write ? "write:" + (++sequence) : normalized.toString();
        String id = cn.modelghost.codeghost.bridge.BridgeProtocol.text(message, "id");
        if (!write && current != null && !current.mutation() && normalized.equals(withoutId(current.message()))) {
            current.ids().add(id); return;
        }
        Job existing = waiting.get(key);
        if (existing != null) { existing.ids().add(id); return; }
        if (waiting.size() >= 16) { throw new IllegalArgumentException("本地操作较多，请稍后重试。"); }
        waiting.put(key, new Job(message.deepCopy(), new ArrayList<>(List.of(id)), write));
    }

    private static JsonObject withoutId(JsonObject message) { var copy = message.deepCopy(); copy.remove("id"); return copy; }
    public Job next() {
        if (current != null || waiting.isEmpty()) { return null; }
        var iterator = waiting.entrySet().iterator(); current = iterator.next().getValue(); iterator.remove(); return current;
    }
    public void complete() { current = null; }
    /** 只允许撤销语音自己的查询ID，不能中断其他设置或工作区操作。 */
    public boolean cancelVoice(String id) {
        if (current != null && current.ids().contains(id) && isVoice(current)) return true;
        waiting.entrySet().removeIf(entry -> entry.getValue().ids().contains(id) && isVoice(entry.getValue()));
        return false;
    }
    private static boolean isVoice(Job job) {
        var payload = job.message().getAsJsonObject("payload");
        return payload != null && "voiceInput".equals(cn.modelghost.codeghost.bridge.BridgeProtocol.text(payload, "action"));
    }
    public String voiceToken(String id) {
        if (current == null || !current.ids().contains(id) || !isVoice(current)) return "";
        return cn.modelghost.codeghost.bridge.BridgeProtocol.text(current.message().getAsJsonObject("payload"), "token");
    }
    public boolean mutating() { return current != null && current.mutation(); }
    public List<Job> clear() { var result = new ArrayList<>(waiting.values()); waiting.clear(); return result; }
}
