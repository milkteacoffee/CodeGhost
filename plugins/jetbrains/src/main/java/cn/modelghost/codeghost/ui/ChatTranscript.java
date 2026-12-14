package cn.modelghost.codeghost.ui;

import java.awt.BorderLayout;
import java.awt.Color;
import java.awt.Dimension;
import java.awt.FlowLayout;
import java.awt.Font;
import java.awt.BasicStroke;
import java.awt.Graphics;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.geom.Path2D;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import javax.swing.BorderFactory;
import javax.swing.BoxLayout;
import javax.swing.JButton;
import javax.swing.JEditorPane;
import javax.swing.JLabel;
import javax.swing.JPanel;
import javax.swing.JScrollPane;
import javax.swing.Scrollable;
import javax.swing.SwingConstants;
import javax.swing.UIManager;
import javax.swing.event.HyperlinkEvent;
import javax.swing.text.html.HTMLEditorKit;

public final class ChatTranscript extends JPanel implements Scrollable {
    public record Message(String role, String text, boolean truncated) { }
    private enum StepState { IDLE, ACTIVE, SUCCESS, FAILURE, INTERRUPTED }
    private final ArrayList<Entry> entries = new ArrayList<>();
    private final Consumer<String> copy;
    private final Consumer<String> edit;
    private final Consumer<String> retry;
    private final MarkdownRenderer.Highlighter highlighter;
    private Entry streaming;
    private Entry thinking;
    private final java.util.Map<String, Entry> subagents = new java.util.HashMap<>();
    private String searchQuery = "";
    private int searchIndex = -1;
    private long omitted;
    private boolean running;
    private javax.swing.Icon toolIcon;
    private javax.swing.Icon subagentIcon;

    public ChatTranscript(Consumer<String> copy, Consumer<String> edit, Consumer<String> retry,
                          MarkdownRenderer.Highlighter highlighter) {
        this.copy = copy; this.edit = edit; this.retry = retry; this.highlighter = highlighter;
        setLayout(new BoxLayout(this, BoxLayout.Y_AXIS));
        setBorder(BorderFactory.createEmptyBorder(4, 4, 12, 4));
    }

    public void clear() { entries.clear(); subagents.clear(); removeAll(); streaming = null; thinking = null; omitted = 0; revalidate(); repaint(); }

    public void setStepIcons(javax.swing.Icon tool, javax.swing.Icon subagent) { toolIcon = tool; subagentIcon = subagent; }

    public void beginTurn(String prompt, String references) {
        streaming = null; thinking = null; subagents.clear();
        Entry entry = add("user", prompt, false);
        if (!references.isBlank()) { entry.meta.setText(references); entry.meta.setVisible(true); }
    }

    public void appendText(String text) {
        if (text.isEmpty()) { return; }
        completeThinking();
        if (streaming == null) { streaming = add("assistant", "", false); }
        streaming.source.append(text);
        int excess = streaming.source.length() - 200000;
        if (excess > 0) { streaming.source.delete(0, excess); omitted += excess; }
        streaming.render(); trim(false);
    }

    public void thinking(String text) {
        if (thinking == null) { thinking = add("thinking", "", true); }
        thinking.stepState = StepState.ACTIVE;
        thinking.source.setLength(0);
        thinking.source.append(text, 0, Math.min(20000, text.length()));
        thinking.meta.setText(text.length() > 20000 ? "摘要超过展示上限，已截断" : "生成中");
        thinking.meta.setVisible(true); thinking.render();
    }

    /** 完整快照替换当前草稿，保留旧版增量事件的appendText路径。 */
    public void replaceText(String text) {
        completeThinking();
        if (streaming == null) { streaming = add("assistant", "", false); }
        streaming.source.setLength(0);
        streaming.source.append(text, Math.max(0, text.length() - 200000), text.length());
        streaming.render(); trim(false);
    }

    public void activity(String tool) {
        activity(tool, "", "");
    }

    public void activity(String tool, String stepId, String preview) {
        completeThinking();
        streaming = null;
        Entry entry = add("tool", tool, true);
        entry.toolName = tool;
        entry.stepId = stepId;
        entry.updateTool(preview, "", StepState.ACTIVE);
    }

    public void tool(String tool, boolean success) {
        tool(tool, success, "", "", "");
    }

    public void tool(String tool, boolean success, String stepId, String preview, String summary) {
        completeThinking();
        streaming = null;
        Entry pending = null;
        for (int index = entries.size() - 1; index >= 0; index--) {
            Entry entry = entries.get(index);
            if (entry.role.equals("tool") && entry.stepState == StepState.ACTIVE && entry.toolName.equals(tool)
                && entry.stepId.equals(stepId)) { pending = entry; break; }
        }
        if (pending == null) {
            pending = add("tool", tool, true);
            pending.toolName = tool;
        }
        pending.updateTool(preview, summary, success ? StepState.SUCCESS : StepState.FAILURE);
    }

    public void notice(String text) { streaming = null; add("notice", text, false); }

    public void subagent(String id, String task, String status, int toolCount, String summary) {
        Entry entry = subagents.get(id);
        if (entry == null) { entry = add("subagent", "", true); subagents.put(id, entry); }
        entry.stepState = switch (status) {
            case "running" -> StepState.ACTIVE;
            case "completed" -> StepState.SUCCESS;
            case "failed", "blocked", "conflict" -> StepState.FAILURE;
            case "cancelled" -> StepState.INTERRUPTED;
            default -> StepState.IDLE;
        };
        String state = switch (status) {
            case "running" -> "运行中"; case "completed" -> "已完成"; case "failed" -> "失败";
            case "blocked" -> "已阻断"; case "conflict" -> "存在冲突"; case "cancelled" -> "已停止"; default -> "排队中";
        };
        entry.setTitle("子代理 · " + task);
        entry.badge.setText(state + (toolCount >= 0 ? " · " + toolCount + " 个工具" : ""));
        entry.badge.setVisible(true);
        entry.source.setLength(0); entry.source.append(summary);
        entry.meta.setText(summary); entry.meta.setVisible(!summary.isBlank());
        entry.meta.setToolTipText("摘要：" + summary);
        entry.render(); entry.repaint();
    }

    private void completeThinking() {
        if (thinking == null) { return; }
        thinking.stepState = StepState.IDLE;
        thinking.meta.setText("模型返回的摘要");
        thinking.repaint();
        thinking = null;
    }

    public void finish(String outcome) {
        completeThinking();
        for (Entry entry : entries) {
            if (entry.role.equals("subagent") && (entry.stepState == StepState.ACTIVE || entry.stepState == StepState.IDLE)) {
                entry.badge.setText(entry.stepState == StepState.IDLE ? "未执行" : "未确认结果"); entry.stepState = StepState.INTERRUPTED;
            } else if (entry.role.equals("tool") && entry.stepState == StepState.ACTIVE) {
                entry.updateTool(entry.preview, "未收到结果", StepState.INTERRUPTED);
            }
        }
        streaming = null; thinking = null;
        add("notice", outcome, false);
    }

    public void history(List<Message> messages, boolean prepend) {
        if (!prepend) { clear(); }
        var additions = new ArrayList<Entry>();
        for (Message message : messages) {
            String role = List.of("user", "assistant", "notice", "thinking", "tool-history").contains(message.role()) ? message.role() : "notice";
            Entry entry = new Entry(role, message.text(), role.equals("thinking") || role.equals("tool-history"));
            if (message.truncated()) { entry.meta.setText("本条展示已截断；完整内容仍在本地会话"); entry.meta.setVisible(true); }
            additions.add(entry);
        }
        if (prepend) { entries.addAll(0, additions); }
        else { entries.addAll(additions); }
        removeAll(); for (Entry entry : entries) { add(entry); }
        streaming = null; thinking = null; trim(prepend); setRunning(running); revalidate(); repaint();
    }

    public void setRunning(boolean value) {
        running = value;
        for (Entry entry : entries) { entry.editButton.setEnabled(!value); entry.retryButton.setEnabled(!value); }
    }

    public long takeOmitted() { long value = omitted; omitted = 0; return value; }
    public int messageCount() { return entries.size(); }
    public String plainText() { return entries.stream().map(entry -> entry.source.toString()).collect(java.util.stream.Collectors.joining("\n")); }

    private record SearchHit(Entry entry, int offset) { }

    public String find(String query, int direction) {
        var hits = new ArrayList<SearchHit>();
        for (Entry entry : entries) {
            entry.body.getHighlighter().removeAllHighlights();
            if (query.isBlank()) { continue; }
            try {
                String value = entry.body.getDocument().getText(0, entry.body.getDocument().getLength());
                for (int offset = 0; offset <= value.length() - query.length(); offset++) {
                    if (value.regionMatches(true, offset, query, 0, query.length())) { hits.add(new SearchHit(entry, offset)); }
                }
            } catch (javax.swing.text.BadLocationException error) { throw new IllegalStateException(error); }
        }
        if (!query.equals(searchQuery)) { searchIndex = -1; }
        searchQuery = query;
        if (query.isBlank()) { searchIndex = -1; return ""; }
        if (hits.isEmpty()) { searchIndex = -1; return "0/0"; }
        searchIndex = Math.floorMod(searchIndex < 0 ? 0 : searchIndex + direction, hits.size());
        SearchHit hit = hits.get(searchIndex);
        hit.entry().body.setVisible(true);
        try {
            hit.entry().body.getHighlighter().addHighlight(hit.offset(), hit.offset() + query.length(),
                new javax.swing.text.DefaultHighlighter.DefaultHighlightPainter(new Color(178, 126, 35, 100)));
            hit.entry().body.setCaretPosition(hit.offset());
        } catch (javax.swing.text.BadLocationException error) { throw new IllegalStateException(error); }
        revalidate();
        javax.swing.SwingUtilities.invokeLater(() -> hit.entry().scrollRectToVisible(new java.awt.Rectangle(0, 0, hit.entry().getWidth(), hit.entry().getHeight())));
        return (searchIndex + 1) + "/" + hits.size();
    }

    private Entry add(String role, String text, boolean collapsible) {
        Entry entry = new Entry(role, text, collapsible);
        entries.add(entry); add(entry); trim(false); setRunning(running); revalidate(); repaint(); return entry;
    }

    private void trim(boolean prepend) {
        int characters = entries.stream().mapToInt(entry -> entry.source.length()).sum();
        while (entries.size() > 400 || characters > 200000 && entries.size() > 1) {
            Entry removed = entries.remove(prepend ? entries.size() - 1 : 0);
            characters -= removed.source.length(); omitted += Math.max(1, removed.source.length()); remove(removed);
            if (streaming == removed) { streaming = null; }
            if (thinking == removed) { thinking = null; }
            subagents.values().removeIf(entry -> entry == removed);
        }
    }

    private final class Entry extends JPanel {
        private final String role;
        private final StringBuilder source = new StringBuilder();
        private final JLabel title = new JLabel();
        private final JLabel meta = new JLabel();
        private final JLabel badge = new JLabel();
        private final JEditorPane body = new JEditorPane();
        private final JButton editButton = new JButton("编辑");
        private final JButton retryButton = new JButton("重发");
        private List<MarkdownRenderer.CodeBlock> code = List.of();
        private StepState stepState = StepState.IDLE;
        private String stepId = "";
        private String toolName = "";
        private String preview = "";

        private Entry(String role, String text, boolean collapsible) {
            super(new BorderLayout(0, 5));
            this.role = role; source.append(text);
            setAlignmentX(LEFT_ALIGNMENT);
            setBorder(BorderFactory.createEmptyBorder(6, rail() * 2 + 9, 8, 8));
            setOpaque(false);
            JPanel header = new JPanel(new BorderLayout(6, 0)); header.setOpaque(false);
            JPanel actions = new JPanel(new FlowLayout(FlowLayout.RIGHT, 2, 0)); actions.setOpaque(false);
            setTitle(switch (role) { case "user" -> "你"; case "assistant" -> "CodeGhost";
                case "thinking" -> "思考摘要"; case "tool", "tool-history" -> "工具执行"; default -> "执行记录"; });
            title.putClientProperty("html.disable", Boolean.TRUE);
            if (role.equals("subagent")) { title.setIcon(subagentIcon); }
            if (role.equals("tool")) { title.setIcon(toolIcon); }
            title.setFont(title.getFont().deriveFont(Font.BOLD));
            header.add(title, BorderLayout.CENTER);
            badge.putClientProperty("html.disable", Boolean.TRUE); badge.setVisible(false); actions.add(badge);
            JButton copyButton = new JButton("复制");
            copyButton.addActionListener(event -> copy.accept(source.toString()));
            ContextBar.compactButton(copyButton);
            if (!role.equals("subagent")) { actions.add(copyButton); }
            if (role.equals("user")) {
                editButton.setToolTipText("恢复为草稿，支持增删文件引用，确认后再发送");
                retryButton.setToolTipText("确认后作为新一轮重新发送本条文本；不会撤销既有操作或自动还原引用");
                editButton.addActionListener(event -> { if (!running) { edit.accept(source.toString()); } });
                retryButton.addActionListener(event -> { if (!running) { retry.accept(source.toString()); } });
                ContextBar.compactButton(editButton); ContextBar.compactButton(retryButton);
                actions.add(editButton); actions.add(retryButton);
                for (var action : actions.getComponents()) { action.setForeground(new Color(245, 248, 255)); }
            }
            if (collapsible) {
                JButton details = new JButton("详情"); ContextBar.compactButton(details);
                details.addActionListener(event -> { body.setVisible(!body.isVisible()); revalidate(); });
                actions.add(details);
            }
            header.add(actions, BorderLayout.EAST); add(header, BorderLayout.NORTH);
            body.putClientProperty(JEditorPane.HONOR_DISPLAY_PROPERTIES, Boolean.TRUE);
            body.setEditable(false); body.setEditorKit(new HTMLEditorKit()); body.setOpaque(false);
            body.setBorder(BorderFactory.createEmptyBorder()); body.setMinimumSize(new Dimension(0, 0));
            body.addHyperlinkListener(event -> {
                if (event.getEventType() != HyperlinkEvent.EventType.ACTIVATED) { return; }
                String target = event.getDescription();
                if (target != null && target.matches("codeghost-copy:[0-9]{1,6}")) {
                    int index = Integer.parseInt(target.substring("codeghost-copy:".length()));
                    if (index < code.size()) { copy.accept(code.get(index).text()); }
                }
            });
            body.setVisible(!collapsible); add(body, BorderLayout.CENTER);
            meta.putClientProperty("html.disable", Boolean.TRUE); meta.setVisible(false); add(meta, BorderLayout.SOUTH);
            render();
        }

        private void setTitle(String value) { title.setText(value.length() > 100 ? value.substring(0, 100) + "…" : value); title.setToolTipText(value); }

        private void updateTool(String command, String summary, StepState state) {
            if (!command.isBlank()) { preview = command; }
            boolean wasExpanded = body.isVisible();
            stepState = state;
            String status = switch (state) {
                case ACTIVE -> "执行中"; case SUCCESS -> "已完成"; case FAILURE -> "工具警告"; default -> "未确认结果";
            };
            setTitle(toolLabel(toolName) + " · " + status);
            source.setLength(0);
            source.append(toolName);
            if (!preview.isBlank()) { source.append('\n').append(preview); }
            if (!summary.isBlank()) { source.append('\n').append(summary); }
            String detail = !summary.isBlank() && !preview.isBlank() ? summary + " · " + preview
                : !summary.isBlank() ? summary : preview;
            meta.setText(detail);
            meta.setToolTipText(null);
            meta.setVisible(!detail.isBlank());
            meta.setFont(meta.getFont().deriveFont(Font.PLAIN, Math.max(11, getFont().getSize() - 1)));
            body.setVisible(wasExpanded || state == StepState.FAILURE);
            render();
            trim(false);
            repaint();
        }

        private int rail() { return Math.max(9, getFont().getSize() * 3 / 4); }

        @Override public void doLayout() {
            if (role.equals("user")) {
                int inset = Math.max(40, getWidth() / 7);
                if (getInsets().left != inset) { setBorder(BorderFactory.createEmptyBorder(8, inset, 10, 10)); }
            }
            super.doLayout();
        }

        @Override protected void paintComponent(Graphics graphics) {
            super.paintComponent(graphics);
            Graphics2D canvas = (Graphics2D) graphics.create();
            try {
                canvas.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
                Color foreground = getForeground();
                Color surface = UIManager.getColor("TextField.background");
                if (surface == null) { surface = getBackground(); }
                if (List.of("user", "tool", "thinking", "tool-history", "subagent").contains(role)) {
                    canvas.setColor(role.equals("user") ? new Color(35, 96, 174) : surface);
                    int left = getInsets().left - 6;
                    canvas.fillRoundRect(left, 2, Math.max(0, getWidth() - left - 1), getHeight() - 4, 10, 10);
                }
                if (role.equals("user")) { return; }
                int x = rail();
                int y = getInsets().top + Math.max(8, title.getHeight() / 2);
                canvas.setColor(new Color(foreground.getRed(), foreground.getGreen(), foreground.getBlue(), 48));
                canvas.drawLine(x, 0, x, getHeight());
                canvas.setColor(surface);
                canvas.fillOval(x - 7, y - 7, 14, 14);
                paintMark(canvas, x, y, foreground);
            } finally { canvas.dispose(); }
        }

        private void paintMark(Graphics2D canvas, int x, int y, Color foreground) {
            Color mark = switch (stepState) {
                case SUCCESS -> themeColor("Component.successFocusColor", new Color(54, 151, 91));
                case FAILURE -> themeColor("Component.errorFocusColor", new Color(217, 73, 81));
                case ACTIVE -> new Color(211, 147, 56);
                case INTERRUPTED -> new Color(188, 132, 52);
                default -> foreground;
            };
            canvas.setColor(mark);
            canvas.setStroke(new BasicStroke(1.5f, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
            if (stepState == StepState.SUCCESS) {
                Path2D check = new Path2D.Float();
                check.moveTo(x - 4, y); check.lineTo(x - 1, y + 3); check.lineTo(x + 4, y - 3);
                canvas.draw(check);
            } else if (stepState == StepState.FAILURE) {
                canvas.drawLine(x - 3, y - 3, x + 3, y + 3);
                canvas.drawLine(x + 3, y - 3, x - 3, y + 3);
            } else if (stepState == StepState.ACTIVE) {
                int angle = (int) ((System.nanoTime() / 2_500_000L) % 360);
                canvas.drawArc(x - 5, y - 5, 10, 10, -angle, 260);
            } else {
                canvas.drawOval(x - 3, y - 3, 6, 6);
            }
        }

        private void render() {
            MarkdownRenderer.Rendered rendered = role.equals("assistant") ? MarkdownRenderer.render(source.toString(), highlighter)
                : role.equals("tool") && !preview.isBlank() ? new MarkdownRenderer.Rendered(
                    "<pre>" + MarkdownRenderer.escape(preview) + "</pre><p>" + MarkdownRenderer.escape(meta.getText()) + "</p>", List.of())
                : new MarkdownRenderer.Rendered(MarkdownRenderer.escape(source.toString()).replace("\n", "<br>"), List.of());
            code = rendered.code();
            Color foreground = UIManager.getColor("Label.foreground");
            if (role.equals("user")) { foreground = new Color(245, 248, 255); title.setForeground(foreground); meta.setForeground(foreground); }
            Color background = UIManager.getColor("TextField.background");
            Color muted = UIManager.getColor("Label.disabledForeground");
            String css = "body {margin:0; color:" + hex(foreground, "#bbbbbb") + "; font-family:sans-serif; font-size:"
                + Math.max(11, getFont().getSize()) + "pt;} .line,.list {padding-bottom:3px;} .space {height:9px;}"
                + "pre {padding:10px; margin-top:3px; background:" + hex(background, "#222222") + "; font-family:monospace;}"
                + "code {font-family:monospace;} .code-header {padding-top:9px; color:" + hex(muted, "#888888") + ";}"
                + "a {color:" + hex(foreground, "#bbbbbb") + ";} blockquote {margin:8px 12px;} h1,h2,h3,h4,h5,h6 {margin:10px 0 6px 0;}";
            body.setText("<html><head><style>" + css + "</style></head><body>" + rendered.html() + "</body></html>");
            body.setCaretPosition(0); revalidate();
        }

        @Override public Dimension getMaximumSize() { return new Dimension(Integer.MAX_VALUE, getPreferredSize().height); }
    }

    private static Color themeColor(String key, Color fallback) {
        Color color = UIManager.getColor(key);
        return color == null ? fallback : color;
    }

    private static String toolLabel(String tool) {
        return switch (tool) {
            case "exec_command" -> "运行命令";
            case "read_file", "read_files" -> "读取文件";
            case "git_diff" -> "查看 Git 差异";
            case "write_file", "replace_text", "batch_replace" -> "修改文件";
            case "git_status" -> "检查 Git 状态";
            case "list_dir", "list_project_files" -> "浏览项目";
            case "search_content", "search_files", "search_code" -> "搜索项目";
            default -> tool;
        };
    }

    private static String hex(Color color, String fallback) { return color == null ? fallback : String.format("#%02x%02x%02x", color.getRed(), color.getGreen(), color.getBlue()); }
    @Override public Dimension getPreferredScrollableViewportSize() { return new Dimension(440, 480); }
    @Override public int getScrollableUnitIncrement(java.awt.Rectangle visible, int orientation, int direction) { return 20; }
    @Override public int getScrollableBlockIncrement(java.awt.Rectangle visible, int orientation, int direction) { return Math.max(20, visible.height - 40); }
    @Override public boolean getScrollableTracksViewportWidth() { return true; }
    @Override public boolean getScrollableTracksViewportHeight() { return false; }
}
