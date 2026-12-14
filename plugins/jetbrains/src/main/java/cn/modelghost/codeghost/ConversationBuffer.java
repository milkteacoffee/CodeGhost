package cn.modelghost.codeghost;

import java.util.ArrayDeque;
import java.util.List;

public final class ConversationBuffer {
    public record Event(String kind, String text, boolean success, String stepId, String preview, String summary) {
        int size() { return text.length() + stepId.length() + preview.length() + summary.length(); }
    }
    public record Batch(List<Event> events, long omitted) { }
    private final ArrayDeque<Event> events = new ArrayDeque<>();
    private int characters;
    private long omitted;

    public synchronized void add(String kind, String text) { add(kind, text, true); }

    public synchronized void add(String kind, String text, boolean success) {
        add(kind, text, success, "", "", "");
    }

    public synchronized void add(String kind, String text, boolean success, String stepId, String preview, String summary) {
        String content = text == null ? "" : text;
        if (content.length() > 200000) { omitted += content.length() - 200000; content = content.substring(content.length() - 200000); }
        if (kind.equals("text") && !events.isEmpty() && events.getLast().kind().equals(kind)) {
            Event previous = events.removeLast(); characters -= previous.text().length();
            content = previous.text() + content;
        }
        if ((kind.equals("thinking") || kind.equals("text-snapshot")) && !events.isEmpty() && events.getLast().kind().equals(kind)) {
            characters -= events.removeLast().text().length();
        }
        Event event = new Event(kind, content, success, bounded(stepId, 24), bounded(preview, 1600), bounded(summary, 400));
        events.addLast(event);
        characters += event.size();
        while (events.size() > 512 || characters > 200000) {
            Event first = events.removeFirst(); characters -= first.size(); omitted += Math.max(1, first.size());
            if (events.isEmpty() && first.text().length() > 200000) {
                String tail = first.text().substring(first.text().length() - 200000);
                events.add(new Event(first.kind(), tail, first.success(), "", "", ""));
                characters = tail.length(); omitted -= tail.length();
            }
        }
    }

    private static String bounded(String value, int limit) {
        return value == null ? "" : value.substring(0, Math.min(value.length(), limit));
    }

    public synchronized Batch drain() {
        Batch batch = new Batch(List.copyOf(events), omitted);
        events.clear(); characters = 0; omitted = 0; return batch;
    }
}
