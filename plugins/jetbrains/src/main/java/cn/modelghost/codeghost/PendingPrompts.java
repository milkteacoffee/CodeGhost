package cn.modelghost.codeghost;

import java.util.ArrayList;
import java.util.List;

/** A queued request keeps the prompt, context snapshot and selected execution controls together. */
public final class PendingPrompts {
    public static final int LIMIT = 200;
    public record Prompt(String text, List<ContextDraft.Reference> references, String model,
                         String permission, String reasoning, String profileId, List<String> attachmentPaths, String providerId, String routeRevision,
                         java.util.Map<String, String> attachmentPreviews) {
        public Prompt(String text, List<ContextDraft.Reference> references, String model, String permission,
            String reasoning, String profileId, List<String> attachmentPaths) {
            this(text, references, model, permission, reasoning, profileId, attachmentPaths, "", "", java.util.Map.of());
        }
        public Prompt(String text, List<ContextDraft.Reference> references, String model, String permission,
            String reasoning, String profileId) { this(text, references, model, permission, reasoning, profileId, List.of()); }
        public Prompt { references = List.copyOf(references); attachmentPaths = List.copyOf(attachmentPaths); attachmentPreviews = java.util.Map.copyOf(attachmentPreviews); }
    }
    private final List<Prompt> items = new ArrayList<>();
    private long revision;
    public long revision() { return revision; }

    public void add(Prompt value) {
        if (items.size() >= LIMIT) { throw new IllegalArgumentException("待执行任务最多 200 条"); }
        if (value.text().isBlank()) { throw new IllegalArgumentException("任务不能为空"); }
        items.add(value);
        revision++;
    }
    public List<Prompt> items() { return List.copyOf(items); }
    /** 历史切换不能改变待执行任务所属的会话，队列清空后才允许读取历史。 */
    public void requireEmptyForHistory() {
        if (!items.isEmpty()) { throw new IllegalArgumentException("请先完成或移除待执行任务，再切换历史会话"); }
    }
    public void remove(int index) { items.remove(index); revision++; }
    public void clear() { items.clear(); revision++; }
    public void move(int index, int direction) {
        int destination = index + direction;
        if (destination < 0 || destination >= items.size()) { return; }
        java.util.Collections.swap(items, index, destination);
        revision++;
    }
    public void moveToFront(int index) {
        if (index < 0 || index >= items.size()) { throw new IllegalArgumentException("待执行任务已变化，请刷新后重试。"); }
        var selected = items.remove(index); items.addFirst(selected); revision++;
    }
}
