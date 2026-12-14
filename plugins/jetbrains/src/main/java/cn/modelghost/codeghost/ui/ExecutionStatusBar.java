package cn.modelghost.codeghost.ui;

import java.awt.BorderLayout;
import java.awt.Color;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import javax.swing.BorderFactory;
import javax.swing.JLabel;
import javax.swing.JPanel;
import javax.swing.UIManager;

/** Counters come from received events. Heartbeats never count as model progress. */
public final class ExecutionStatusBar extends JPanel {
    private final JLabel state = label();
    private final JLabel statistics = label();
    private final JLabel additions = label();
    private final JLabel deletions = label();
    private final JPanel fileChanges = new JPanel(new java.awt.FlowLayout(java.awt.FlowLayout.LEFT, 4, 0));
    private final Set<String> tools = new HashSet<>();
    private final Set<String> finishedTools = new HashSet<>();
    private final Set<String> changedPaths = new HashSet<>();
    private final Map<String, String> tasks = new HashMap<>();
    private long startedAt;
    private long endedAt;
    private long firstOutputAt;
    private long textCharacters;
    private long outputTokens = -1;
    private boolean estimated = true;
    private boolean running;
    private String phase = "就绪";

    public ExecutionStatusBar() {
        super(new BorderLayout(4, 3));
        setOpaque(false);
        setBorder(BorderFactory.createEmptyBorder(5, 8, 4, 8));
        add(state, BorderLayout.NORTH);
        JPanel footer = new JPanel(new WrappingFlowLayout(2)); footer.setOpaque(false);
        fileChanges.setOpaque(false); fileChanges.add(additions); fileChanges.add(deletions); fileChanges.setVisible(false);
        additions.setForeground(new Color(54, 155, 102)); deletions.setForeground(new Color(212, 84, 95));
        footer.add(statistics); footer.add(fileChanges); add(footer, BorderLayout.SOUTH);
        setVisible(false);
    }

    public void begin(long now) {
        clear(); startedAt = now; running = true; phase = "连接中";
        setVisible(true); tick(now);
    }

    public void clear() {
        tools.clear(); finishedTools.clear(); changedPaths.clear(); tasks.clear();
        startedAt = 0; endedAt = 0; firstOutputAt = 0; textCharacters = 0; outputTokens = -1;
        running = false; estimated = true; phase = "就绪"; state.setText(""); statistics.setText(""); fileChanges.setVisible(false); setVisible(false);
    }

    public void phase(String value) { phase = value; tick(System.nanoTime()); }

    public void text(String value, long now) {
        if (value.isEmpty()) { return; }
        if (firstOutputAt == 0) { firstOutputAt = now; }
        textCharacters += value.codePointCount(0, value.length());
        phase = "生成中";
    }

    public void tool(String id, boolean finished, String changedPath) {
        if (!id.isBlank()) { tools.add(id); if (finished) { finishedTools.add(id); } }
        if (!changedPath.isBlank()) { changedPaths.add(changedPath); }
        phase = finished ? "继续处理" : "工具执行中";
    }

    public void subagent(String id, String status) { tasks.put(id, status); }
    public void fileChanges(long added, long removed, boolean exact) {
        additions.setText((exact ? "+" : "至少 +") + added); deletions.setText("−" + removed);
        String scope = "仅比较本轮检查点记录的路径与当前磁盘" + (exact ? "" : "，部分文件无法精确计数");
        additions.setToolTipText(scope); deletions.setToolTipText(scope); fileChanges.setVisible(true);
    }
    public void usage(long tokens, boolean isEstimate) { if (tokens >= 0) { outputTokens = tokens; estimated = isEstimate; } }
    public void finish(String outcome, long now) { running = false; phase = outcome; endedAt = now; tick(now); }

    public void tick(long now) {
        if (startedAt == 0) { return; }
        long clock = running ? now : endedAt;
        long seconds = Math.max(0, (clock - startedAt) / 1_000_000_000L);
        String elapsed = seconds >= 60 ? seconds / 60 + "分" + seconds % 60 + "秒" : seconds + "秒";
        String speed = "";
        if (firstOutputAt != 0 && clock - firstOutputAt >= 1_000_000_000L) {
            double rate = (outputTokens >= 0 ? outputTokens : textCharacters / 4.0) / ((clock - firstOutputAt) / 1_000_000_000.0);
            speed = String.format(Locale.ROOT, " · %s%.1f tok/s%s", estimated ? "~" : "", rate, estimated ? "（估算）" : "");
        }
        state.setText(phase + " · " + elapsed + speed);
        long completed = tasks.values().stream().filter("completed"::equals).count();
        String details = "工具 " + finishedTools.size() + "/" + tools.size();
        if (!tasks.isEmpty()) { details += "   ·   子任务 " + completed + "/" + tasks.size(); }
        if (!changedPaths.isEmpty()) { details += "   ·   修改文件 " + changedPaths.size(); }
        if (outputTokens >= 0) { details += "   ·   输出 " + outputTokens + " Token" + (estimated ? "（估算）" : ""); }
        statistics.setText(details);
    }

    private static JLabel label() {
        JLabel value = new JLabel();
        value.putClientProperty("html.disable", Boolean.TRUE);
        Color muted = UIManager.getColor("Label.disabledForeground");
        if (muted != null) { value.setForeground(muted); }
        value.setFont(value.getFont().deriveFont(Math.max(11f, value.getFont().getSize2D() - 1)));
        return value;
    }
}
