package cn.modelghost.codeghost;

import java.util.ArrayList;
import java.util.List;

/** 一级标签下的独立会话槽；槽内草稿和队列不会因切换而覆盖另一会话。 */
public final class ConversationLifecycle {
    public static final int MAX_CONVERSATIONS = 32;
    private ConversationLifecycle() { }

    public static List<CodeGhostProjectState.Data> all(CodeGhostProjectState.Data tab) {
        var entries = new ArrayList<CodeGhostProjectState.Data>(); entries.add(tab); entries.addAll(tab.conversations); return entries;
    }

    public static List<CodeGhostProjectState.Data> entries(CodeGhostProjectState.Data tab) {
        return all(tab).stream().filter(item -> item.conversationOpen).sorted(java.util.Comparator.comparingInt(item -> {
            int position = tab.conversationOrder.indexOf(item.conversationId); return position < 0 ? Integer.MAX_VALUE : position;
        })).toList();
    }

    public static CodeGhostProjectState.Data active(CodeGhostProjectState.Data tab) {
        var opened = entries(tab);
        if (opened.isEmpty()) { tab.conversationOpen = true; return tab; }
        return opened.stream().filter(item -> item.conversationId.equals(tab.selectedConversationId))
            .findFirst().orElse(opened.get(0));
    }

    public static CodeGhostProjectState.Data create(CodeGhostProjectState.Data tab, CodeGhostProjectState.Data source) {
        if (entries(tab).size() >= MAX_CONVERSATIONS) { throw new IllegalArgumentException("一个标签最多保留32个对话，请先关闭不用的对话。"); }
        if (tab.conversations.size() >= 63) { throw new IllegalArgumentException("已保留较多关闭对话，请恢复并处理草稿后再创建。"); }
        var entry = new CodeGhostProjectState.Data(); entry.panelNumber = tab.panelNumber;
        entry.providerId = source.providerId; entry.model = source.model; entry.routeRevision = source.routeRevision;
        entry.reasoning = source.reasoning; entry.sessions = tab.sessions;
        tab.conversations.add(entry); tab.selectedConversationId = entry.conversationId; return entry;
    }

    public static CodeGhostProjectState.Data reopen(CodeGhostProjectState.Data tab) {
        if (entries(tab).size() >= MAX_CONVERSATIONS) { throw new IllegalArgumentException("打开的对话已达上限"); }
        var entry = all(tab).stream().filter(item -> !item.conversationOpen)
            .max(java.util.Comparator.comparingLong(item -> item.conversationClosedAt))
            .orElseThrow(() -> new IllegalArgumentException("没有可恢复的已关闭对话"));
        entry.conversationOpen = true; return entry;
    }

    /** 复制未发送草稿及引用，不复制执行队列，也不触发发送。 */
    public static CodeGhostProjectState.Data duplicate(CodeGhostProjectState.Data tab, CodeGhostProjectState.Data source) {
        if (!source.sessionId.isBlank()) { throw new IllegalArgumentException("已保存会话必须通过共享存储分支"); }
        var copied = create(tab, source);
        copied.draft = source.draft; copied.referenceJson = source.referenceJson;
        copied.draftAttachmentsJson = source.draftAttachmentsJson;
        copied.conversationTitle = title(source) + " 副本";
        return copied;
    }

    public static void move(CodeGhostProjectState.Data tab, String source, String target) {
        var ids = new ArrayList<>(entries(tab).stream().map(item -> item.conversationId).toList());
        if (!ids.contains(source) || !ids.contains(target)) { throw new IllegalArgumentException("对话排序目标已变化"); }
        if (source.equals(target)) { return; }
        ids.remove(source); ids.add(ids.indexOf(target), source); tab.conversationOrder = ids;
    }

    public static String title(CodeGhostProjectState.Data entry) {
        if (!entry.conversationTitle.isBlank()) { return entry.conversationTitle; }
        return entry.sessionId.isBlank() ? "新对话" : entry.sessions.stream().filter(item -> item.id.equals(entry.sessionId))
            .map(item -> item.title).findFirst().orElse("历史对话");
    }
}
