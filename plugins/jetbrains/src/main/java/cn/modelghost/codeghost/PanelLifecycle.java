package cn.modelghost.codeghost;

import java.util.ArrayList;
import java.util.List;

/** 面板记录与本地历史分离：关闭不删除会话，显式新建不偷偷恢复已关闭草稿。 */
public final class PanelLifecycle {
    public static final int MAX_OPEN_PANELS = 8;
    private PanelLifecycle() { }

    public static List<CodeGhostProjectState.Data> open(CodeGhostProjectState.Data root) {
        var result = new ArrayList<CodeGhostProjectState.Data>();
        if (root.panelOpen) { result.add(root); }
        for (var panel : root.panels) { if (panel.panelOpen) { result.add(panel); } }
        result.sort(java.util.Comparator.comparingInt(panel -> {
            int index = root.panelOrder.indexOf(panel.panelId); return index < 0 ? Integer.MAX_VALUE : index;
        }));
        return result;
    }

    public static CodeGhostProjectState.Data create(CodeGhostProjectState.Data root) {
        if (open(root).size() >= MAX_OPEN_PANELS) { throw new IllegalArgumentException("最多同时打开8个对话窗口，请先关闭一个窗口。"); }
        root.panels.removeIf(panel -> !panel.panelOpen && empty(panel));
        if (root.panels.size() >= 63) {
            // 已入历史且没有待处理内容的旧标签可回收，原会话仍在共享历史中。
            var retired = root.panels.stream().filter(item -> !item.panelOpen && !hasUnsentWork(item))
                .min(java.util.Comparator.comparingLong(item -> item.closedAt));
            if (retired.isPresent()) { root.panels.remove(retired.get()); }
            else { throw new IllegalArgumentException("已保留较多关闭草稿，请恢复并处理草稿后再新建。"); }
        }
        var panel = new CodeGhostProjectState.Data();
        panel.panelNumber = nextNumber(root); panel.model = root.model; panel.providerId = root.providerId;
        panel.routeRevision = root.routeRevision; panel.reasoning = root.reasoning; panel.sessions = root.sessions;
        root.panels.add(panel); return panel;
    }

    private static int nextNumber(CodeGhostProjectState.Data root) {
        int maximum = Math.max(root.nextPanelNumber, root.panelNumber);
        for (var panel : root.panels) { maximum = Math.max(maximum, panel.panelNumber); }
        root.nextPanelNumber = maximum + 1; return root.nextPanelNumber;
    }

    public static boolean empty(CodeGhostProjectState.Data panel) {
        return panel.sessionId.isBlank() && !hasUnsentWork(panel) && panel.conversations.stream().allMatch(PanelLifecycle::empty);
    }

    private static boolean hasUnsentWork(CodeGhostProjectState.Data panel) {
        return !panel.draft.isBlank() || !panel.queueJson.equals("[]")
            || !panel.draftAttachmentsJson.equals("[]") || !panel.referenceJson.equals("[]")
            || panel.conversations.stream().anyMatch(PanelLifecycle::hasUnsentWork);
    }

    public static String title(CodeGhostProjectState.Data panel) {
        return panel.panelTitle.isBlank() ? "标签页 " + panel.panelNumber : panel.panelTitle;
    }

    public static CodeGhostProjectState.Data reopen(CodeGhostProjectState.Data root) {
        if (open(root).size() >= MAX_OPEN_PANELS) { throw new IllegalArgumentException("最多同时打开8个对话窗口。"); }
        var candidates = new ArrayList<CodeGhostProjectState.Data>(); candidates.add(root); candidates.addAll(root.panels);
        var closed = candidates.stream().filter(item -> !item.panelOpen && item.closedAt > 0).toList();
        // 空窗口无需恢复，优先找回有草稿或历史的关闭窗口。
        var recoverable = closed.stream().filter(item -> !empty(item)).toList();
        var panel = (recoverable.isEmpty() ? closed : recoverable).stream()
            .max(java.util.Comparator.comparingLong(item -> item.closedAt))
            .orElseThrow(() -> new IllegalArgumentException("没有可恢复的已关闭窗口。"));
        panel.panelOpen = true; panel.closedAt = 0; return panel;
    }
}
