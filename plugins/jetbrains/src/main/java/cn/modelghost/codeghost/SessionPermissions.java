package cn.modelghost.codeghost;

import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

public final class SessionPermissions {
    private static final Set<String> ELIGIBLE = Set.of("write_file", "replace_text", "create_dir");
    private final Map<String, Set<String>> grants = new HashMap<>();

    public void allow(String sessionId, String tool) {
        if (sessionId == null || !sessionId.matches("[A-Za-z0-9_-]{1,256}") || !ELIGIBLE.contains(tool)) {
            throw new IllegalArgumentException("会话授权范围无效");
        }
        if (!grants.containsKey(sessionId) && grants.size() >= 50) {
            throw new IllegalStateException("会话授权数量已达上限，请使用允许一次");
        }
        grants.computeIfAbsent(sessionId, ignored -> new HashSet<>()).add(tool);
    }

    public List<String> tools(String sessionId) {
        return grants.getOrDefault(sessionId, Set.of()).stream().sorted().toList();
    }

    public void clear(String sessionId) { grants.remove(sessionId); }
    public void clear() { grants.clear(); }
}
