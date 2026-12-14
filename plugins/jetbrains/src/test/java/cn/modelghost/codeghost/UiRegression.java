package cn.modelghost.codeghost;

import cn.modelghost.codeghost.ui.CompactComposer;
import cn.modelghost.codeghost.ui.ContextBar;
import cn.modelghost.codeghost.ui.ApprovalCard;
import cn.modelghost.codeghost.ui.ChatTranscript;
import cn.modelghost.codeghost.ui.MarkdownRenderer;
import cn.modelghost.codeghost.ui.ExecutionStatusBar;
import cn.modelghost.codeghost.ui.WrappingFlowLayout;
import com.google.gson.JsonParser;
import java.awt.BorderLayout;
import java.awt.Color;
import java.awt.Component;
import java.awt.Container;
import java.awt.Font;
import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.List;
import javax.imageio.ImageIO;
import javax.swing.JButton;
import javax.swing.JLabel;
import javax.swing.JPanel;
import javax.swing.JScrollPane;
import javax.swing.JTextArea;
import javax.swing.SwingUtilities;
import javax.swing.UIManager;

public final class UiRegression {
    private static int passed;

    public static void main(String[] args) throws Exception {
        referenceCases();
        SwingUtilities.invokeAndWait(() -> {
            try {
                contextCases();
                approvalCases();
                chatCases();
                consoleCases();
                for (boolean dark : List.of(true, false)) {
                    for (int width : List.of(320, 440, 800)) { layoutCase(dark, width, 13); consoleLayoutCase(dark, width, 13); }
                    layoutCase(dark, 440, 19);
                    consoleLayoutCase(dark, 440, 19);
                }
            } catch (IOException error) { throw new IllegalStateException(error); }
        });
        System.out.println("PASS " + passed + " IDEA compact UI/context checks (headless Swing, not real IDE acceptance)");
    }

    private static void referenceCases() throws Exception {
        Path temporary = Files.createTempDirectory("codeghost-ui-");
        try {
            Path root = Files.createDirectory(temporary.resolve("project"));
            Path outside = Files.createDirectory(temporary.resolve("project-other"));
            Path file = Files.writeString(root.resolve("示例代码.txt"), "disk content");
            Path other = Files.writeString(outside.resolve("secret.txt"), "outside");
            var reference = ContextDraft.capture(root, file, false, null, 0, 0);
            check(reference.path().equals("示例代码.txt"), "relative unicode file reference");
            check(ContextDraft.capture(root, root, true, null, 0, 0).path().equals("."), "project directory reference");
            var draft = new ContextDraft();
            check(draft.prompt("原指令").equals("原指令"), "no reference leaves prompt unchanged");
            check(draft.addAll(List.of(reference)), "add reference");
            check(!draft.addAll(List.of(reference)), "deduplicate reference");
            check(draft.references().size() == 1, "duplicate consumes no capacity");
            var selection = ContextDraft.capture(root, file, false, "未保存选区\n第二行\"", 4, 5);
            draft.addAll(List.of(selection));
            check(selection.label().equals("示例代码.txt:4–5"), "selection line label");
            String prompt = draft.prompt("请解释 /path");
            var data = JsonParser.parseString(prompt.substring(prompt.indexOf("["), prompt.lastIndexOf("]") + 1)).getAsJsonArray();
            check(prompt.startsWith("请解释 /path\n"), "preserve original instruction");
            check(data.get(1).getAsJsonObject().get("text").getAsString().equals("未保存选区\n第二行\""), "editor snapshot, not stale disk content");
            check(!prompt.contains("disk content"), "path reference does not load file contents");
            check(data.get(1).getAsJsonObject().get("firstLine").getAsInt() == 4, "selection exact line metadata");
            check(ContextDraft.selectedLines(4, 4) == 1 && ContextDraft.selectedLines(4, 6) == 3, "single and multiline counts");
            check(ContextDraft.selectedLines(4, 3) == 0, "empty range count");
            rejects(() -> ContextDraft.capture(root, other, false, null, 0, 0), "sibling project rejected");
            rejects(() -> ContextDraft.capture(root, root.resolve("../project-other/secret.txt"), false, null, 0, 0), "traversal rejected");
            rejects(() -> ContextDraft.capture(root, root.resolve("missing"), false, null, 0, 0), "deleted file rejected");
            rejects(() -> ContextDraft.capture(root, root, false, null, 0, 0), "directory as file rejected");
            rejects(() -> ContextDraft.capture(root, file, true, null, 0, 0), "file as directory rejected");
            rejects(() -> ContextDraft.capture(root, file, false, "", 1, 1), "empty selection rejected");
            rejects(() -> ContextDraft.capture(root, file, false, "x".repeat(24001), 1, 1), "oversize selection rejected");
            check(ContextDraft.capture(root, file, false, "x".repeat(24000), 1, 1).selection().length() == 24000,
                "selection upper boundary accepted");
            rejects(() -> ContextDraft.capture(root, file, false, "x", 0, 1), "invalid start line rejected");
            rejects(() -> ContextDraft.capture(root, file, false, "x", 2, 1), "reverse line range rejected");
            draft.remove(reference);
            check(draft.references().equals(List.of(selection)), "remove individual reference");
            var snapshot = draft.references();
            draft.clear();
            check(draft.references().isEmpty() && snapshot.size() == 1, "clearing draft preserves immutable retry snapshot");
            draft.addAll(snapshot);
            check(draft.references().equals(snapshot), "retry restores exact selection snapshot");
            draft.clear();
            List<ContextDraft.Reference> many = new ArrayList<>();
            for (int index = 0; index < 12; index++) {
                many.add(ContextDraft.capture(root, Files.writeString(root.resolve("file-" + index), "data"), false, null, 0, 0));
            }
            draft.addAll(many);
            check(draft.references().size() == 12, "reference capacity boundary");
            rejects(() -> draft.addAll(List.of(reference)), "reference overflow rejected");
            check(draft.references().equals(many), "overflow does not partially mutate draft");
            try {
                Path link = Files.createSymbolicLink(root.resolve("external-link"), outside);
                rejects(() -> ContextDraft.capture(root, link, true, null, 0, 0), "directory symlink escape rejected");
                rejects(() -> ContextDraft.capture(root, link.resolve("secret.txt"), false, null, 0, 0), "file symlink escape rejected");
            } catch (UnsupportedOperationException | java.nio.file.FileSystemException error) {
                if (System.getProperty("os.name").startsWith("Windows")) {
                    Path junction = root.resolve("junction");
                    var process = new ProcessBuilder("cmd.exe", "/d", "/c", "mklink", "/J", junction.toString(), outside.toString())
                        .redirectErrorStream(true).start();
                    if (!process.waitFor(10, java.util.concurrent.TimeUnit.SECONDS)) {
                        process.destroyForcibly(); throw new AssertionError("junction fixture timed out");
                    }
                    check(process.exitValue() == 0, "junction fixture created without elevated privileges");
                    try {
                        rejects(() -> ContextDraft.capture(root, junction, true, null, 0, 0), "junction directory escape rejected");
                        rejects(() -> ContextDraft.capture(root, junction.resolve("secret.txt"), false, null, 0, 0), "junction file escape rejected");
                    } finally { Files.delete(junction); }
                    check(Files.readString(other).equals("outside"), "junction cleanup preserves external target");
                } else {
                    System.out.println("NOT_RUN symlink creation unavailable: " + error.getClass().getSimpleName());
                }
            }
        } finally {
            Files.walkFileTree(temporary, new SimpleFileVisitor<>() {
                @Override public FileVisitResult visitFile(Path file, BasicFileAttributes attributes) throws IOException {
                    Files.delete(file); return FileVisitResult.CONTINUE;
                }
                @Override public FileVisitResult postVisitDirectory(Path directory, IOException error) throws IOException {
                    if (error != null) { throw error; }
                    Files.delete(directory); return FileVisitResult.CONTINUE;
                }
            });
        }
    }

    private static void contextCases() {
        int[] calls = new int[2];
        var bar = new ContextBar(() -> calls[0]++, () -> calls[1]++);
        bar.updateContext("<html>literal-project", "project-path", null, null, null, 0);
        List<JButton> buttons = components(bar, JButton.class);
        JButton reference = buttons.stream().filter(button -> button.getText().equals("@")).findFirst().orElseThrow();
        JButton selection = buttons.stream().filter(button -> button != reference).findFirst().orElseThrow();
        check(!selection.isVisible(), "no file hides selection action");
        reference.doClick();
        check(calls[0] == 1 && calls[1] == 0, "reference invokes picker only, not send");
        bar.updateContext("project", "project-path", "src/main.java", "full-path", null, 3);
        check(selection.isVisible() && selection.getText().equals("添加 3 行"), "live selection affordance");
        selection.doClick();
        check(calls[1] == 1, "selection invokes explicit add only");
        check(reference.getToolTipText() != null && !reference.isBorderPainted(), "reference accessible and borderless");
        bar.updateContext("project", "project-path", "src/other.java", "other-path", null, 0);
        check(!selection.isVisible(), "file switch clears stale selection affordance");
        check(components(bar, JLabel.class).stream().allMatch(label -> Boolean.TRUE.equals(label.getClientProperty("html.disable"))),
            "project and file names are literal text, not HTML");
    }

    private static void layoutCase(boolean dark, int width, int fontSize) throws IOException {
        Color background = dark ? new Color(30, 31, 34) : new Color(246, 247, 248);
        Color inputColor = dark ? new Color(43, 45, 48) : Color.WHITE;
        Color foreground = dark ? new Color(222, 224, 228) : new Color(40, 42, 46);
        Font font = new Font(Font.DIALOG, Font.PLAIN, fontSize);
        for (String name : List.of("Label", "Button", "TextArea")) {
            UIManager.put(name + ".font", font);
            UIManager.put(name + ".foreground", foreground);
            UIManager.put(name + ".background", background);
        }
        UIManager.put("Panel.background", background);
        UIManager.put("TextField.background", inputColor);
        UIManager.put("Label.disabledForeground", dark ? new Color(170, 174, 182) : new Color(90, 94, 102));
        JTextArea input = new JTextArea();
        JPanel tools = new JPanel(new BorderLayout());
        tools.add(new JLabel("只读"), BorderLayout.WEST);
        JButton send = new JButton("发送");
        ContextBar.compactButton(send);
        tools.add(send, BorderLayout.EAST);
        CompactComposer composer = new CompactComposer(input, tools);
        ContextBar context = new ContextBar(() -> { }, () -> { });
        context.updateContext("codeghost-project", "project/path", "src/main/java/VeryLongSourceFile.java", "project/path/src", null, 6);
        JPanel bottom = new JPanel(new BorderLayout(0, 6));
        bottom.add(context, BorderLayout.NORTH);
        bottom.add(composer, BorderLayout.CENTER);
        ChatTranscript stream = new ChatTranscript(text -> { }, text -> { }, text -> { }, null);
        stream.beginTurn("检查当前项目并解释选中的代码", "src/main.java:4–9");
        stream.activity("read_file", "1", "src/main.java");
        stream.tool("read_file", true, "1", "src/main.java", "操作已完成");
        stream.appendText("## 已检查当前文件\n\n保留 **原有接口**，接下来补充边界测试。\n\n~~~java\nif (value == null) {\n    return;\n}\n~~~\n");
        stream.setBorder(javax.swing.BorderFactory.createEmptyBorder(12, 8, 12, 8));
        JPanel root = new JPanel(new BorderLayout(0, 8));
        root.setBorder(javax.swing.BorderFactory.createEmptyBorder(8, 8, 8, 8));
        root.add(new JLabel("CodeGhost · 就绪"), BorderLayout.NORTH);
        JScrollPane history = new JScrollPane(stream);
        history.getViewport().setBackground(stream.getBackground());
        history.setBorder(javax.swing.BorderFactory.createEmptyBorder());
        root.add(history, BorderLayout.CENTER);
        root.add(bottom, BorderLayout.SOUTH);
        root.setSize(width, 720);
        layout(root);
        int shortHeight = composer.getHeight();
        check(components(stream, javax.swing.JEditorPane.class).stream().filter(Component::isVisible)
            .allMatch(component -> component.getWidth() > 0 && component.getHeight() > 0), "chat bodies retain nonzero layout " + width + "/" + fontSize);
        check(input.getRows() == 3 && shortHeight < 210, "compact default input " + width + "/" + fontSize);
        check(bottom.getY() + bottom.getHeight() == 712, "composer stays at panel bottom " + width + "/" + fontSize);
        check(history.getHeight() > 350, "chat retains primary space " + width + "/" + fontSize);
        input.setText("检查项目的代码与边界条件，不要丢失编辑器上下文。".repeat(30));
        layout(root);
        check(composer.getHeight() > shortHeight && composer.getHeight() < 320,
            "wrapped paragraph grows within limit " + width + "/" + fontSize);
        input.setText("第 1 行\n".repeat(40));
        layout(root);
        check(composer.getHeight() > shortHeight && composer.getHeight() < 320, "input grows with bounded height " + width + "/" + fontSize);
        check(components(composer, JScrollPane.class).getFirst().getVerticalScrollBar().isVisible(), "long draft scrolls " + width + "/" + fontSize);
        input.setText("检查当前文件的边界条件");
        layout(root);
        check(composer.getHeight() == shortHeight, "input shrinks after editing " + width + "/" + fontSize);
        String evidence = System.getProperty("codeghost.ui.evidence", "");
        if (!evidence.isBlank()) {
            Path directory = Path.of(evidence);
            Files.createDirectories(directory);
            BufferedImage image = new BufferedImage(width, 720, BufferedImage.TYPE_INT_RGB);
            var graphics = image.createGraphics();
            root.printAll(graphics);
            graphics.dispose();
            ImageIO.write(image, "png", directory.resolve((dark ? "dark" : "light") + "-" + width + "-font" + fontSize + ".png").toFile());
            ApprovalCard approval = new ApprovalCard(decision -> { });
            approval.showRequest("修改 src/service.java，保留已有接口与验证。", "{\n  \"path\": \"src/service.java\",\n  \"content\": \"用户可审查的本次操作参数\"\n}", true, false);
            JPanel flow = new JPanel(new BorderLayout(0, 8));
            flow.add(history, BorderLayout.CENTER); flow.add(approval, BorderLayout.SOUTH);
            root.add(flow, BorderLayout.CENTER); layout(root);
            check(history.getHeight() > 180, "approval retains visible chat " + width + "/" + fontSize);
            for (JButton button : components(approval, JButton.class)) {
                check(button.getX() + button.getWidth() <= button.getParent().getWidth(), "approval buttons fit " + width + "/" + fontSize);
            }
            image = new BufferedImage(width, 720, BufferedImage.TYPE_INT_RGB);
            graphics = image.createGraphics(); root.printAll(graphics); graphics.dispose();
            ImageIO.write(image, "png", directory.resolve((dark ? "dark" : "light") + "-approval-" + width + "-font" + fontSize + ".png").toFile());
        }
    }

    private static void approvalCases() {
        List<String> decisions = new ArrayList<>();
        ApprovalCard card = new ApprovalCard(decisions::add);
        check(!card.isVisible(), "no approval until runtime requests it");
        card.showRequest("<html>literal summary", "{\"path\":\"src/main.java\"}", true, false);
        List<JButton> buttons = components(card, JButton.class).stream()
            .filter(button -> List.of("允许一次", "本会话允许同类修改", "拒绝").contains(button.getText())).toList();
        check(buttons.size() == 3, "three scoped approval decisions");
        for (JButton button : buttons) { button.doClick(); }
        check(decisions.equals(List.of("approve", "approve-session", "reject")), "buttons emit exact scoped control");
        card.showRequest("执行命令", "{\"cmd\":\"test\"}", false, true);
        check(!buttons.get(1).isVisible(), "high risk hides session permission");
        card.pending(); check(buttons.stream().noneMatch(JButton::isEnabled), "prevent duplicate approval submission");
        card.showRequest("待确认", "preview", true, false);
        check(buttons.stream().allMatch(JButton::isEnabled), "next approval resets actions");
        check(components(card, JTextArea.class).stream().noneMatch(JTextArea::isEditable), "preview is readonly");
    }

    private static void chatCases() {
        String malicious = "<img src='https://invalid.example/private'><script>alert(1)</script>";
        var rendered = MarkdownRenderer.render("# 标题\n\n**重点**\n" + malicious + "\n~~~java\nSystem.out.println(\"<safe>\");\n~~~", null);
        check(rendered.html().contains("<h1>标题</h1>") && rendered.html().contains("<b>重点</b>"), "markdown headings and emphasis");
        check(!rendered.html().contains("<img") && !rendered.html().contains("<script"), "untrusted HTML cannot load resources");
        check(rendered.code().size() == 1 && rendered.code().getFirst().text().contains("<safe>"), "copy preserves code not HTML");
        check(rendered.html().contains("codeghost-copy:0"), "code block copy action");
        check(MarkdownRenderer.render("~~~java\npartially streamed", null).code().getFirst().text().equals("partially streamed"), "unfinished code fence");
        List<String> copies = new ArrayList<>(); List<String> edits = new ArrayList<>(); List<String> retries = new ArrayList<>();
        ChatTranscript chat = new ChatTranscript(copies::add, edits::add, retries::add, null);
        chat.beginTurn("精确原文 /src/path", "文件引用");
        chat.appendText("第一段"); chat.appendText("第二段");
        check(chat.messageCount() == 2 && chat.plainText().contains("第一段第二段"), "stream coalesces assistant card");
        chat.replaceText("完整草稿"); chat.replaceText("完整结论");
        check(chat.plainText().contains("完整结论") && !chat.plainText().contains("完整草稿"), "text snapshots replace without duplication");
        components(chat, JButton.class).stream().filter(button -> button.getText().equals("编辑")).findFirst().orElseThrow().doClick();
        components(chat, JButton.class).stream().filter(button -> button.getText().equals("重发")).findFirst().orElseThrow().doClick();
        check(edits.equals(List.of("精确原文 /src/path")) && retries.equals(edits), "message actions preserve exact text");
        chat.setRunning(true);
        check(components(chat, JButton.class).stream().filter(button -> List.of("编辑", "重发").contains(button.getText())).noneMatch(JButton::isEnabled), "running task disables message resends");
        chat.activity("exec_command", "7", "git diff --check");
        chat.activity("exec_command", "8", "git status");
        chat.tool("exec_command", false, "7", "git diff --check", "退出码 1");
        check(components(chat, JLabel.class).stream().anyMatch(label -> "运行命令 · 工具警告".equals(label.getText())), "tool failure remains warning");
        check(components(chat, JLabel.class).stream().anyMatch(label -> "退出码 1 · git diff --check".equals(label.getText())), "tool result and exact command preview are paired");
        check(components(chat, JLabel.class).stream().anyMatch(label -> "运行命令 · 执行中".equals(label.getText())), "a same-name command stays active");
        chat.tool("exec_command", true, "8", "git status", "退出码 0");
        check(components(chat, JLabel.class).stream().noneMatch(label -> "运行命令 · 执行中".equals(label.getText())), "both runtime outcomes resolved");
        chat.thinking("模型主动返回的摘要"); chat.thinking("更新后的摘要");
        check(chat.plainText().contains("更新后的摘要") && !chat.plainText().contains("模型主动返回的摘要"), "thinking snapshot replaces rather than duplicates");
        chat.finish("已完成 · 有警告");
        chat.history(List.of(new ChatTranscript.Message("user", "历史原文", false)), false);
        chat.history(List.of(new ChatTranscript.Message("assistant", "更早回复", true)), true);
        check(chat.plainText().equals("更早回复\n历史原文"), "history prepends in chronological order");
        chat.clear(); chat.appendText("x".repeat(220000));
        check(chat.plainText().length() == 200000 && chat.takeOmitted() == 20000, "chat truncation visible and bounded");
        ConversationBuffer buffer = new ConversationBuffer();
        buffer.add("text", "one"); buffer.add("text", "two");
        check(buffer.drain().events().size() == 1, "small text deltas batch before EDT rendering");
        buffer.add("text-snapshot", "部分"); buffer.add("text-snapshot", "完整");
        var snapshots = buffer.drain().events();
        check(snapshots.size() == 1 && snapshots.getFirst().text().equals("完整"), "snapshot buffer retains latest rather than concatenating");
        for (int index = 0; index < 600; index++) { buffer.add("activity", "fixture"); }
        var batch = buffer.drain();
        check(batch.events().size() == 512 && batch.omitted() > 0, "queued tool events bounded");
        check(chat.getScrollableTracksViewportWidth(), "chat tracks IDE panel width");
    }

    private static void consoleCases() {
        ChatTranscript chat = new ChatTranscript(text -> { }, text -> { }, text -> { }, null);
        chat.beginTurn("检查网关 token 请求头", "");
        chat.subagent("batch-a:one", "核查网关", "running", -1, "");
        int count = chat.messageCount();
        chat.subagent("batch-a:one", "核查网关", "completed", 3, "已完成检查");
        check(chat.messageCount() == count, "child snapshots update the original card");
        check(components(chat, JLabel.class).stream().anyMatch(label -> "已完成 · 3 个工具".equals(label.getText())), "real child tool count displayed");
        chat.subagent("batch-b:one", "同名下一批任务", "running", -1, "");
        check(chat.messageCount() == count + 1, "same task ID in different batch stays separate");
        check(components(chat, JLabel.class).stream().anyMatch(label -> "运行中".equals(label.getText())), "unknown running count not fabricated");
        chat.finish("已停止");
        check(components(chat, JLabel.class).stream().anyMatch(label -> "未确认结果".equals(label.getText())), "stopped child is not marked successful");
        check(chat.find("请求头", 0).equals("1/1"), "search finds exact loaded message");
        check(chat.find("不存在的内容", 0).equals("0/0"), "search reports no match without model request");
        chat.find("", 0);
        ExecutionStatusBar statistics = new ExecutionStatusBar();
        statistics.begin(1_000_000_000L);
        statistics.text("abcdefgh", 2_000_000_000L);
        statistics.tool("1", false, ""); statistics.tool("2", false, "");
        statistics.tool("1", true, "src/main.java");
        statistics.subagent("a", "completed"); statistics.subagent("b", "failed");
        statistics.tick(4_000_000_000L);
        var labels = components(statistics, JLabel.class);
        check(labels.stream().anyMatch(label -> label.getText().contains("工具 1/2") && label.getText().contains("子任务 1/2")), "counters preserve unfinished tools and failed children");
        check(labels.stream().anyMatch(label -> label.getText().contains("~1.0 tok/s（估算）")), "stream speed is explicitly estimated");
        statistics.usage(12, false); statistics.finish("已完成", 6_000_000_000L);
        statistics.fileChanges(6, 2, false);
        check(components(statistics, JLabel.class).stream().anyMatch(label -> "至少 +6".equals(label.getText())), "partial checkpoint totals never claim full counts");
        List<String> finished = labels.stream().map(JLabel::getText).toList(); statistics.tick(100_000_000_000L);
        check(labels.stream().map(JLabel::getText).toList().equals(finished), "completed duration and rate stay fixed");
        statistics.clear(); check(!statistics.isVisible(), "fresh session removes previous run counters");
        PendingPrompts queue = new PendingPrompts();
        var first = new PendingPrompts.Prompt("第一条", List.of(), "model-a", "read-only", "高", "profile-a");
        queue.add(first); queue.add(new PendingPrompts.Prompt("第二条", List.of(), "model-b", "safe", "off", ""));
        queue.move(1, -1); check(queue.items().getFirst().model().equals("model-b"), "reorder keeps selected execution controls together");
        queue.remove(0); check(queue.items().getFirst().equals(first), "removal preserves other queued drafts");
        for (int index = 1; index < PendingPrompts.LIMIT; index++) { queue.add(first); }
        boolean rejected = false;
        try { queue.add(first); } catch (IllegalArgumentException expected) { rejected = true; }
        check(rejected && queue.items().size() == 200, "queue limit rejects extra request without losing existing work");
        queue.clear(); check(queue.items().isEmpty(), "new conversation clears queue explicitly");
    }

    private static void consoleLayoutCase(boolean dark, int width, int fontSize) throws IOException {
        ChatTranscript transcript = new ChatTranscript(text -> { }, text -> { }, text -> { }, null);
        transcript.beginTurn("核对网关的请求头，并说明验证结果。", "@src/Gateway.java");
        transcript.appendText("我会检查请求头的传递过程，并验证网关行为。\n\n**当前进度**");
        transcript.subagent("batch:one", "核查网关 token 请求头", "running", -1, "");
        transcript.activity("exec_command", "1", "git diff --check");
        ContextBar context = new ContextBar(() -> { }, () -> { });
        context.updateContext("project", "D:/Workspaces/gateway", "src/Gateway.java", "D:/Workspaces/gateway/src/Gateway.java", null, 4);
        JPanel headerTools = new JPanel(new WrappingFlowLayout(2));
        for (String label : List.of("+", "@", "/", "#", "!")) {
            JButton button = new JButton(label); ContextBar.compactButton(button); headerTools.add(button);
        }
        JPanel lower = new JPanel(new BorderLayout(2, 0));
        JPanel controls = new JPanel(new WrappingFlowLayout(2));
        for (String label : List.of("更改审批", "gpt-6.1-sol", "高思考")) {
            JButton button = new JButton(label); ContextBar.compactButton(button); controls.add(button);
        }
        lower.add(controls, BorderLayout.CENTER);
        JButton stop = new JButton("■"); ContextBar.compactButton(stop); stop.setForeground(new Color(220, 73, 82)); lower.add(stop, BorderLayout.EAST);
        JTextArea input = new JTextArea();
        input.setText("执行中，Enter 加入待执行队列…");
        CompactComposer composer = new CompactComposer(input, headerTools, lower);
        ExecutionStatusBar statistics = new ExecutionStatusBar();
        statistics.begin(1_000_000_000L); statistics.text("已开始检查请求", 2_000_000_000L); statistics.tool("1", false, ""); statistics.tick(6_000_000_000L);
        JPanel bottom = new JPanel(new BorderLayout(0, 4)); bottom.add(statistics, BorderLayout.NORTH); bottom.add(composer, BorderLayout.CENTER);
        JPanel root = new JPanel(new BorderLayout(0, 6)); root.setBorder(javax.swing.BorderFactory.createEmptyBorder(8, 8, 8, 8));
        JScrollPane scroll = new JScrollPane(transcript);
        scroll.setBorder(javax.swing.BorderFactory.createEmptyBorder()); scroll.setViewportBorder(null);
        scroll.getViewport().setBackground(UIManager.getColor("Panel.background"));
        root.add(context, BorderLayout.NORTH); root.add(scroll, BorderLayout.CENTER); root.add(bottom, BorderLayout.SOUTH);
        root.setSize(width, 800); layout(root); layout(root);
        check(stop.getWidth() > 0 && stop.getX() + stop.getWidth() <= lower.getWidth(), "stop remains visible in console " + width + "/" + fontSize);
        for (JButton button : components(controls, JButton.class)) {
            check(button.getX() >= 0 && button.getX() + button.getWidth() <= controls.getWidth(), "model and mode wrap within console " + width + "/" + fontSize);
        }
        check(bottom.getY() + bottom.getHeight() == 792 && transcript.getHeight() > 240, "console preserves transcript space and pinned composer " + width + "/" + fontSize);
        String evidence = System.getProperty("codeghost.ui.evidence", "");
        if (!evidence.isBlank()) {
            BufferedImage image = new BufferedImage(width, 800, BufferedImage.TYPE_INT_RGB);
            var canvas = image.createGraphics(); root.printAll(canvas); canvas.dispose();
            ImageIO.write(image, "png", Path.of(evidence).resolve("console-" + (dark ? "dark" : "light") + "-" + width + "-font" + fontSize + ".png").toFile());
        }
    }

    private static void layout(Container root) {
        root.doLayout();
        for (Component component : root.getComponents()) {
            if (component instanceof Container container) { layout(container); }
        }
    }

    private static <ComponentType extends Component> List<ComponentType> components(Container root, Class<ComponentType> type) {
        List<ComponentType> result = new ArrayList<>();
        for (Component component : root.getComponents()) {
            if (type.isInstance(component)) { result.add(type.cast(component)); }
            if (component instanceof Container container) { result.addAll(components(container, type)); }
        }
        return result;
    }

    private static void rejects(Checked task, String label) throws Exception {
        try { task.run(); } catch (IllegalArgumentException | IOException expected) { passed++; return; }
        throw new AssertionError(label);
    }
    private static void check(boolean condition, String label) {
        if (!condition) { throw new AssertionError(label); }
        passed++;
    }
    private interface Checked { void run() throws Exception; }
}
