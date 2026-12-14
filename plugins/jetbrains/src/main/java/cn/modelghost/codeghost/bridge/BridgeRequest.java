package cn.modelghost.codeghost.bridge;

import com.google.gson.JsonObject;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.UUID;
import java.util.List;

public record BridgeRequest(Path workspace, String prompt, String sessionId, boolean allowWrite,
    String permissionMode, List<String> sessionAllowedTools, String model, String agentProfileId, String reasoning,
    List<String> attachmentPaths, String providerId, String routeRevision, java.util.Map<String, String> attachmentPreviews,
    List<String> referenceRoots, String interactionMode, String accessScope, String computerTarget) {
    public BridgeRequest(Path workspace, String prompt, String sessionId, boolean allowWrite,
        String permissionMode, List<String> sessionAllowedTools, String model, String agentProfileId, String reasoning,
        List<String> attachmentPaths, String providerId, String routeRevision, java.util.Map<String, String> attachmentPreviews,
        List<String> referenceRoots) {
        this(workspace, prompt, sessionId, allowWrite, permissionMode, sessionAllowedTools, model, agentProfileId, reasoning,
            attachmentPaths, providerId, routeRevision, attachmentPreviews, referenceRoots, "execute", "", "");
    }
    public BridgeRequest(Path workspace, String prompt, String sessionId, boolean allowWrite,
        String permissionMode, List<String> sessionAllowedTools, String model, String agentProfileId, String reasoning,
        List<String> attachmentPaths, String providerId, String routeRevision, java.util.Map<String, String> attachmentPreviews) {
        this(workspace, prompt, sessionId, allowWrite, permissionMode, sessionAllowedTools, model, agentProfileId, reasoning,
            attachmentPaths, providerId, routeRevision, attachmentPreviews, List.of());
    }
    public BridgeRequest(Path workspace, String prompt, String sessionId, boolean allowWrite,
        String permissionMode, List<String> sessionAllowedTools, String model, String agentProfileId, String reasoning,
        List<String> attachmentPaths) {
        this(workspace, prompt, sessionId, allowWrite, permissionMode, sessionAllowedTools, model, agentProfileId, reasoning, attachmentPaths, "", "", java.util.Map.of());
    }
    public BridgeRequest(Path workspace, String prompt, String sessionId, boolean allowWrite,
        String permissionMode, List<String> sessionAllowedTools, String model, String agentProfileId, String reasoning) {
        this(workspace, prompt, sessionId, allowWrite, permissionMode, sessionAllowedTools, model, agentProfileId, reasoning, List.of());
    }
    public BridgeRequest(Path workspace, String prompt, String sessionId, boolean allowWrite,
                         String permissionMode, List<String> sessionAllowedTools, String model, String agentProfileId) {
        this(workspace, prompt, sessionId, allowWrite, permissionMode, sessionAllowedTools, model, agentProfileId, "");
    }
    public BridgeRequest(Path workspace, String prompt, String sessionId, boolean allowWrite) {
        this(workspace, prompt, sessionId, allowWrite, null, List.of(), "");
    }

    public BridgeRequest(Path workspace, String prompt, String sessionId, boolean allowWrite,
                         String permissionMode, List<String> sessionAllowedTools, String model) {
        this(workspace, prompt, sessionId, allowWrite, permissionMode, sessionAllowedTools, model, "");
    }

    public BridgeRequest { sessionAllowedTools = List.copyOf(sessionAllowedTools); attachmentPaths = List.copyOf(attachmentPaths); attachmentPreviews = java.util.Map.copyOf(attachmentPreviews); referenceRoots = List.copyOf(referenceRoots); }
    /** 记录宿主选择的参考授权前，与原生工作区检查保持一致。 */
    public static Path validateReferenceRoot(String reference) {
        if (reference == null || reference.getBytes(StandardCharsets.UTF_8).length > 4096
            || !Path.of(reference).isAbsolute()) {
            throw new IllegalArgumentException("只读参考目录必须是存在的本地绝对目录");
        }
        final Path canonical;
        try { canonical = Path.of(reference).toRealPath(); }
        catch (java.io.IOException error) { throw new IllegalArgumentException("只读参考目录不存在或无法访问", error); }
        if (!java.nio.file.Files.isDirectory(canonical)) {
            throw new IllegalArgumentException("只读参考目录必须是目录");
        }
        if (canonical.getParent() == null) { throw new IllegalArgumentException("不能把磁盘根目录作为参考目录授权"); }
        for (String name : List.of("USERPROFILE", "WINDIR", "SystemRoot")) {
            String value = System.getenv(name);
            if (value == null || value.isEmpty()) { continue; }
            final Path protectedRoot;
            try { protectedRoot = Path.of(value).toRealPath(); }
            catch (java.io.IOException | java.nio.file.InvalidPathException ignored) { continue; }
            if (canonical.equals(protectedRoot)) {
                throw new IllegalArgumentException("不能将用户主目录或系统目录整体授权为参考目录");
            }
        }
        return canonical;
    }

    public JsonObject frame(String requestId) {
        String taskMode = interactionMode == null ? "execute" : interactionMode;
        if (!List.of("chat", "execute").contains(taskMode)) { throw new IllegalArgumentException("任务模式无效"); }
        if (sessionAllowedTools.size() > 3 || !sessionAllowedTools.isEmpty() && permissionMode == null) {
            throw new IllegalArgumentException("会话授权范围无效");
        }
        if (prompt.isBlank() || prompt.getBytes(StandardCharsets.UTF_8).length > 131072) {
            throw new IllegalArgumentException("任务不能为空，且最多支持 128 KiB UTF-8 文本");
        }
        JsonObject frame = new JsonObject();
        frame.addProperty("type", "run");
        frame.addProperty("protocolVersion", BridgeProtocol.VERSION);
        frame.addProperty("requestId", requestId);
        frame.addProperty("workspace", workspace.toAbsolutePath().normalize().toString());
        frame.addProperty("prompt", prompt);
        if (referenceRoots.size() > 16) { throw new IllegalArgumentException("只读参考目录最多16个"); }
        var roots = new com.google.gson.JsonArray();
        for (String reference : referenceRoots) {
            validateReferenceRoot(reference);
            roots.add(reference);
        }
        if (!roots.isEmpty()) { frame.add("referenceRoots", roots); }
        if (attachmentPaths.size() > 20) { throw new IllegalArgumentException("附件最多 20 个"); }
        var paths = new com.google.gson.JsonArray();
        for (String path : attachmentPaths) { paths.add(path); }
        if (!paths.isEmpty()) { frame.add("attachmentPaths", paths); }
        if (!attachmentPreviews.isEmpty()) { frame.add("attachmentPreviews", new com.google.gson.Gson().toJsonTree(attachmentPreviews)); }
        frame.addProperty("allowWrite", allowWrite);
        if (permissionMode != null) {
            if (!List.of("read-only", "confirm-changes", "safe", "ask-all", "plan", "fullauto").contains(permissionMode)
                || allowWrite == permissionMode.equals("read-only")) {
                throw new IllegalArgumentException("权限策略与读写边界不一致");
            }
            frame.addProperty("permissionMode", taskMode.equals("chat") ? "read-only" : permissionMode);
            var grants = new com.google.gson.JsonArray();
            for (String tool : sessionAllowedTools) {
                if (!List.of("write_file", "replace_text", "create_dir").contains(tool) || sessionId == null || sessionId.isBlank()) {
                    throw new IllegalArgumentException("会话授权范围无效");
                }
                grants.add(tool);
            }
            frame.add("sessionAllowedTools", grants);
        }
        if (model != null && !model.isBlank()) {
            if (model.length() > 256) { throw new IllegalArgumentException("模型标识过长"); }
            frame.addProperty("model", model);
        }
        if (providerId != null && !providerId.isBlank()) {
            if (!providerId.matches("[A-Za-z0-9_-]{1,256}") || model == null || model.isBlank()) {
                throw new IllegalArgumentException("供应商与模型必须同时选择");
            }
            frame.addProperty("providerId", providerId);
            if (routeRevision != null && !routeRevision.isBlank()) { frame.addProperty("routeRevision", routeRevision); }
        }
        if (sessionId != null && !sessionId.isBlank()) {
            frame.addProperty("sessionId", sessionId);
        }
        if (agentProfileId != null && !agentProfileId.isBlank()) {
            if (!agentProfileId.matches("[A-Za-z0-9_-]{1,256}")) { throw new IllegalArgumentException("Agent 标识无效"); }
            frame.addProperty("agentProfileId", agentProfileId);
        }
        if (reasoning != null && !reasoning.isBlank()) {
            if (!List.of("inherit", "off", "on", "低", "中", "高", "超高", "最高", "极限").contains(reasoning)) {
                throw new IllegalArgumentException("思考设置无效");
            }
            frame.addProperty("reasoning", reasoning);
        }
        if (taskMode.equals("chat")) { frame.addProperty("interactionMode", taskMode); }
        String scope = accessScope == null || accessScope.isBlank() ? "fullauto".equals(permissionMode) ? "machine" : "project" : accessScope;
        if (!List.of("project", "machine").contains(scope)) { throw new IllegalArgumentException("资源访问范围无效"); }
        if (taskMode.equals("chat") || "fullauto".equals(permissionMode)
            || accessScope != null && !accessScope.isBlank()) {
            frame.addProperty("accessScope", taskMode.equals("chat") ? "project" : scope);
        }
        if (!taskMode.equals("chat") && computerTarget != null && !computerTarget.isBlank()) {
            if (!scope.equals("machine") || computerTarget.length() > 1024 || !allowWrite) { throw new IllegalArgumentException("电脑操作授权无效"); }
            frame.addProperty("computerTarget", computerTarget);
        }
        if (taskMode.equals("chat")) { frame.addProperty("allowWrite", false); frame.add("sessionAllowedTools", new com.google.gson.JsonArray()); }
        return frame;
    }

    public String newRequestId() {
        return UUID.randomUUID().toString();
    }
}
