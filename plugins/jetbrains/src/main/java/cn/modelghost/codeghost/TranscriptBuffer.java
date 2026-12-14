package cn.modelghost.codeghost;

public final class TranscriptBuffer {
    public record Batch(String text, long omitted) { }
    private static final int LIMIT = 200000;
    private final StringBuilder buffer = new StringBuilder();
    private long omitted;

    public synchronized void append(String text) {
        if (text.length() >= LIMIT) {
            omitted += buffer.length() + text.length() - LIMIT;
            buffer.setLength(0);
            buffer.append(text, text.length() - LIMIT, text.length());
        } else {
            buffer.append(text);
            int excess = buffer.length() - LIMIT;
            if (excess > 0) { buffer.delete(0, excess); omitted += excess; }
        }
    }

    public synchronized Batch drain() {
        Batch batch = new Batch(buffer.toString(), omitted);
        buffer.setLength(0);
        omitted = 0;
        return batch;
    }
}
