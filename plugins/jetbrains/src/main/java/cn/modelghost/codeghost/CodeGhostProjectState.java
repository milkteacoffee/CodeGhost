package cn.modelghost.codeghost;

import com.intellij.openapi.components.PersistentStateComponent;
import com.intellij.openapi.components.State;
import com.intellij.openapi.components.Storage;
import com.intellij.openapi.components.StoragePathMacros;
import org.jetbrains.annotations.NotNull;

@State(name = "CodeGhostProjectSession", storages = @Storage(StoragePathMacros.WORKSPACE_FILE))
public final class CodeGhostProjectState implements PersistentStateComponent<CodeGhostProjectState.Data> {
    public static final class Data {
        public String interactionMode = "execute";
        public String accessScope = "";
        public volatile String sessionId = "";
        public String model = "";
        public String providerId = "";
        public String routeRevision = "";
        public String reasoning = "";
        public String draft = "";
        public String queueJson = "[]";
        public String attachmentJson = "[]";
        public String draftAttachmentsJson = "[]";
        public String referenceJson = "[]";
        public String panelId = java.util.UUID.randomUUID().toString();
        public boolean panelOpen = true;
        public int panelNumber = 1;
        public int nextPanelNumber = 1;
        public String panelTitle = "";
        public String conversationId = java.util.UUID.randomUUID().toString();
        public String selectedConversationId = "";
        public String conversationTitle = "";
        public boolean conversationOpen = true;
        public long conversationClosedAt;
        public java.util.List<String> conversationOrder = new java.util.ArrayList<>();
        public java.util.List<Data> conversations = new java.util.ArrayList<>();
        public String selectedPanelId = "";
        public java.util.List<String> panelOrder = new java.util.ArrayList<>();
        public long closedAt;
        public java.util.List<Data> panels = new java.util.ArrayList<>();
        public java.util.List<SessionEntry> sessions = new java.util.ArrayList<>();
    }

    public static final class SessionEntry {
        public String id = "";
        public String title = "";
        public long updatedAt;
        public String providerId = "";
        public String model = "";
        public String routeRevision = "";
        public String reasoning = "";
        public SessionEntry() { }
        public SessionEntry(String id, String title) {
            this.id = id; this.title = title; this.updatedAt = System.currentTimeMillis();
        }
    }

    public static void remember(Data state, String title) {
        if (state.sessionId == null || !state.sessionId.matches("[A-Za-z0-9_-]{1,256}")) { return; }
        state.sessions.removeIf(entry -> entry.id.equals(state.sessionId));
        String compact = title.strip().replaceAll("[\\r\\n]+", " ");
        var entry = new SessionEntry(state.sessionId, compact.substring(0, Math.min(60, compact.length())));
        state.conversationTitle = entry.title;
        entry.providerId = state.providerId; entry.model = state.model; entry.routeRevision = state.routeRevision; entry.reasoning = state.reasoning;
        state.sessions.addFirst(entry);
        if (state.sessions.size() > 30) { state.sessions.subList(30, state.sessions.size()).clear(); }
    }

    private Data data = new Data();

    @Override
    public @NotNull Data getState() { return data; }

    @Override
    public void loadState(@NotNull Data state) {
        normalize(state);
        data = state;
    }

    private static void normalize(Data state) {
        if (!java.util.List.of("chat", "execute").contains(state.interactionMode == null ? "" : state.interactionMode)) { state.interactionMode = "execute"; }
        if (!java.util.List.of("", "project", "machine").contains(state.accessScope == null ? "" : state.accessScope)) { state.accessScope = ""; }
        if (state.sessionId == null) { state.sessionId = ""; }
        if (state.model == null) { state.model = ""; }
        if (state.providerId == null || !state.providerId.matches("[A-Za-z0-9_-]{1,256}")) {
            state.providerId = ""; state.model = "";
        }
        if (state.routeRevision == null) { state.routeRevision = ""; }
        if (state.reasoning == null || !java.util.List.of("", "inherit", "off", "on", "低", "中", "高", "超高", "最高", "极限").contains(state.reasoning)) {
            state.reasoning = "";
        }
        if (state.draft == null || state.draft.length() > 131072) { state.draft = ""; }
        if (state.queueJson == null || state.queueJson.length() > 2_000_000) { state.queueJson = "[]"; }
        if (state.attachmentJson == null || state.attachmentJson.length() > 8_000_000) { state.attachmentJson = "[]"; }
        if (state.draftAttachmentsJson == null || state.draftAttachmentsJson.length() > 100_000) { state.draftAttachmentsJson = "[]"; }
        if (state.referenceJson == null || state.referenceJson.length() > 500_000) { state.referenceJson = "[]"; }
        if (state.panelId == null || !state.panelId.matches("[A-Za-z0-9-]{1,80}")) { state.panelId = java.util.UUID.randomUUID().toString(); }
        if (state.panelTitle == null) { state.panelTitle = ""; }
        if (state.conversationId == null || !state.conversationId.matches("[A-Za-z0-9-]{1,80}")) { state.conversationId = java.util.UUID.randomUUID().toString(); }
        if (state.selectedConversationId == null) { state.selectedConversationId = ""; }
        if (state.conversationTitle == null) { state.conversationTitle = ""; }
        if (state.conversations == null) { state.conversations = new java.util.ArrayList<>(); }
        if (state.conversationOrder == null) { state.conversationOrder = new java.util.ArrayList<>(); }
        state.conversations = new java.util.ArrayList<>(state.conversations.stream().filter(item -> item != null && item != state).limit(63).toList());
        var conversationIds = new java.util.HashSet<String>(); conversationIds.add(state.conversationId);
        var conversationPanels = new java.util.HashSet<String>(); conversationPanels.add(state.panelId);
        for (var conversation : state.conversations) {
            conversation.conversations = new java.util.ArrayList<>(); conversation.panels = new java.util.ArrayList<>();
            normalize(conversation);
            if (!conversationIds.add(conversation.conversationId)) { conversation.conversationId = java.util.UUID.randomUUID().toString(); conversationIds.add(conversation.conversationId); }
            if (!conversationPanels.add(conversation.panelId)) { conversation.panelId = java.util.UUID.randomUUID().toString(); conversationPanels.add(conversation.panelId); }
        }
        state.conversationOrder = new java.util.ArrayList<>(state.conversationOrder.stream().filter(conversationIds::contains).distinct().limit(64).toList());
        state.conversationTitle = state.conversationTitle.strip().replaceAll("[\\r\\n\\p{Cntrl}]", " ");
        if (state.conversationTitle.length() > 120) { state.conversationTitle = state.conversationTitle.substring(0, 120); }
        if (ConversationLifecycle.entries(state).isEmpty()) { state.conversationOpen = true; }
        state.panelTitle = state.panelTitle.strip().replaceAll("[\\r\\n\\p{Cntrl}]", " ");
        if (state.panelTitle.length() > 80) { state.panelTitle = state.panelTitle.substring(0, 80); }
        state.panelNumber = Math.max(1, state.panelNumber);
        if (state.selectedPanelId == null) { state.selectedPanelId = ""; }
        if (state.panelOrder == null) { state.panelOrder = new java.util.ArrayList<>(); }
        if (state.sessions == null) { state.sessions = new java.util.ArrayList<>(); }
        state.sessions = new java.util.ArrayList<>(state.sessions.stream().filter(entry -> entry != null
            && entry.id != null && entry.id.matches("[A-Za-z0-9_-]{1,256}") && entry.title != null).limit(30).toList());
        var children = state.panels == null ? java.util.List.<Data>of() : new java.util.ArrayList<>(state.panels);
        state.panels = new java.util.ArrayList<>();
        var ids = new java.util.HashSet<String>(); ids.add(state.panelId);
        int number = state.panelNumber;
        for (var child : children.stream().filter(child -> child != null && child != state).limit(64).toList()) {
            child.panels = new java.util.ArrayList<>(); normalize(child); state.panels.add(child);
            if (!ids.add(child.panelId)) { child.panelId = java.util.UUID.randomUUID().toString(); ids.add(child.panelId); }
            if (child.panelNumber <= number) { child.panelNumber = number + 1; }
            number = child.panelNumber;
        }
        state.nextPanelNumber = Math.max(state.nextPanelNumber, number);
    }
}
