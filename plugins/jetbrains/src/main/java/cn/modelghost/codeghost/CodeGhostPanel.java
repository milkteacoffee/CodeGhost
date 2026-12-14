package cn.modelghost.codeghost;

import cn.modelghost.codeghost.bridge.AgentProcess;
import cn.modelghost.codeghost.bridge.BridgeConfig;
import cn.modelghost.codeghost.bridge.BridgeProtocol;
import cn.modelghost.codeghost.bridge.BridgeRequest;
import cn.modelghost.codeghost.ui.CompactComposer;
import cn.modelghost.codeghost.ui.ContextBar;
import cn.modelghost.codeghost.ui.ApprovalCard;
import cn.modelghost.codeghost.ui.ChatTranscript;
import cn.modelghost.codeghost.ui.PromptPresets;
import cn.modelghost.codeghost.ui.ExecutionStatusBar;
import cn.modelghost.codeghost.ui.TranscriptSearch;
import cn.modelghost.codeghost.ui.WrappingFlowLayout;
import com.google.gson.JsonObject;
import com.intellij.openapi.Disposable;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.editor.Editor;
import com.intellij.openapi.editor.EditorFactory;
import com.intellij.openapi.editor.event.SelectionEvent;
import com.intellij.openapi.editor.event.SelectionListener;
import com.intellij.openapi.fileChooser.FileChooser;
import com.intellij.openapi.fileChooser.FileChooserDescriptor;
import com.intellij.openapi.fileEditor.FileDocumentManager;
import com.intellij.openapi.fileEditor.FileEditorManager;
import com.intellij.openapi.fileEditor.FileEditorManagerEvent;
import com.intellij.openapi.fileEditor.FileEditorManagerListener;
import com.intellij.openapi.options.ShowSettingsUtil;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.project.ProjectUtil;
import com.intellij.openapi.ui.Messages;
import com.intellij.openapi.util.Key;
import com.intellij.openapi.util.IconLoader;
import com.intellij.openapi.vfs.VfsUtil;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.ui.JBColor;
import com.intellij.ui.components.JBScrollPane;
import com.intellij.ui.components.JBTextArea;
import com.intellij.util.ui.JBUI;
import java.awt.BorderLayout;
import java.awt.FlowLayout;
import java.awt.CardLayout;
import java.awt.Dimension;
import java.awt.event.InputEvent;
import java.awt.event.KeyEvent;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import javax.swing.AbstractAction;
import javax.swing.Icon;
import javax.swing.JButton;
import javax.swing.JLabel;
import javax.swing.JPanel;
import javax.swing.JPopupMenu;
import javax.swing.JMenuItem;
import javax.swing.KeyStroke;
import javax.swing.Timer;
import javax.swing.BorderFactory;
import javax.swing.BoxLayout;
import javax.swing.SwingUtilities;
import javax.swing.event.DocumentEvent;
import javax.swing.event.DocumentListener;

/** IDE host lifecycle/event coordinator; editor and rendering logic stay in separate components; retained host wiring exceeds 400 lines. */
public final class CodeGhostPanel extends JPanel implements Disposable {
    public static final Key<CodeGhostPanel> KEY = Key.create("codeghost.panel");
    private final Project project;
    private final CodeGhostProjectState.Data state;
    private final ChatTranscript transcript;
    private final JBTextArea input = new JBTextArea(3, 0);
    private final JBScrollPane conversationScroll;
    private final WorkspaceBrowser browser;
    private final JButton older = new JButton("加载更早消息");
    private final JButton latest = new JButton("回到最新");
    private final JLabel sessionTitle = new JLabel("新会话");
    private final JLabel runIndicator = new JLabel("●");
    private final ExecutionStatusBar execution = new ExecutionStatusBar();
    private final PendingPrompts pending = new PendingPrompts();
    private final JPanel queuePanel = new JPanel();
    private final JBScrollPane queueScroll = new JBScrollPane(queuePanel) {
        @Override public Dimension getPreferredSize() { return new Dimension(0, Math.min(JBUI.scale(126), queuePanel.getPreferredSize().height)); }
    };
    private final JButton startQueue = new JButton(icon("Play"));
    private final TranscriptSearch search;
    private final Runnable split;
    private boolean runQueuedAfterStop;
    private final JButton refresh = new JButton(icon("RefreshCw"));
    private final JButton reasoning = new JButton(icon("Brain"));
    private Integer historyBefore;
    private final JPanel conversation = new JPanel(new CardLayout());
    private final JPanel referenceList = new JPanel();
    private final JBScrollPane referenceScroll = new JBScrollPane(referenceList) {
        @Override public Dimension getPreferredSize() {
            return new Dimension(0, Math.min(JBUI.scale(84), referenceList.getPreferredSize().height));
        }
    };
    private final ContextDraft draft = new ContextDraft();
    // 面板生命周期内的显式只读授权，不落项目配置，也不接受网页直接提交任意路径。
    private final java.util.LinkedHashSet<String> referenceRoots = new java.util.LinkedHashSet<>();
    private boolean choosingReferenceRoot;
    private final ContextBar contextBar;
    private final JLabel status = new JLabel("就绪");
    private final JLabel omissions = new JLabel();
    private final JButton send = new JButton(icon("Send"));
    private String computerTarget = "";
    private String computerTargetTitle = "";
    private final JButton enqueue = new JButton(icon("Send"));
    private final JButton stop = new JButton(icon("Square"));
    private final JButton cancelQuery = new JButton(icon("X"));
    private final JButton lightweight = new JButton(icon("Sparkles"));
    private final JButton agentProfile = new JButton(icon("Hash"));
    private final JButton referenceButton = new JButton(icon("AtSign"));
    private final JPanel primaryAction = new JPanel(new CardLayout());
    private final JButton fresh = new JButton(icon("Plus"));
    private final JButton restore = new JButton(icon("RotateCcw"));
    private final JButton history = new JButton(icon("History"));
    private final JButton permissions = new JButton(icon("Lock"));
    private final JButton model = new JButton() {
        @Override public Dimension getPreferredSize() {
            Dimension size = super.getPreferredSize(); return new Dimension(Math.min(JBUI.scale(96), size.width), size.height);
        }
    };
    private final SessionPermissions grants = new SessionPermissions();
    private final ApprovalCard approval = new ApprovalCard(this::decide);
    private final ConversationBuffer output = new ConversationBuffer();
    private final Timer timer;
    private volatile AgentProcess active;
    private volatile boolean disposed;
    private volatile boolean toolWarning;
    private String approvalId;
    private String approvalTool;
    private boolean sessionEligible;
    private boolean stopping;
    private long runGeneration;
    private long omittedCharacters;
    private String lastPrompt = "";
    private List<ContextDraft.Reference> lastReferences = List.of();
    private String profileId = "";
    private boolean composingInput;
    private int draftGeneration;
    private WorkbenchView workbench;
    private JPanel nativeWorkbench;
    private boolean webReady;
    private final WorkbenchReplay webReplay = new WorkbenchReplay();
    private WorkbenchAttachment attachmentStore;
    private final java.util.List<JsonObject> webAttachments = new java.util.ArrayList<>();
    private final java.util.Map<String, JsonObject> webAttachmentCatalog = new java.util.HashMap<>();
    private final java.util.List<JsonObject> webEvents = java.util.Collections.synchronizedList(new java.util.ArrayList<>());
    private cn.modelghost.codeghost.bridge.WorkspaceQuery webQuery;
    private final VoiceRecorder voiceRecorder = new VoiceRecorder();
    private final java.util.Set<cn.modelghost.codeghost.bridge.WorkspaceQuery> voiceCancellations = new java.util.HashSet<>();
    private final WorkbenchQueries webQueries = new WorkbenchQueries();
    private String webSnapshot = "";
    private boolean discovering;
    private boolean runtimeDiscoveryCompleted;
    private final java.util.List<String> discoveryReplies = new java.util.ArrayList<>();
    private String runtimeDescription = "";
    private String pendingPlanId = "";
    private long savedQueueRevision = -1;
    private String savedAttachmentPaths = "";
    private boolean persistenceRestored;
    private final cn.modelghost.codeghost.bridge.InspectionConnection inspection = new cn.modelghost.codeghost.bridge.InspectionConnection();
    private boolean supportsSync;
    private boolean supportsCodeIntelligence;
    private boolean retryBranch;
    private boolean reattachBranch;
    private WorkbenchSubmission submission;
    private final java.util.Map<String, java.util.function.Consumer<cn.modelghost.codeghost.bridge.WorkspaceQuery.Reply>> nativeReplies = new java.util.HashMap<>();

    public CodeGhostPanel(Project project) {
        this(project, project.getService(CodeGhostProjectState.class).getState(), () -> CodeGhostToolWindowFactory.openPanel(project, true));
    }

    public CodeGhostPanel(Project project, CodeGhostProjectState.Data panelState, Runnable split) {
        super(new BorderLayout(0, JBUI.scale(8)));
        this.project = project;
        this.state = panelState;
        this.split = split;
        transcript = new ChatTranscript(this::copyText, text -> editMessage(text, false), text -> editMessage(text, true), new IdeCodeHighlight(project));
        transcript.setStepIcons(icon("Terminal"), icon("Bot"));
        search = new TranscriptSearch(transcript, icon("ChevronUp"), icon("ChevronDown"), icon("X"));
        conversationScroll = new JBScrollPane(transcript);
        browser = new WorkspaceBrowser(project, state, new WorkspaceBrowser.Host() {
            @Override public boolean agentRunning() { return active != null; }
            @Override public void querying(boolean loading, String message) {
                setRunning(active != null); status.setText(message);
                if (!loading && !message.equals("就绪") && !message.equals("已取消读取")) {
                    var notice = webEvent("notice"); notice.addProperty("kind", "info"); notice.addProperty("message", message); webEvents.add(notice);
                }
            }
            @Override public void historyLoaded(JsonObject data, boolean prepend, boolean preserveDraft) { displayHistory(data, prepend, preserveDraft); }
            @Override public void modelSelected() { updateToolLabels(); status.setText("已选择执行模型，未发送模型请求"); }
        });
        contextBar = new ContextBar(this::chooseReference,
            () -> addSelection(FileEditorManager.getInstance(project).getSelectedTextEditor()));
        browser.setConnection(inspection);
        contextBar.setProjectIcon(icon("Folder"));
        contextBar.setProjectAction(() -> {
            var manager = com.intellij.openapi.actionSystem.ActionManager.getInstance();
            var action = manager.getAction("OpenFile");
            if (action != null) { manager.tryToExecute(action, null, CodeGhostPanel.this, "CodeGhost", true); }
        });
        status.putClientProperty("html.disable", Boolean.TRUE);
        contextBar.setReferenceVisible(false);
        setBorder(JBUI.Borders.empty(8));
        buildHeader();
        buildTranscript();
        buildComposer();
        watchEditorContext();
        setRunning(false);
        restore.setVisible(false);
        timer = new Timer(80, event -> { flush(); execution.tick(System.nanoTime()); flushWorkbench(); });
        timer.start();
        if (!state.sessionId.isBlank()) {
            if (state.sessions.stream().noneMatch(entry -> entry.id.equals(state.sessionId))) {
                CodeGhostProjectState.remember(state, "上次项目会话");
            }
        }
        project.putUserData(KEY, this);
        if (WorkbenchView.supported()) {
            try {
                attachmentStore = new WorkbenchAttachment(com.intellij.openapi.application.PathManager.getSystemDir().resolve("codeghost-attachments"), state.panelId);
                for (var item : com.google.gson.JsonParser.parseString(state.attachmentJson).getAsJsonArray()) {
                    var metadata = item.getAsJsonObject(); String path = BridgeProtocol.text(metadata, "path");
                    if (attachmentStore.owns(path)) { webAttachmentCatalog.put(path, metadata); }
                }
                for (var prompt : WorkbenchPersistence.restoreQueue(state.queueJson, attachmentStore)) { pending.add(prompt); }
                for (var value : com.google.gson.JsonParser.parseString(state.draftAttachmentsJson).getAsJsonArray()) {
                    var attachment = webAttachmentCatalog.get(value.getAsString()); if (attachment != null) { webAttachments.add(attachment); }
                }
                var savedReferences = new java.util.ArrayList<ContextDraft.Reference>();
                for (var value : com.google.gson.JsonParser.parseString(state.referenceJson).getAsJsonArray()) {
                    var reference = new com.google.gson.Gson().fromJson(value, ContextDraft.Reference.class);
                    if (project.getBasePath() == null) { continue; }
                    var root = Path.of(project.getBasePath());
                    savedReferences.add(ContextDraft.capture(root, root.resolve(reference.path()), reference.directory(), reference.selection(), reference.firstLine(), reference.lastLine()));
                }
                draft.addAll(savedReferences); renderReferences(); persistenceRestored = true;
                if (!pending.items().isEmpty()) { status.setText("已恢复待执行任务，查看后可继续队列"); renderQueue(); }
                nativeWorkbench = new JPanel(new BorderLayout(0, JBUI.scale(8)));
                var layout = (BorderLayout) getLayout();
                for (var component : getComponents()) { nativeWorkbench.add(component, layout.getConstraints(component)); }
                workbench = new WorkbenchView(this::webMessage, this::useNativeWorkbench);
                removeAll(); setBorder(BorderFactory.createEmptyBorder()); add(workbench.component(), BorderLayout.CENTER);
            } catch (java.io.IOException | RuntimeException error) {
                useNativeWorkbench(); status.setText("工作台暂不可用，已打开兼容界面");
            }
        }
        if (workbench == null) { ui(() -> discoverRuntime("", true)); }
        input.setText(state.draft);
    }

    private void useNativeWorkbench() {
        var restoreEvents = webReplay.events();
        synchronized (webEvents) { webEvents.forEach(restoreEvents::add); webEvents.clear(); }
        output.drain();
        if (workbench != null) { com.intellij.openapi.util.Disposer.dispose(workbench); workbench = null; }
        webReady = false;
        if (nativeWorkbench != null) { removeAll(); add(nativeWorkbench, BorderLayout.CENTER); revalidate(); repaint(); }
        restoreNativeTranscript(restoreEvents);
        if (active == null && !state.sessionId.isBlank()) { browser.loadHistory(state.sessionId, null, true); }
    }

    /** 页面恢复只重画记录，不能重发模型请求或再次执行工具。 */
    private void restoreNativeTranscript(com.google.gson.JsonArray events) {
        transcript.clear(); boolean textSeen = false;
        for (var value : events) {
            var event = value.getAsJsonObject(); String type = BridgeProtocol.text(event, "type");
            switch (type) {
                case "clear" -> { transcript.clear(); textSeen = false; }
                case "turn" -> { transcript.beginTurn(BridgeProtocol.text(event, "text"), ""); textSeen = false; }
                case "text" -> { transcript.appendText(BridgeProtocol.text(event, "text")); textSeen = true; }
                case "thinking" -> transcript.thinking(BridgeProtocol.text(event, "text"));
                case "activity" -> transcript.activity(BridgeProtocol.text(event, "tool"), BridgeProtocol.text(event, "stepId"), BridgeProtocol.text(event, "preview"));
                case "tool" -> transcript.tool(BridgeProtocol.text(event, "tool"), event.has("success") && event.get("success").getAsBoolean(),
                    BridgeProtocol.text(event, "stepId"), BridgeProtocol.text(event, "preview"), BridgeProtocol.text(event, "summary"));
                case "result" -> { if (!textSeen) { transcript.appendText(BridgeProtocol.text(event, "text")); } }
                case "replayOmitted" -> transcript.notice("较早内容保存在本地历史，可从历史会话查看。");
                default -> { }
            }
        }
        if (!events.isEmpty()) { ((CardLayout) conversation.getLayout()).show(conversation, "messages"); }
    }

    private void buildHeader() {
        JPanel toolbar = new JPanel(new BorderLayout());
        sessionTitle.putClientProperty("html.disable", Boolean.TRUE);
        sessionTitle.setFont(sessionTitle.getFont().deriveFont(java.awt.Font.BOLD));
        sessionTitle.setMinimumSize(new Dimension(0, 24));
        runIndicator.setForeground(new JBColor(0x3478D3, 0x73A8EC));
        JPanel title = new JPanel(new BorderLayout(6, 0));
        title.setOpaque(false); title.add(runIndicator, BorderLayout.WEST); title.add(sessionTitle, BorderLayout.CENTER);
        toolbar.add(title, BorderLayout.CENTER);
        JPanel actions = new JPanel(new FlowLayout(FlowLayout.RIGHT, JBUI.scale(1), 0));
        JButton splitButton = new JButton(icon("Columns2"));
        splitButton.setToolTipText("新开独立会话面板"); splitButton.addActionListener(event -> split.run());
        JButton find = new JButton(icon("Search"));
        find.setToolTipText("搜索当前已加载对话 · Ctrl+F"); find.addActionListener(event -> search.open());
        refresh.setToolTipText("重新读取当前会话，保留输入草稿");
        refresh.addActionListener(event -> {
            if (state.sessionId.isBlank()) { updateEditorContext(); status.setText("项目上下文已刷新"); }
            else { browser.loadHistory(state.sessionId, null, true); }
        });
        JButton settings = new JButton(icon("Settings"));
        settings.setToolTipText("CodeGhost 设置");
        settings.addActionListener(event -> {
            ShowSettingsUtil.getInstance().showSettingsDialog(project, CodeGhostConfigurable.class);
            if (active == null) { grants.clear(); updateToolLabels(); }
        });
        fresh.setToolTipText("新建独立项目会话（保留原会话记录）");
        fresh.addActionListener(event -> {
            if (active == null) {
                if (!pending.items().isEmpty() && Messages.showYesNoDialog(project,
                    "新建会话将清空当前的 " + pending.items().size() + " 条待执行任务，是否继续？", "新建会话", Messages.getQuestionIcon()) != Messages.YES) { return; }
                pending.clear(); renderQueue();
                browser.cancel(); output.drain(); state.sessionId = ""; transcript.clear(); status.setText("新会话");
                execution.clear(); sessionTitle.setText("新会话"); state.conversationTitle = "";
                CodeGhostToolWindowFactory.sessionTitle(project, state.panelId, PanelLifecycle.title(state));
                historyBefore = null; older.setVisible(false); latest.setVisible(false);
                omittedCharacters = 0; omissions.setText(""); omissions.setVisible(false); lastPrompt = ""; restore.setVisible(false);
                draftGeneration++; draft.clear(); lastReferences = List.of(); renderReferences();
                ((CardLayout) conversation.getLayout()).show(conversation, "empty");
                setProfile("", "");
            }
        });
        stop.setToolTipText("停止本轮执行");
        stop.addActionListener(event -> {
            if (active == null || stopping) { return; }
            stopping = true;
            approval.setVisible(false);
            stop.setEnabled(false);
            active.cancel();
            status.setText("正在停止并保存…");
        });
        cancelQuery.setToolTipText("取消读取本地数据");
        cancelQuery.addActionListener(event -> browser.cancel());
        history.setToolTipText("本项目历史会话");
        history.addActionListener(event -> browser.history(history));
        restore.setToolTipText("恢复上次输入，确认后可重新发送；不会自动重跑");
        restore.addActionListener(event -> {
            if ((!input.getText().isBlank() || !draft.references().isEmpty())
                && Messages.showYesNoDialog(project, "恢复上次输入将替换当前草稿，是否继续？", "恢复输入",
                    Messages.getQuestionIcon()) != Messages.YES) { return; }
            draftGeneration++; draft.clear(); draft.addAll(lastReferences); renderReferences();
            input.setText(lastPrompt); input.requestFocusInWindow();
        });
        actions.add(fresh); actions.add(history); actions.add(splitButton); actions.add(find); actions.add(refresh); actions.add(settings);
        actions.add(cancelQuery);
        for (JButton button : List.of(fresh, history, splitButton, find, refresh, restore, settings, cancelQuery)) {
            ContextBar.compactButton(button);
            button.setPreferredSize(JBUI.size(28, 28));
            button.getAccessibleContext().setAccessibleName(button.getToolTipText());
        }
        toolbar.add(actions, BorderLayout.EAST);
        JPanel header = new JPanel(new BorderLayout(0, JBUI.scale(6)));
        header.add(toolbar, BorderLayout.NORTH); header.add(contextBar, BorderLayout.CENTER);
        status.setForeground(JBColor.GRAY); status.setBorder(JBUI.Borders.emptyLeft(4));
        status.addPropertyChangeListener("text", event -> {
            status.setToolTipText(status.getText());
            if (active != null) { execution.phase(status.getText()); }
        });
        JPanel stateRow = new JPanel(new BorderLayout(4, 0));
        stateRow.add(status, BorderLayout.CENTER); stateRow.add(search, BorderLayout.SOUTH);
        header.add(stateRow, BorderLayout.SOUTH); add(header, BorderLayout.NORTH);
        getInputMap(WHEN_ANCESTOR_OF_FOCUSED_COMPONENT).put(KeyStroke.getKeyStroke(KeyEvent.VK_F, InputEvent.CTRL_DOWN_MASK), "codeghost.find");
        getActionMap().put("codeghost.find", new AbstractAction() {
            @Override public void actionPerformed(java.awt.event.ActionEvent event) { search.open(); }
        });
    }

    private void buildTranscript() {
        transcript.setBackground(JBColor.PanelBackground);
        conversationScroll.setBorder(BorderFactory.createEmptyBorder());
        conversationScroll.setViewportBorder(null);
        conversationScroll.getViewport().setBackground(JBColor.PanelBackground);
        conversationScroll.setHorizontalScrollBarPolicy(JBScrollPane.HORIZONTAL_SCROLLBAR_NEVER);
        conversationScroll.getVerticalScrollBar().setUnitIncrement(JBUI.scale(20));
        JPanel empty = new JPanel(new BorderLayout());
        JPanel start = new JPanel();
        start.setLayout(new BoxLayout(start, BoxLayout.Y_AXIS));
        start.setBorder(JBUI.Borders.empty(18, 12));
        JLabel hint = new JLabel("在当前项目开始");
        hint.setFont(hint.getFont().deriveFont(java.awt.Font.BOLD));
        start.add(hint);
        JLabel guide = new JLabel("提出需求，读取、修改和验证会显示在这里。");
        guide.setForeground(JBColor.GRAY);
        guide.setBorder(JBUI.Borders.emptyTop(6));
        start.add(guide);
        empty.add(start, BorderLayout.NORTH);
        conversation.add(empty, "empty");
        JPanel messages = new JPanel(new BorderLayout(0, JBUI.scale(8)));
        messages.add(conversationScroll, BorderLayout.CENTER);
        ContextBar.compactButton(older); older.setVisible(false);
        older.addActionListener(event -> { if (historyBefore != null) { browser.loadHistory(state.sessionId, historyBefore); } });
        messages.add(older, BorderLayout.NORTH);
        JPanel feedback = new JPanel(new BorderLayout(0, JBUI.scale(4)));
        feedback.add(approval, BorderLayout.CENTER);
        JPanel metadata = new JPanel(new BorderLayout());
        ContextBar.compactButton(latest); latest.setVisible(false);
        latest.setToolTipText("回到本轮最新输出，不影响 Agent 执行");
        latest.addActionListener(event -> { scrollToLatest(); latest.setVisible(false); });
        metadata.add(latest, BorderLayout.EAST);
        feedback.add(metadata, BorderLayout.SOUTH);
        messages.add(feedback, BorderLayout.SOUTH);
        conversation.add(messages, "messages");
        add(conversation, BorderLayout.CENTER);
    }

    private void rememberSession(String sessionId) {
        if (!sessionId.matches("[A-Za-z0-9_-]{1,256}")) { return; }
        state.sessionId = sessionId;
        CodeGhostProjectState.remember(state, lastPrompt.isBlank() ? "项目会话" : lastPrompt);
        if (state.conversationTitle.isBlank()) {
            String title = lastPrompt.isBlank() ? "项目会话" : lastPrompt.strip().replaceAll("[\\r\\n]+", " ");
            state.conversationTitle = title.substring(0, Math.min(80, title.length()));
        }
        sessionTitle.setText(state.conversationTitle);
        CodeGhostToolWindowFactory.sessionTitle(project, state.panelId, state.conversationTitle);
        sessionTitle.setToolTipText("会话：" + sessionTitle.getText());
    }

    private void displayHistory(JsonObject data, boolean prepend, boolean preserveDraft) {
        JsonObject loaded = new JsonObject(); loaded.addProperty("type", "history"); loaded.add("data", data);
        loaded.addProperty("prepend", prepend); webEvents.add(loaded);
        var messages = new java.util.ArrayList<ChatTranscript.Message>();
        for (var item : data.getAsJsonArray("messages")) {
            var message = item.getAsJsonObject();
            messages.add(new ChatTranscript.Message(BridgeProtocol.text(message, "role"), BridgeProtocol.text(message, "text"),
                message.has("truncated") && message.get("truncated").getAsBoolean()));
            if (BridgeProtocol.text(message, "role").equals("user") && !prepend) { lastPrompt = BridgeProtocol.text(message, "text"); }
        }
        if (!prepend) {
            output.drain();
            if (!preserveDraft) { draftGeneration++; draft.clear(); renderReferences(); }
            execution.clear(); sessionTitle.setText(BridgeProtocol.text(data, "title")); state.conversationTitle = sessionTitle.getText();
            CodeGhostToolWindowFactory.sessionTitle(project, state.panelId, state.conversationTitle);
            omittedCharacters = 0; omissions.setVisible(false);
        }
        transcript.history(messages, prepend);
        historyBefore = data.has("before") && !data.get("before").isJsonNull() ? data.get("before").getAsInt() : null;
        older.setVisible(historyBefore != null);
        latest.setVisible(prepend);
        ((CardLayout) conversation.getLayout()).show(conversation, "messages");
        status.setText("已恢复项目会话 · " + data.get("totalMessages").getAsInt() + " 条本地记录");
        updateOmissions(transcript.takeOmitted());
        if (prepend) { SwingUtilities.invokeLater(() -> conversationScroll.getVerticalScrollBar().setValue(0)); }
        else { scrollToLatest(); }
        if (!prepend && reattachBranch) {
            reattachBranch = false; var notice = webEvent("notice"); notice.addProperty("kind", "info");
            notice.addProperty("message", "这条消息含附件，请重新附加原文件后发送；原记录已保留。"); webEvents.add(notice);
        }
        if (!prepend && retryBranch) { retryBranch = false; SwingUtilities.invokeLater(this::submit); }
    }

    private void chooseCommand(JButton trigger) {
        JPopupMenu menu = new JPopupMenu();
        for (String command : List.of("review", "init", "test", "fix", "explain", "compact")) {
            JMenuItem item = new JMenuItem("/" + command);
            item.addActionListener(event -> {
                input.insert("/" + command + " ", input.getCaretPosition()); input.requestFocusInWindow();
            });
            menu.add(item);
        }
        menu.show(trigger, 0, -menu.getPreferredSize().height);
    }

    private void choosePresets() {
        JPopupMenu menu = new JPopupMenu("轻量任务");
        for (var preset : PromptPresets.LIGHTWEIGHT) {
            JMenuItem item = new JMenuItem(preset.label());
            item.addActionListener(event -> {
                if (input.getText().equals("!")) { input.setText(""); }
                input.replaceSelection(preset.prompt());
                input.requestFocusInWindow();
            });
            menu.add(item);
        }
        menu.show(lightweight, 0, -menu.getPreferredSize().height);
    }

    private void setProfile(String id, String name) {
        profileId = id;
        agentProfile.setText(id.isBlank() ? "" : name.length() > 9 ? name.substring(0, 9) + "…" : name);
        agentProfile.setToolTipText(id.isBlank() ? "选择已启用的 Agent" : "当前 Agent：" + name);
        agentProfile.getAccessibleContext().setAccessibleName(agentProfile.getToolTipText());
        agentProfile.revalidate();
    }

    private void openDraftShortcut(String value) {
        SwingUtilities.invokeLater(() -> {
            if (disposed || active != null || browser.busy() || !input.isFocusOwner() || !input.getText().equals(value)) { return; }
            switch (value) {
                case "@" -> chooseReference();
                case "#" -> chooseAgentProfile();
                case "!" -> choosePresets();
                default -> { }
            }
        });
    }

    private void chooseAgentProfile() {
        browser.agents(agentProfile, (id, name) -> {
            setProfile(id, name);
            if (input.getText().equals("#")) { input.setText(""); }
            input.requestFocusInWindow();
        });
    }

    private void choosePermissions() {
        if (active != null) { return; }
        JPopupMenu menu = new JPopupMenu();
        String[] modes = {"confirm-changes", "safe", "ask-all", "read-only", "plan", "fullauto"};
        String[] labels = {"每次更改前确认", "自动允许安全操作", "手动审批全部工具", "只读分析", "先看计划", "放手去做"};
        for (int index = 0; index < modes.length; index++) {
            String mode = modes[index];
            JMenuItem item = new JMenuItem(labels[index]);
            item.addActionListener(event -> {
                CodeGhostSettings.getInstance().getState().permissionMode = mode;
                grants.clear(state.sessionId); updateToolLabels();
            });
            menu.add(item);
        }
        menu.addSeparator();
        JMenuItem revoke = new JMenuItem("撤销本会话的临时授权");
        revoke.addActionListener(event -> { grants.clear(state.sessionId); status.setText("已撤销本会话临时授权"); });
        menu.add(revoke);
        menu.show(permissions, 0, -menu.getPreferredSize().height);
    }

    private void chooseModel() {
        browser.models(model);
    }

    private void updateToolLabels() {
        String mode = CodeGhostSettings.getInstance().getState().permissionMode;
        permissions.setText(switch (mode) {
            case "safe" -> "安全自动"; case "ask-all" -> "逐项审批"; case "read-only" -> "只读"; case "plan" -> "先看计划"; case "fullauto" -> "放手去做"; default -> "更改审批";
        });
        String label = state.model.isBlank() ? "桌面模型" : state.model;
        model.setText(label.substring(0, Math.min(18, label.length())) + (label.length() > 18 ? "…" : ""));
        model.setToolTipText(state.model.isBlank() ? "沿用桌面模型；点击读取当前供应商已配置模型（不消耗 Token）" : "执行模型：" + state.model + "（当前桌面供应商）");
        reasoning.setText(switch (state.reasoning) { case "off" -> "思考关"; case "on" -> "思考开"; case "", "inherit" -> "默认"; default -> state.reasoning; });
        reasoning.setToolTipText("思考设置：" + reasoning.getText() + "，按当前模型支持的档位选择");
    }

    private void buildComposer() {
        JPanel composer = new JPanel(new BorderLayout(0, JBUI.scale(6)));
        input.setToolTipText("Enter 发送 · Shift+Enter 换行");
        input.getEmptyText().setText("@ 引用文件，# 选择 Agent，! 插入提示词，Enter 发送");
        input.addInputMethodListener(new java.awt.event.InputMethodListener() {
            @Override public void inputMethodTextChanged(java.awt.event.InputMethodEvent event) {
                var text = event.getText();
                composingInput = text != null && event.getCommittedCharacterCount() < text.getEndIndex() - text.getBeginIndex();
            }
            @Override public void caretPositionChanged(java.awt.event.InputMethodEvent event) { }
        });
        input.getDocument().addDocumentListener(new DocumentListener() {
            private void update() {
                state.draft = input.getText().length() <= 131072 ? input.getText() : input.getText().substring(0, 131072);
                boolean enabled = !browser.busy() && !input.getText().isBlank() && !stopping;
                send.setEnabled(enabled); enqueue.setEnabled(enabled);
            }
            @Override public void insertUpdate(DocumentEvent event) {
                update();
                String value = input.getText();
                if (List.of("@", "#", "!").contains(value)) { openDraftShortcut(value); }
            }
            @Override public void removeUpdate(DocumentEvent event) { update(); }
            @Override public void changedUpdate(DocumentEvent event) { update(); }
        });
        send.setEnabled(false);
        JPanel tools = new JPanel(new BorderLayout());
        JPanel left = new JPanel(new WrappingFlowLayout(JBUI.scale(2)));
        left.setOpaque(false);
        JPanel middle = new JPanel(new WrappingFlowLayout(JBUI.scale(2)));
        middle.setOpaque(false);
        JButton attachment = new JButton(icon("Paperclip"));
        attachment.setToolTipText("添加项目文件引用，不自动发送");
        attachment.addActionListener(event -> chooseReference(false));
        JButton reference = referenceButton;
        reference.setToolTipText("引用项目文件或目录，不自动发送");
        reference.addActionListener(event -> chooseReference());
        JButton command = new JButton(icon("Slash"));
        command.setToolTipText("插入项目指令");
        command.addActionListener(event -> chooseCommand(command));
        permissions.setToolTipText("执行权限；点击切换或撤销本会话授权");
        permissions.addActionListener(event -> choosePermissions());
        model.setToolTipText("沿用桌面模型，或指定当前供应商的模型 ID");
        model.addActionListener(event -> chooseModel());
        reasoning.addActionListener(event -> browser.reasoning(reasoning));
        agentProfile.addActionListener(event -> chooseAgentProfile());
        lightweight.setToolTipText("插入轻量任务提示词");
        lightweight.addActionListener(event -> choosePresets());
        updateToolLabels();
        JButton environment = new JButton(icon("Cpu"));
        environment.setToolTipText("运行环境与 CodeGhost 配置");
        environment.addActionListener(event -> ShowSettingsUtil.getInstance().showSettingsDialog(project, CodeGhostConfigurable.class));
        JButton fileContext = new JButton(icon("FileText"));
        fileContext.setToolTipText("管理本次对话的文件上下文");
        fileContext.addActionListener(event -> showFileContext(fileContext));
        for (JButton button : List.of(attachment, reference, command, permissions, model, reasoning, lightweight, agentProfile, environment, fileContext)) {
            ContextBar.compactButton(button);
            button.getAccessibleContext().setAccessibleName(button.getToolTipText());
        }
        for (JButton button : List.of(attachment, reference, command, environment, agentProfile, lightweight, restore)) { left.add(button); }
        middle.add(permissions); middle.add(model); middle.add(reasoning);
        tools.add(middle, BorderLayout.CENTER);
        primaryAction.setOpaque(false);
        primaryAction.add(send, "send");
        ContextBar.compactButton(enqueue); enqueue.setToolTipText("加入待执行队列 · Enter");
        enqueue.getAccessibleContext().setAccessibleName("加入待执行队列"); enqueue.addActionListener(event -> submit());
        JPanel runningActions = new JPanel(new BorderLayout(2, 0));
        runningActions.setOpaque(false); runningActions.add(enqueue, BorderLayout.WEST); runningActions.add(stop, BorderLayout.EAST);
        primaryAction.add(runningActions, "stop");
        tools.add(primaryAction, BorderLayout.EAST);
        ContextBar.compactButton(send);
        ContextBar.compactButton(stop);
        stop.setForeground(JBColor.namedColor("Component.errorFocusColor", new JBColor(0xB62E39, 0xF77982)));
        stop.setContentAreaFilled(true); stop.setBackground(new JBColor(0xF5D8DC, 0x592A33));
        send.getAccessibleContext().setAccessibleName("发送");
        stop.getAccessibleContext().setAccessibleName("停止本轮执行");
        send.setToolTipText("发送 · Enter");
        send.addActionListener(event -> submit());
        referenceList.setLayout(new BoxLayout(referenceList, BoxLayout.Y_AXIS));
        referenceScroll.setBorder(BorderFactory.createEmptyBorder());
        referenceScroll.setViewportBorder(null);
        referenceScroll.setHorizontalScrollBarPolicy(JBScrollPane.HORIZONTAL_SCROLLBAR_NEVER);
        referenceScroll.setVisible(false);
        JPanel upper = new JPanel(new BorderLayout(JBUI.scale(4), 0));
        upper.setOpaque(false); upper.add(left, BorderLayout.CENTER); upper.add(fileContext, BorderLayout.EAST);
        JPanel promptHeader = new JPanel(new BorderLayout(0, 3)); promptHeader.setOpaque(false);
        promptHeader.add(upper, BorderLayout.NORTH); promptHeader.add(referenceScroll, BorderLayout.CENTER);
        queuePanel.setLayout(new BoxLayout(queuePanel, BoxLayout.Y_AXIS)); queuePanel.setVisible(false);
        startQueue.setToolTipText("继续执行队列"); startQueue.getAccessibleContext().setAccessibleName("继续执行队列");
        ContextBar.compactButton(startQueue); startQueue.addActionListener(event -> runNextPrompt());
        JPanel progress = new JPanel(new BorderLayout(0, 4));
        queueScroll.setBorder(BorderFactory.createEmptyBorder()); queueScroll.setViewportBorder(null);
        queueScroll.setHorizontalScrollBarPolicy(JBScrollPane.HORIZONTAL_SCROLLBAR_NEVER); queueScroll.setVisible(false);
        progress.add(execution, BorderLayout.NORTH); progress.add(queueScroll, BorderLayout.CENTER);
        composer.add(progress, BorderLayout.NORTH);
        composer.add(new CompactComposer(input, promptHeader, tools), BorderLayout.CENTER);
        omissions.setVisible(false);
        composer.add(omissions, BorderLayout.SOUTH);
        add(composer, BorderLayout.SOUTH);
        setProfile("", "");
        input.getInputMap().put(KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, 0), "codeghost.send");
        input.getInputMap().put(KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, InputEvent.CTRL_DOWN_MASK), "codeghost.send");
        input.getInputMap().put(KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, InputEvent.SHIFT_DOWN_MASK), javax.swing.text.DefaultEditorKit.insertBreakAction);
        input.getActionMap().put("codeghost.send", new AbstractAction() {
            @Override public void actionPerformed(java.awt.event.ActionEvent event) { if (!composingInput) { submit(); } }
        });
    }

    public void addSelection(Editor editor) {
        if (editor == null || editor.isDisposed() || !editor.getSelectionModel().hasSelection()) {
            status.setText("请先在编辑器选中代码"); return;
        }
        String selection = editor.getSelectionModel().getSelectedText();
        var file = FileDocumentManager.getInstance().getFile(editor.getDocument());
        if (selection == null || selection.length() > ContextDraft.MAX_SELECTION_CHARS || file == null
            || editor.getProject() != project || !file.isInLocalFileSystem()) {
            status.setText("请选择不超过 24000 字符的本地代码"); return;
        }
        int firstLine = editor.getDocument().getLineNumber(editor.getSelectionModel().getSelectionStart()) + 1;
        int lastLine = editor.getDocument().getLineNumber(Math.max(editor.getSelectionModel().getSelectionStart(),
            editor.getSelectionModel().getSelectionEnd() - 1)) + 1;
        addReferences(List.of(new ReferenceSource(Path.of(file.getPath()), false, selection, firstLine, lastLine)));
    }

    private record ReferenceSource(Path path, boolean directory, String selection, int firstLine, int lastLine) { }

    /** 原生文件菜单只添加显式引用，异步校验成功后再通知当前网页草稿。 */
    public void addFiles(VirtualFile[] files) {
        if (files.length == 0) { return; }
        if (files.length > ContextDraft.MAX_REFERENCES) { status.setText("单次最多引用12项"); return; }
        if (java.util.Arrays.stream(files).anyMatch(file -> file == null || !file.isValid() || !file.isInLocalFileSystem())) {
            status.setText("只能引用当前项目内的本地文件或目录"); return;
        }
        addReferences(java.util.Arrays.stream(files).map(file -> new ReferenceSource(Path.of(file.getPath()),
            file.isDirectory(), null, 0, 0)).toList(), true);
    }

    private void chooseReference() {
        chooseReference(true);
    }

    private void chooseReference(boolean directories) {
        VirtualFile root = ProjectUtil.guessProjectDir(project);
        if (root == null) { status.setText("请先打开本地项目"); return; }
        var descriptor = new FileChooserDescriptor(true, directories, false, false, false, true);
        descriptor.setTitle(directories ? "引用项目文件或目录" : "添加项目文件引用");
        descriptor.setDescription("输入路径或在项目树中定位；仅添加引用，不会自动发送或加载整个目录");
        descriptor.setRoots(root);
        descriptor.setShowFileSystemRoots(false);
        FileChooser.chooseFiles(descriptor, project, root, files -> {
            if (files.stream().anyMatch(file -> !file.isInLocalFileSystem())) {
                status.setText("只能引用当前项目内的本地文件"); return;
            }
            addReferences(files.stream().map(file -> new ReferenceSource(Path.of(file.getPath()),
                file.isDirectory(), null, 0, 0)).toList());
        });
    }

    private void addReferences(List<ReferenceSource> sources) {
        addReferences(sources, false);
    }

    private void addReferences(List<ReferenceSource> sources, boolean insertPaths) {
        if (project.getBasePath() == null || sources.isEmpty()) { return; }
        if (sources.size() > ContextDraft.MAX_REFERENCES) { status.setText("单次最多引用 12 项"); return; }
        Path workspace = Path.of(project.getBasePath());
        int generation = draftGeneration;
        ApplicationManager.getApplication().executeOnPooledThread(() -> {
            try {
                var references = new java.util.ArrayList<ContextDraft.Reference>();
                for (ReferenceSource source : sources) {
                    references.add(ContextDraft.capture(workspace, source.path(), source.directory(),
                        source.selection(), source.firstLine(), source.lastLine()));
                }
                ui(() -> {
                    if (generation != draftGeneration) { return; }
                    try {
                        var previous = draft.references();
                        boolean changed = draft.addAll(references);
                        if (input.getText().equals("@")) { input.setText(""); }
                        renderReferences();
                        status.setText(changed ? "已加入本次对话，发送后生效" : "该内容已在引用中");
                        if (insertPaths) {
                            var event = webEvent("contextAdded");
                            event.add("paths", new com.google.gson.Gson().toJsonTree(references.stream()
                                .filter(reference -> !previous.contains(reference)).map(ContextDraft.Reference::path).toList()));
                            webEvents.add(event);
                        }
                        input.requestFocusInWindow();
                    } catch (IllegalArgumentException error) { status.setText(error.getMessage()); }
                });
            } catch (java.io.IOException | IllegalArgumentException error) {
                ui(() -> { if (generation == draftGeneration) { status.setText("无法引用：请确认文件仍在当前项目内且可访问"); } });
            }
        });
    }

    private void renderReferences() {
        referenceList.removeAll();
        for (var reference : draft.references()) {
            JPanel chip = new JPanel(new BorderLayout(JBUI.scale(4), 0)) {
                @Override public Dimension getPreferredSize() {
                    Dimension size = super.getPreferredSize();
                    return new Dimension(Math.min(JBUI.scale(242), size.width), size.height);
                }
            };
            chip.setBackground(JBColor.namedColor("TextField.background", JBColor.PanelBackground));
            chip.setBorder(JBUI.Borders.empty(0, 6, 0, 2));
            JPanel row = new JPanel(new BorderLayout(JBUI.scale(4), 0));
            row.setOpaque(false);
            row.setBorder(JBUI.Borders.empty(1, 0, 1, 0));
            JLabel label = new JLabel("@" + reference.label(), JLabel.LEFT);
            label.putClientProperty("html.disable", Boolean.TRUE);
            label.setToolTipText("引用：" + reference.label());
            label.setMinimumSize(new Dimension(0, label.getPreferredSize().height));
            JButton remove = new JButton(icon("X"));
            ContextBar.compactButton(remove);
            remove.setToolTipText("移除此引用");
            remove.getAccessibleContext().setAccessibleName("移除引用：" + reference.label());
            remove.addActionListener(event -> { draft.remove(reference); renderReferences(); });
            chip.add(label, BorderLayout.CENTER);
            chip.add(remove, BorderLayout.EAST);
            row.add(chip, BorderLayout.WEST);
            row.setMaximumSize(new Dimension(Integer.MAX_VALUE, row.getPreferredSize().height));
            referenceList.add(row);
        }
        referenceScroll.setVisible(!draft.references().isEmpty());
        referenceList.revalidate();
        revalidate();
        repaint();
    }

    private void renderQueue() {
        queuePanel.removeAll();
        var items = pending.items();
        history.setEnabled(active == null && !browser.busy() && items.isEmpty());
        history.setToolTipText(items.isEmpty() ? "本项目历史会话" : "完成或清空待执行队列后可切换会话");
        JPanel heading = new JPanel(new BorderLayout());
        heading.add(new JLabel("待执行 " + items.size() + "/200"), BorderLayout.CENTER);
        startQueue.setEnabled(active == null && !browser.busy());
        heading.add(startQueue, BorderLayout.EAST);
        heading.setMaximumSize(new Dimension(Integer.MAX_VALUE, heading.getPreferredSize().height));
        queuePanel.add(heading);
        for (int index = 0; index < items.size(); index++) {
            int position = index;
            var item = items.get(index);
            JPanel row = new JPanel(new BorderLayout(4, 0));
            JLabel label = new JLabel((index + 1) + ". " + item.text().strip().replaceAll("[\\r\\n]+", " "));
            label.putClientProperty("html.disable", Boolean.TRUE); label.setToolTipText("任务：" + item.text());
            row.add(label, BorderLayout.CENTER);
            JPanel actions = new JPanel(new FlowLayout(FlowLayout.RIGHT, 0, 0)); actions.setOpaque(false);
            JButton up = queueAction("ArrowUp", "上移待执行任务", () -> { pending.move(position, -1); renderQueue(); });
            JButton down = queueAction("ArrowDown", "下移待执行任务", () -> { pending.move(position, 1); renderQueue(); });
            JButton edit = queueAction("Pencil", "撤回到输入框编辑", () -> {
                if ((!input.getText().isBlank() || !draft.references().isEmpty()) && Messages.showYesNoDialog(project,
                    "撤回任务将替换当前输入草稿，是否继续？", "编辑待执行任务", Messages.getQuestionIcon()) != Messages.YES) { return; }
                draftGeneration++; draft.clear(); draft.addAll(item.references()); renderReferences();
                state.model = item.model(); state.reasoning = item.reasoning();
                CodeGhostSettings.getInstance().getState().permissionMode = item.permission();
                setProfile(item.profileId(), item.profileId()); updateToolLabels();
                input.setText(item.text()); pending.remove(position); renderQueue(); input.requestFocusInWindow();
            });
            JButton remove = queueAction("Trash2", "删除待执行任务", () -> { pending.remove(position); renderQueue(); });
            up.setEnabled(index > 0); down.setEnabled(index + 1 < items.size());
            actions.add(up); actions.add(down); actions.add(edit); actions.add(remove);
            row.add(actions, BorderLayout.EAST); row.setMaximumSize(new Dimension(Integer.MAX_VALUE, row.getPreferredSize().height));
            queuePanel.add(row);
        }
        queuePanel.setVisible(!items.isEmpty()); queueScroll.setVisible(!items.isEmpty()); queuePanel.revalidate(); revalidate(); repaint();
    }

    private JButton queueAction(String image, String label, Runnable action) {
        JButton button = new JButton(icon(image)); ContextBar.compactButton(button);
        button.setToolTipText(label); button.getAccessibleContext().setAccessibleName(label);
        button.addActionListener(event -> action.run()); return button;
    }

    private void runNextPrompt() {
        if (disposed || active != null || browser.busy() || webQuery != null || stopping || pending.items().isEmpty()) { return; }
        if (startPrompt(pending.items().getFirst())) { pending.remove(0); renderQueue(); }
    }

    private void showFileContext(JButton trigger) {
        JPopupMenu menu = new JPopupMenu();
        for (var reference : draft.references()) {
            JMenuItem item = new JMenuItem("移除 @" + reference.label(), icon("X"));
            item.putClientProperty("html.disable", Boolean.TRUE);
            item.addActionListener(event -> { draft.remove(reference); renderReferences(); });
            menu.add(item);
        }
        if (!draft.references().isEmpty()) { menu.addSeparator(); }
        JMenuItem add = new JMenuItem("添加项目文件或目录…", icon("Plus"));
        add.addActionListener(event -> chooseReference()); menu.add(add);
        menu.show(trigger, 0, -menu.getPreferredSize().height);
    }

    private void watchEditorContext() {
        project.getMessageBus().connect(this).subscribe(FileEditorManagerListener.FILE_EDITOR_MANAGER,
            new FileEditorManagerListener() {
                @Override public void selectionChanged(FileEditorManagerEvent event) { updateEditorContext(); }
            });
        EditorFactory.getInstance().getEventMulticaster().addSelectionListener(new SelectionListener() {
            @Override public void selectionChanged(SelectionEvent event) {
                if (event.getEditor().getProject() == project) { ui(() -> updateEditorContext()); }
            }
        }, this);
        updateEditorContext();
    }

    private void updateEditorContext() {
        if (disposed || project.isDisposed()) { return; }
        Editor editor = FileEditorManager.getInstance(project).getSelectedTextEditor();
        VirtualFile file = editor == null || editor.isDisposed() ? null
            : FileDocumentManager.getInstance().getFile(editor.getDocument());
        String filename = null;
        int lines = 0;
        String root = project.getBasePath();
        if (file != null && file.isInLocalFileSystem() && root != null
            && Path.of(file.getPath()).toAbsolutePath().normalize().startsWith(Path.of(root).toAbsolutePath().normalize())) {
            filename = Path.of(root).relativize(Path.of(file.getPath())).toString();
            var selection = editor.getSelectionModel();
            if (selection.hasSelection()) {
                lines = ContextDraft.selectedLines(editor.getDocument().getLineNumber(selection.getSelectionStart()),
                    editor.getDocument().getLineNumber(Math.max(selection.getSelectionStart(), selection.getSelectionEnd() - 1)));
            }
        }
        contextBar.updateContext(project.getName(), root, filename, filename == null ? null : file.getPath(),
            filename == null ? null : file.getFileType().getIcon(), lines);
    }

    private boolean submit() {
        if (disposed || discovering || browser.busy() || webQuery != null || stopping || input.getText().isBlank()) { return false; }
        if (project.getBasePath() == null) { status.setText("请先打开本地项目"); return false; }
        var prompt = new PendingPrompts.Prompt(input.getText(), draft.references(), state.model,
            CodeGhostSettings.getInstance().getState().permissionMode, state.reasoning, profileId,
            webAttachments.stream().map(item -> item.get("path").getAsString()).toList(), state.providerId, state.routeRevision,
            webAttachments.stream().filter(item -> item.has("preview")).collect(java.util.stream.Collectors.toMap(
                item -> item.get("path").getAsString(), item -> item.get("preview").getAsString())));
        if (active != null) {
            try {
                makeRequest(prompt).frame("queue-validation");
                var proposed = new java.util.ArrayList<>(pending.items()); proposed.add(prompt); WorkbenchPersistence.saveQueue(proposed);
                pending.add(prompt);
            } catch (IllegalArgumentException error) { status.setText(error.getMessage()); return false; }
            status.setText("已加入待执行队列 · " + pending.items().size() + " 条");
        } else if (!startPrompt(prompt)) { return false; }
        draftGeneration++; draft.clear(); webAttachments.clear(); renderReferences(); input.setText(""); renderQueue();
        webEvents.add(webEvent("draftAccepted"));
        return true;
    }

    /** 用户提交优先于下一次只读探针；只有真正启动或进入任务队列后才确认成功。 */
    private void sendWorkbench(JsonObject message) {
        String text = BridgeProtocol.text(message, "text");
        if (text.isBlank() || text.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 131072) {
            throw new IllegalArgumentException("请输入任务，文本最多128KiB。");
        }
        if (submission != null) { throw new IllegalArgumentException("任务正在提交，草稿已保留。"); }
        if (message.has("sessionId") || message.has("workspace")) {
            WorkbenchSubmission.requireBinding(BridgeProtocol.text(message, "sessionId"), BridgeProtocol.text(message, "workspace"),
                state.sessionId, project.getBasePath());
            if (!input.getText().equals(text)) {
                throw new IllegalArgumentException("输入已变化，本次未发送，请确认后重试。");
            }
        }
        input.setText(text);
        submission = new WorkbenchSubmission(BridgeProtocol.text(message, "id"), text,
            System.nanoTime() + Duration.ofSeconds(200).toNanos(), submissionContext());
        drainSubmission();
    }

    private String submissionContext() {
        return new com.google.gson.Gson().toJson(java.util.Arrays.asList(state.sessionId, project.getBasePath(),
            state.conversationId, draftGeneration, state.model, state.providerId, state.routeRevision, state.reasoning,
            state.interactionMode, state.accessScope, computerTarget, profileId,
            CodeGhostSettings.getInstance().getState().permissionMode, draft.references(), webAttachments, referenceRoots));
    }

    private void drainSubmission() {
        if (submission == null) { return; }
        if (System.nanoTime() >= submission.deadline()) {
            webReply(submission.id(), null, "本地程序尚未就绪，任务未发送，输入已保留，请重试。"); submission = null; return;
        }
        if (disposed || discovering || browser.busy() || webQuery != null) { return; }
        if (!runtimeDiscoveryCompleted) { discoverRuntime("", true); return; }
        var pendingSubmission = submission; submission = null;
        try { pendingSubmission.requireCurrent(submissionContext(), input.getText()); }
        catch (IllegalArgumentException error) { webReply(pendingSubmission.id(), null, error.getMessage()); return; }
        if (submit()) { webReply(pendingSubmission.id(), new JsonObject(), ""); }
        else { webReply(pendingSubmission.id(), null, stopping ? "正在停止任务，输入已保留，请稍后发送。" : status.getText()); }
    }

    private BridgeRequest makeRequest(PendingPrompts.Prompt prompt) {
        ContextDraft context = new ContextDraft(); context.addAll(prompt.references());
        return new BridgeRequest(Path.of(project.getBasePath()), context.prompt(prompt.text()), state.sessionId,
            !prompt.permission().equals("read-only"), prompt.permission(), grants.tools(state.sessionId), prompt.model(), prompt.profileId(), prompt.reasoning(), prompt.attachmentPaths(), prompt.providerId(), prompt.routeRevision(), prompt.attachmentPreviews(), List.copyOf(referenceRoots), state.interactionMode, state.accessScope, computerTarget);
    }

    private boolean startPrompt(PendingPrompts.Prompt prompt) {
        if (disposed || active != null || browser.busy() || webQuery != null || stopping || choosingReferenceRoot) { return false; }
        var settings = CodeGhostSettings.getInstance().getState();
        if (settings.executable.isBlank()) {
            status.setText("请先选择 CodeGhost 运行程序");
            ShowSettingsUtil.getInstance().showSettingsDialog(project, CodeGhostConfigurable.class); return false;
        }
        if (project.getBasePath() == null || !"chat".equals(state.interactionMode) && !saveProjectDocuments()) { return false; }
        var request = makeRequest(prompt);
        try {
            request.frame(request.newRequestId());
        } catch (IllegalArgumentException error) { status.setText(error.getMessage()); return false; }
        lastPrompt = prompt.text(); lastReferences = prompt.references();
        var config = new BridgeConfig(List.of(settings.executable, "ide", "--stdio"),
            Duration.ofSeconds(180), Duration.ofSeconds(90), Duration.ofMinutes(settings.maxMinutes), WorkbenchEnvironment.variables(settings));
        toolWarning = false;
        String visibleReferences = lastReferences.isEmpty() ? "" : "\n引用 · "
            + lastReferences.stream().map(ContextDraft.Reference::label).collect(java.util.stream.Collectors.joining("、"));
        flush(); transcript.beginTurn(lastPrompt, visibleReferences.strip()); latest.setVisible(false); scrollToLatest();
        execution.begin(System.nanoTime());
        setRunning(true);
        JsonObject turn = new JsonObject(); turn.addProperty("type", "turn"); turn.addProperty("text", prompt.text());
        var attached = new com.google.gson.JsonArray();
        for (String path : prompt.attachmentPaths()) {
            if (webAttachmentCatalog.containsKey(path)) {
                var metadata = webAttachmentCatalog.get(path).deepCopy(); metadata.remove("content"); attached.add(metadata);
            }
        }
        turn.add("attachments", attached); webEvents.add(turn);
        long generation = ++runGeneration;
        active = new AgentProcess(config, request, event -> { if (generation == runGeneration) { onEvent(event, generation); } },
            exit -> ui(() -> { if (generation == runGeneration) { completed(exit); } }));
        active.start();
        computerTarget = ""; computerTargetTitle = "";
        return true;
    }

    private boolean saveProjectDocuments() {
        var manager = FileDocumentManager.getInstance();
        Path root = Path.of(project.getBasePath()).toAbsolutePath().normalize();
        var pending = java.util.Arrays.stream(manager.getUnsavedDocuments()).filter(document -> {
            var file = manager.getFile(document);
            return file != null && Path.of(file.getPath()).toAbsolutePath().normalize().startsWith(root);
        }).toList();
        if (pending.isEmpty()) { return true; }
        int answer = Messages.showYesNoDialog(project, "Agent 使用磁盘文件，是否先保存当前项目的未保存文件？",
            "保存项目文件", "保存并发送", "取消", Messages.getQuestionIcon());
        if (answer != Messages.YES) { return false; }
        pending.forEach(manager::saveDocument);
        return true;
    }

    private void onEvent(JsonObject event, long generation) {
        String type = BridgeProtocol.text(event, "type");
        if (!type.equals("heartbeat") && !type.equals("hello")) { webEvents.add(event.deepCopy()); }
        switch (type) {
            case "text" -> output.add(BridgeProtocol.text(event, "mode").equals("replace") ? "text-snapshot" : "text", BridgeProtocol.text(event, "text"));
            case "thinking" -> output.add("thinking", BridgeProtocol.text(event, "text"));
            case "session" -> uiRun(generation, () -> rememberSession(BridgeProtocol.text(event, "sessionId")));
            case "start" -> uiRun(generation, () -> status.setText("正在执行 · 当前项目"));
            case "activity" -> {
                output.add("activity", BridgeProtocol.text(event, "tool"), true, BridgeProtocol.text(event, "stepId"),
                    BridgeProtocol.text(event, "preview"), "");
                uiRun(generation, () -> status.setText("正在调用 " + BridgeProtocol.text(event, "tool")));
            }
            case "tool" -> {
                boolean success = event.has("success") && event.get("success").getAsBoolean();
                toolWarning |= !success;
                output.add("tool", BridgeProtocol.text(event, "tool"), success, BridgeProtocol.text(event, "stepId"),
                    BridgeProtocol.text(event, "preview"), BridgeProtocol.text(event, "summary"));
            }
            case "notice", "error" -> {
                if (BridgeProtocol.text(event, "kind").equals("plan-review")) {
                    uiRun(generation, () -> { pendingPlanId = BridgeProtocol.text(event, "planId"); status.setText("计划已准备好，等待确认"); });
                }
                if (BridgeProtocol.text(event, "kind").equals("subagent")) { output.add("subagent", event.toString()); }
                else if (BridgeProtocol.text(event, "kind").equals("file-stats")) {
                    uiRun(generation, () -> execution.fileChanges(event.get("additions").getAsLong(), event.get("deletions").getAsLong(), event.get("exact").getAsBoolean()));
                } else { output.add("notice", BridgeProtocol.text(event, "message")); }
            }
            case "approval" -> uiRun(generation, () -> showApproval(event));
            case "result" -> {
                if (event.has("text")) { output.add("text-snapshot", BridgeProtocol.text(event, "text")); }
                if (event.has("sessionId")) { uiRun(generation, () -> rememberSession(BridgeProtocol.text(event, "sessionId"))); }
            }
            case "usage" -> {
                var usage = event.getAsJsonObject("usage");
                if (usage.has("outputTokens")) { uiRun(generation, () -> execution.usage(usage.get("outputTokens").getAsLong(), usage.has("estimated") && usage.get("estimated").getAsBoolean())); }
            }
            default -> { }
        }
    }

    private void showApproval(JsonObject event) {
        if (active == null || stopping || disposed) { return; }
        approvalId = BridgeProtocol.text(event, "approvalId");
        String summary = BridgeProtocol.text(event, "summary");
        approvalTool = BridgeProtocol.text(event, "tool");
        sessionEligible = event.has("sessionEligible") && event.get("sessionEligible").getAsBoolean() && !state.sessionId.isBlank();
        approval.showRequest(summary, BridgeProtocol.text(event, "preview"), sessionEligible,
            event.has("highRisk") && event.get("highRisk").getAsBoolean());
        ((CardLayout) conversation.getLayout()).show(conversation, "messages");
        output.add("notice", "待确认：" + summary);
        status.setText("等待你的确认");
        revalidate();
    }

    private void decide(String decision) {
        if (active == null || approvalId == null || stopping) { return; }
        if (decision.equals("approve-session")) {
            if (!sessionEligible) { return; }
            try { grants.allow(state.sessionId, approvalTool); }
            catch (RuntimeException error) { status.setText(error.getMessage()); return; }
        }
        approval.pending();
        active.approve(approvalId, decision);
        approvalId = null;
        approval.setVisible(false);
        status.setText(decision.equals("reject") ? "已拒绝本次操作" : decision.equals("approve-session") ? "已允许本会话的同类项目修改" : "已允许本次操作");
        output.add("notice", status.getText() + " · " + approvalTool);
    }

    private void completed(AgentProcess.Exit exit) {
        boolean paused = stopping;
        active = null;
        stopping = false;
        approvalId = null;
        approval.setVisible(false);
        setRunning(false);
        restore.setVisible(!exit.success());
        pendingPlanId = "";
        status.setText(exit.success() && toolWarning ? "已完成 · 存在工具警告" : exit.message());
        flush();
        transcript.finish(status.getText());
        JsonObject finished = new JsonObject(); finished.addProperty("type", "finished");
        finished.addProperty("success", exit.success()); finished.addProperty("message", status.getText()); webEvents.add(finished);
        execution.finish(status.getText(), System.nanoTime());
        runIndicator.setForeground(exit.success() ? toolWarning ? new JBColor(0xA36C1D, 0xD99D47)
            : new JBColor(0x268153, 0x57B98B) : new JBColor(0xB62E39, 0xF77982));
        renderQueue();
        var root = ProjectUtil.guessProjectDir(project);
        if (root != null) { VfsUtil.markDirtyAndRefresh(true, true, true, root); }
        boolean immediate = runQueuedAfterStop; runQueuedAfterStop = false;
        if ((immediate || exit.success() && !paused) && !pending.items().isEmpty()) { ui(this::runNextPrompt); }
    }

    private void chooseWorkProfileFile(String id, JsonObject message) {
        String action = BridgeProtocol.text(message, "action");
        if (!List.of("read", "save").contains(action)) { throw new IllegalArgumentException("画像文件操作无效"); }
        var chooser = new javax.swing.JFileChooser();
        chooser.setDialogTitle(action.equals("read") ? "导入本机画像" : "导出本机画像");
        chooser.setFileFilter(new javax.swing.filechooser.FileNameExtensionFilter("CodeGhost画像 (*.json)", "json"));
        chooser.setSelectedFile(new java.io.File("CodeGhost-profiles.json"));
        int result = action.equals("read") ? chooser.showOpenDialog(this) : chooser.showSaveDialog(this);
        if (result != javax.swing.JFileChooser.APPROVE_OPTION) {
            var cancelled = new JsonObject(); cancelled.addProperty("cancelled", true); webReply(id, cancelled, ""); return;
        }
        Path path = chooser.getSelectedFile().toPath().toAbsolutePath().normalize();
        String content = BridgeProtocol.text(message, "content");
        ApplicationManager.getApplication().executeOnPooledThread(() -> {
            try {
                var reply = new JsonObject();
                if (action.equals("read")) { reply.addProperty("content", WorkProfileArchive.read(path)); }
                else { WorkProfileArchive.write(path, content); }
                ApplicationManager.getApplication().invokeLater(() -> { if (!disposed) { webReply(id, reply, ""); } });
            } catch (Exception cause) {
                ApplicationManager.getApplication().invokeLater(() -> { if (!disposed) {
                    webReply(id, new JsonObject(), "画像文件读取或保存失败，请检查JSON格式、大小与文件名；已有文件不会覆盖。");
                } });
            }
        });
    }

    private void setRunning(boolean running) {
        boolean idle = !running && !browser.busy();
        send.setEnabled(!browser.busy() && !stopping && !input.getText().isBlank());
        enqueue.setEnabled(send.isEnabled());
        ((CardLayout) primaryAction.getLayout()).show(primaryAction, running ? "stop" : "send");
        stop.setEnabled(running);
        cancelQuery.setVisible(browser.busy());
        agentProfile.setEnabled(idle);
        fresh.setEnabled(idle);
        history.setEnabled(idle && pending.items().isEmpty()); permissions.setEnabled(idle); model.setEnabled(idle); older.setEnabled(idle);
        reasoning.setEnabled(idle); refresh.setEnabled(idle);
        startQueue.setEnabled(idle);
        input.getEmptyText().setText(running ? "执行中，Enter 加入待执行队列…" : "@ 引用文件，# 选择 Agent，! 插入提示词，Enter 发送");
        restore.setEnabled(idle); transcript.setRunning(!idle);
        if (running) { stopping = false; runIndicator.setForeground(new JBColor(0xA36C1D, 0xD99D47)); status.setText("正在连接 CodeGhost…"); }
    }

    private void flush() {
        var batch = output.drain();
        if (workbench != null) { return; }
        if (active != null) { transcript.repaint(); }
        if (batch.events().isEmpty()) { return; }
        var bar = conversationScroll.getVerticalScrollBar();
        boolean follow = bar.getValue() + bar.getVisibleAmount() >= bar.getMaximum() - 32;
        ((CardLayout) conversation.getLayout()).show(conversation, "messages");
        for (var event : batch.events()) {
            switch (event.kind()) {
                case "text" -> { transcript.appendText(event.text()); execution.text(event.text(), System.nanoTime()); }
                case "text-snapshot" -> { transcript.replaceText(event.text()); execution.text(event.text(), System.nanoTime()); }
                case "thinking" -> transcript.thinking(event.text());
                case "activity" -> { transcript.activity(event.text(), event.stepId(), event.preview()); execution.tool(event.stepId(), false, ""); }
                case "tool" -> {
                    transcript.tool(event.text(), event.success(), event.stepId(), event.preview(), event.summary());
                    execution.tool(event.stepId(), true, event.success() && event.summary().equals("文件已更新") ? event.preview() : "");
                }
                case "subagent" -> {
                    var task = com.google.gson.JsonParser.parseString(event.text()).getAsJsonObject();
                    String id = BridgeProtocol.text(task, "batchId") + ":" + BridgeProtocol.text(task, "taskId");
                    String taskStatus = BridgeProtocol.text(task, "status");
                    transcript.subagent(id, BridgeProtocol.text(task, "title"), taskStatus,
                        task.has("tools") ? task.get("tools").getAsInt() : -1, BridgeProtocol.text(task, "summary"));
                    execution.subagent(id, taskStatus);
                }
                default -> transcript.notice(event.text());
            }
        }
        updateOmissions(batch.omitted() + transcript.takeOmitted());
        latest.setVisible(!follow);
        if (follow) { scrollToLatest(); }
    }

    private static Icon icon(String name) {
        return IconLoader.getIcon("/icons/lucide/" + name + ".svg", CodeGhostPanel.class);
    }

    private void updateOmissions(long count) {
        omittedCharacters += count;
        if (omittedCharacters > 0) {
            omissions.setVisible(true);
            omissions.setText("已省略 " + omittedCharacters + " 字符；完整会话保存在本地客户端");
        }
    }

    private void scrollToLatest() {
        SwingUtilities.invokeLater(() -> { if (!disposed) {
            var bar = conversationScroll.getVerticalScrollBar(); bar.setValue(bar.getMaximum());
        } });
    }

    private void copyText(String text) {
        com.intellij.openapi.ide.CopyPasteManager.getInstance().setContents(new java.awt.datatransfer.StringSelection(text));
        status.setText("已复制");
    }

    private void editMessage(String text, boolean resend) {
        if (active != null || browser.busy()) { return; }
        String message = resend ? "将本条消息作为新一轮重新发送，可能产生模型费用；不会撤销之前的文件修改。是否继续？"
            : "将本条消息放入输入框。可以增删文件引用，确认后再发送。";
        if (resend || !input.getText().isBlank() || !draft.references().isEmpty()) {
            if (Messages.showYesNoDialog(project, message + " 当前草稿会被替换。", resend ? "重新发送" : "编辑消息", Messages.getQuestionIcon()) != Messages.YES) { return; }
        }
        draftGeneration++; draft.clear();
        if (text.equals(lastPrompt)) { draft.addAll(lastReferences); }
        renderReferences(); input.setText(text); input.requestFocusInWindow();
        var restored = webEvent("draftRestored"); restored.addProperty("text", text); webEvents.add(restored);
        if (resend) { submit(); }
    }

    private void ui(Runnable task) {
        ApplicationManager.getApplication().invokeLater(() -> { if (!disposed && !project.isDisposed()) { task.run(); } });
    }

    private void uiRun(long generation, Runnable task) { ui(() -> { if (generation == runGeneration) { task.run(); } }); }

    private void webMessage(JsonObject message) {
        String id = BridgeProtocol.text(message, "id");
        String type = BridgeProtocol.text(message, "type");
        try {
            switch (type) {
                case "ready" -> {
                    webReady = true; webSnapshot = "";
                    JsonObject replay = webEvent("events"); replay.add("events", webReplay.events()); workbench.emit(replay);
                    flushWorkbench();
                    discoverRuntime("", true);
                }
                case "draft" -> input.setText(BridgeProtocol.text(message, "text"));
                case "newConversation" -> CodeGhostToolWindowFactory.openConversation(project, state.panelId, "", "");
                case "conversationSwitch" -> CodeGhostToolWindowFactory.openConversation(project, state.panelId, BridgeProtocol.text(message, "conversationId"), "");
                case "conversationAction" -> {
                    CodeGhostToolWindowFactory.conversationAction(project, state.panelId,
                        BridgeProtocol.text(message, "action"), BridgeProtocol.text(message, "conversationId"), BridgeProtocol.text(message, "targetId"));
                    webReply(id, new JsonObject(), "");
                }
                case "send" -> sendWorkbench(message);
                case "stop" -> stop.doClick();
                case "new" -> {
                    if (active != null || discovering || webQueries.mutating()) { throw new IllegalArgumentException("当前任务或保存尚未结束，原对话已保留。"); }
                    fresh.doClick();
                    if (state.sessionId.isBlank()) { webAttachments.clear(); webEvents.add(webEvent("clear")); webReply(id, new JsonObject(), ""); }
                    else { throw new IllegalArgumentException("已取消新建，原对话已保留。"); }
                }
                case "split", "newPanel" -> { split.run(); webReply(id, new JsonObject(), ""); }
                case "openSession" -> {
                    String sessionId = BridgeProtocol.text(message, "sessionId");
                    var payload = new JsonObject(); payload.addProperty("action", "sessionInfo"); payload.addProperty("sessionId", sessionId);
                    inspectNative(payload, reply -> {
                        if (!reply.success()) { webReply(id, null, reply.error()); return; }
                        try {
                            if (reply.data().get("archived").getAsBoolean()) { throw new IllegalArgumentException("请先恢复已归档对话。"); }
                            CodeGhostToolWindowFactory.openSession(project, sessionId, BridgeProtocol.text(message, "draft"),
                                message.has("retry") && message.get("retry").getAsBoolean(), message.has("reattachRequired") && message.get("reattachRequired").getAsBoolean());
                            webReply(id, new JsonObject(), "");
                        } catch (RuntimeException error) { webReply(id, null, error.getMessage()); }
                    });
                }
                case "detachSession" -> {
                    if (active == null && state.sessionId.equals(BridgeProtocol.text(message, "sessionId"))) {
                        state.sessionId = ""; state.conversationTitle = ""; sessionTitle.setText("新会话"); webEvents.add(webEvent("clear"));
                        CodeGhostToolWindowFactory.sessionTitle(project, state.panelId, PanelLifecycle.title(state));
                        status.setText("此会话已在其他窗口删除或归档，输入草稿已保留。");
                    }
                }
                case "selectPanel" -> CodeGhostToolWindowFactory.selectPanel(project, BridgeProtocol.text(message, "panelId"), false);
                case "closePanel" -> CodeGhostToolWindowFactory.selectPanel(project, BridgeProtocol.text(message, "panelId"), true);
                case "panelAction" -> { CodeGhostToolWindowFactory.panelAction(project, BridgeProtocol.text(message, "action"),
                    BridgeProtocol.text(message, "panelId"), BridgeProtocol.text(message, "label")); webReply(id, new JsonObject(), ""); }
                case "processes" -> { var result = new JsonObject(); result.add("items", CodeGhostToolWindowFactory.processes(project)); webReply(id, result, ""); }
                case "stopPanelProcess" -> { CodeGhostToolWindowFactory.stopProcess(project, BridgeProtocol.text(message, "panelId"),
                    BridgeProtocol.text(message, "requestId")); webReply(id, new JsonObject(), ""); }
                case "workProfileFile" -> chooseWorkProfileFile(id, message);
                case "reference" -> chooseReference();
                case "removeReference" -> {
                    int index = message.get("index").getAsInt();
                    if (index >= 0 && index < draft.references().size()) { draft.remove(draft.references().get(index)); renderReferences(); }
                }
                case "clipboard" -> {
                    if (webAttachments.size() >= 20) { throw new IllegalArgumentException("附件最多 20 个"); }
                    var incoming = new com.google.gson.JsonArray(); incoming.add(message.getAsJsonObject("attachment"));
                    long bytes = webAttachments.stream().mapToLong(item -> item.get("size").getAsLong()).sum();
                    var attached = attachmentStore.captureAll(incoming, bytes).getFirst();
                    webAttachments.add(attached); webAttachmentCatalog.put(BridgeProtocol.text(attached, "path"), attached);
                    webReply(id, attached, "");
                }
                case "pasteMessage" -> {
                    if (message.has("sessionId") && !state.sessionId.equals(BridgeProtocol.text(message, "sessionId"))
                        || message.has("conversationId") && !state.conversationId.equals(BridgeProtocol.text(message, "conversationId"))) {
                        throw new IllegalArgumentException("会话已变化，请重新粘贴");
                    }
                    var incoming = message.getAsJsonArray("attachments");
                    if (incoming == null || webAttachments.size() + incoming.size() > 20) { throw new IllegalArgumentException("附件最多20个，原输入已保留"); }
                    long bytes = webAttachments.stream().mapToLong(item -> item.get("size").getAsLong()).sum();
                    var captured = attachmentStore.captureAll(incoming, bytes);
                    webAttachments.addAll(captured);
                    for (var item : captured) { webAttachmentCatalog.put(BridgeProtocol.text(item, "path"), item); }
                    var result = new JsonObject(); var values = new com.google.gson.JsonArray(); captured.forEach(values::add);
                    result.add("attachments", values); webReply(id, result, "");
                }
                case "removeAttachment" -> {
                    int index = message.get("index").getAsInt();
                    if (index >= 0 && index < webAttachments.size()) { webAttachments.remove(index); }
                }
                case "permission" -> {
                    String mode = BridgeProtocol.text(message, "value");
                    if (!List.of("confirm-changes", "safe", "ask-all", "read-only", "plan", "fullauto").contains(mode)
                        || active != null || submission != null || !pending.items().isEmpty()) {
                        throw new IllegalArgumentException("当前无法更改权限");
                    }
                    state.interactionMode = "execute";
                    CodeGhostSettings.getInstance().getState().permissionMode = mode; grants.clear(); updateToolLabels();
                }
                case "interactionMode" -> {
                    String value = BridgeProtocol.text(message, "value");
                    if (active != null || submission != null || !pending.items().isEmpty() || !List.of("chat", "execute").contains(value)) {
                        throw new IllegalArgumentException("请等待当前任务结束后切换模式，输入已保留。");
                    }
                    state.interactionMode = value; grants.clear();
                    webReply(id, new JsonObject(), "");
                }
                case "accessScope" -> {
                    String value = BridgeProtocol.text(message, "value");
                    if (active != null || submission != null || !pending.items().isEmpty() || !List.of("project", "machine").contains(value)) {
                        throw new IllegalArgumentException("当前不能切换资源范围，输入已保留。");
                    }
                    state.accessScope = value;
                    if (value.equals("project")) { computerTarget = ""; computerTargetTitle = ""; }
                    webReply(id, new JsonObject(), "");
                }
                case "computerTarget" -> {
                    if (active != null || submission != null || !pending.items().isEmpty()) { throw new IllegalArgumentException("请等待当前任务结束后选择目标窗口。"); }
                    if (!message.has("target") || message.get("target").isJsonNull()) { computerTarget = ""; computerTargetTitle = ""; }
                    else {
                        var target = message.getAsJsonObject("target");
                        String token = BridgeProtocol.text(target, "id"), title = BridgeProtocol.text(target, "title");
                        if (token.isBlank() || token.length() > 1024 || title.length() > 512) { throw new IllegalArgumentException("目标窗口无效"); }
                        computerTarget = token; computerTargetTitle = title; state.accessScope = "machine";
                    }
                    webReply(id, new JsonObject(), "");
                }
                case "model" -> {
                    if (webQueries.mutating()) { throw new IllegalArgumentException("模型设置正在更新，请稍后切换"); }
                    String provider = BridgeProtocol.text(message, "providerId"), selected = BridgeProtocol.text(message, "model");
                    String revision = BridgeProtocol.text(message, "routeRevision");
                    if (!provider.matches("[A-Za-z0-9_-]{1,256}") || selected.isBlank() || selected.length() > 256 || revision.isBlank() || revision.length() > 80) {
                        throw new IllegalArgumentException("请选择供应商中的模型");
                    }
                    if (!state.providerId.equals(provider) || !state.model.equals(selected)) { state.reasoning = ""; }
                    state.providerId = provider; state.model = selected; state.routeRevision = revision;
                    if (!state.sessionId.isBlank()) { CodeGhostProjectState.remember(state, sessionTitle.getText()); }
                    JsonObject selection = new JsonObject(); selection.addProperty("providerId", provider);
                    selection.addProperty("model", selected); selection.addProperty("routeRevision", revision); webReply(id, selection, "");
                }
                case "reasoning" -> {
                    String value = BridgeProtocol.text(message, "value");
                    if (active == null && List.of("", "inherit", "off", "on", "低", "中", "高", "超高", "最高", "极限").contains(value)) { state.reasoning = value; }
                }
                case "agent" -> { if (active == null) { setProfile(BridgeProtocol.text(message, "value"), BridgeProtocol.text(message, "name")); } }
                case "approval" -> {
                    if (!BridgeProtocol.text(message, "approvalId").equals(approvalId)) { throw new IllegalArgumentException("审批已失效"); }
                    String decision = BridgeProtocol.text(message, "value");
                    if (!List.of("approve", "approve-session", "reject").contains(decision)) { throw new IllegalArgumentException("审批选择无效"); }
                    decide(decision);
                }
                case "history" -> {
                    pending.requireEmptyForHistory();
                    browser.loadHistory(BridgeProtocol.text(message, "sessionId"),
                        message.has("before") && !message.get("before").isJsonNull() ? message.get("before").getAsInt() : null, true);
                }
                case "refresh" -> refresh.doClick();
                case "link" -> {
                    String url = BridgeProtocol.text(message, "url");
                    if (!url.matches("(?i)^(https://|mailto:).*") || url.length() > 4096) {
                        throw new IllegalArgumentException("链接地址不受支持");
                    }
                    com.intellij.ide.BrowserUtil.browse(url);
                }
                case "voiceStart" -> {
                    if (active != null || stopping || disposed) throw new IllegalArgumentException("请等待当前任务结束后录音");
                    voiceRecorder.start(BridgeProtocol.text(message, "token")).whenComplete((value, error) -> ui(() ->
                        webReply(id, error == null ? new JsonObject() : null, error == null ? "" : "无法录音，请检查系统麦克风权限和输入设备")));
                }
                case "voiceLevel" -> {
                    var result = new JsonObject(); result.addProperty("level", voiceRecorder.level(BridgeProtocol.text(message, "token")));
                    webReply(id, result, "");
                }
                case "voiceStop" -> voiceRecorder.stop(BridgeProtocol.text(message, "token")).whenComplete((audio, error) -> ui(() -> {
                    if (error != null) { webReply(id, null, "录音为空、过短或不可用，请重试"); return; }
                    var result = new JsonObject(); result.addProperty("kind", "audio"); result.addProperty("mime", "audio/wav");
                    result.addProperty("name", "语音输入.wav"); result.addProperty("path", "");
                    result.addProperty("size", audio.size()); result.addProperty("content", audio.content()); webReply(id, result, "");
                }));
                case "voiceCancel" -> voiceRecorder.cancel(BridgeProtocol.text(message, "token"));
                case "cancelVoiceQuery" -> {
                    String queryId = BridgeProtocol.text(message, "requestId");
                    String token = webQueries.voiceToken(queryId);
                    if (webQueries.cancelVoice(queryId) && webQuery != null) {
                        if (token.isBlank()) webQuery.close(); else cancelVoiceTranscription(token);
                    }
                }
                case "inspect" -> inspectWorkbench(message);
                case "settings" -> saveWorkbenchSettings(id, message.getAsJsonObject("data"));
                case "probe" -> probeWorkbench(id, BridgeProtocol.text(message, "kind"), BridgeProtocol.text(message, "path"));
                case "discover" -> discoverRuntime(id, false);
                case "chooseRuntime" -> {
                    var descriptor = com.intellij.openapi.fileChooser.FileChooserDescriptorFactory.singleFile().withTitle("选择 CodeGhost 程序");
                    var file = FileChooser.chooseFile(descriptor, project, null);
                    if (file == null) { webReply(id, null, "已取消选择"); }
                    else { CodeGhostSettings.getInstance().getState().executable = file.getPath(); discoverRuntime(id, false); }
                }
                case "chooseReferenceRoot" -> {
                    if (active != null || stopping || choosingReferenceRoot || submission != null || browser.busy() || webQuery != null) {
                        throw new IllegalArgumentException("请等待当前操作结束后再添加参考目录");
                    }
                    choosingReferenceRoot = true;
                    int generation = draftGeneration; String session = state.sessionId;
                    try {
                        var file = FileChooser.chooseFile(com.intellij.openapi.fileChooser.FileChooserDescriptorFactory.singleDir()
                            .withTitle("添加只读参考目录（不切换当前项目）"), project, null);
                        var result = new JsonObject();
                        if (file == null || disposed || generation != draftGeneration || !session.equals(state.sessionId)) {
                            result.addProperty("cancelled", true); webReply(id, result, ""); break;
                        }
                        if (active != null || stopping || submission != null || browser.busy() || webQuery != null) { throw new IllegalArgumentException("任务状态已变化，请结束后重试"); }
                        String path = BridgeRequest.validateReferenceRoot(file.getPath()).toString();
                        if (referenceRoots.size() >= 16 && !referenceRoots.contains(path)) { throw new IllegalArgumentException("只读参考目录最多16个"); }
                        referenceRoots.add(path); result.addProperty("path", path);
                        status.setText("已添加只读参考目录；当前项目不变，关闭面板后授权失效"); webReply(id, result, "");
                    } finally { choosingReferenceRoot = false; }
                }
                case "revokeReferenceRoot" -> {
                    if (active != null || stopping || choosingReferenceRoot || submission != null) { throw new IllegalArgumentException("请等待当前任务结束后再撤销授权"); }
                    referenceRoots.remove(BridgeProtocol.text(message, "path")); webReply(id, new JsonObject(), "");
                }
                case "chooseProject" -> {
                    if (active != null || stopping || submission != null) throw new IllegalArgumentException("请等待当前任务结束后切换项目");
                    var file = FileChooser.chooseFile(com.intellij.openapi.fileChooser.FileChooserDescriptorFactory.singleDir().withTitle("在新的IDE窗口打开项目"), project, null);
                    if (file == null) { webReply(id, new JsonObject(), ""); break; }
                    String path = file.getPath();
                    ApplicationManager.getApplication().executeOnPooledThread(() -> {
                        try {
                            var opened = com.intellij.ide.impl.ProjectUtil.openOrImport(Path.of(path), project, true);
                            ui(() -> webReply(id, opened == null ? null : new JsonObject(), opened == null ? "项目未打开，当前项目与草稿已保留" : ""));
                        } catch (RuntimeException error) { ui(() -> webReply(id, null, "项目打开失败，当前项目与草稿已保留")); }
                    });
                }
                case "chooseDirectory" -> {
                    var file = FileChooser.chooseFile(com.intellij.openapi.fileChooser.FileChooserDescriptorFactory.singleDir().withTitle("选择空目录"), project, null);
                    if (file == null) { webReply(id, null, "已取消选择"); }
                    else { var result = new JsonObject(); result.addProperty("path", file.getPath()); webReply(id, result, ""); }
                }
                case "queueRemove" -> { pending.remove(message.get("index").getAsInt()); renderQueue(); }
                case "queueMove" -> { pending.move(message.get("index").getAsInt(), message.get("direction").getAsInt()); renderQueue(); }
                case "queueEdit" -> editQueued(message.get("index").getAsInt());
                case "queueSteer" -> {
                    if (active == null) { throw new IllegalArgumentException("当前没有运行任务"); }
                    int index = message.get("index").getAsInt(); var prompt = pending.items().get(index);
                    if (!prompt.attachmentPaths().isEmpty() || !prompt.references().isEmpty()) { throw new IllegalArgumentException("带附件的任务请排队执行"); }
                    active.steer(prompt.text()); pending.remove(index); renderQueue();
                }
                case "queueStart" -> runNextPrompt();
                case "queueSendNow" -> {
                    int index = message.get("index").getAsInt();
                    if (stopping || index < 0 || index >= pending.items().size()) { throw new IllegalArgumentException("队列已变化或正在停止，请稍后重试。"); }
                    if (active != null && Messages.showYesNoDialog(project, "停止当前执行后，立即处理这条待执行任务？其余任务继续保留。",
                        "立即执行", Messages.getQuestionIcon()) != Messages.YES) { break; }
                    pending.moveToFront(index); renderQueue();
                    if (active == null) { runNextPrompt(); }
                    else { runQueuedAfterStop = true; stop.doClick(); }
                }
                case "planDecision" -> {
                    if (active == null || pendingPlanId.isBlank() || !pendingPlanId.equals(BridgeProtocol.text(message, "planId"))) {
                        throw new IllegalArgumentException("计划确认已失效");
                    }
                    active.plan(pendingPlanId, BridgeProtocol.text(message, "decision"), BridgeProtocol.text(message, "note")); pendingPlanId = "";
                }
                case "editLast" -> editMessage(lastPrompt, false);
                case "retryLast" -> editMessage(lastPrompt, true);
                case "copy" -> { copyText(BridgeProtocol.text(message, "text")); webReply(id, new JsonObject(), ""); }
                case "messageClipboard" -> ApplicationManager.getApplication().executeOnPooledThread(() -> {
                    try { var result = WorkbenchClipboard.execute(message); ui(() -> webReply(id, result, "")); }
                    catch (Exception error) { ui(() -> webReply(id, new JsonObject(), "剪贴板暂不可用，请重试或使用Ctrl+V")); }
                });
                case "export" -> { IdeWorkspaceHost.export(project, BridgeProtocol.text(message, "title"), BridgeProtocol.text(message, "content")); webReply(id, new JsonObject(), ""); }
                case "openFile" -> { IdeWorkspaceHost.openFile(project, BridgeProtocol.text(message, "path"), message.has("line") ? message.get("line").getAsInt() : 1); webReply(id, new JsonObject(), ""); }
                case "openDiff" -> {
                    JsonObject inspection = message.deepCopy(); inspection.addProperty("operation", "workspace");
                    JsonObject payload = new JsonObject(); payload.addProperty("action", "diff");
                    payload.addProperty("runId", BridgeProtocol.text(message, "runId")); payload.addProperty("path", BridgeProtocol.text(message, "path"));
                    inspection.add("payload", payload); inspectWorkbench(inspection);
                }
                default -> throw new IllegalArgumentException("不支持的工作台操作");
            }
        } catch (RuntimeException | java.io.IOException error) {
            webReply(id, null, error.getMessage() == null ? "操作未完成，请重试" : error.getMessage());
        }
    }

    private static JsonObject webEvent(String type) {
        JsonObject event = new JsonObject(); event.addProperty("type", type); return event;
    }

    private void webReply(String id, JsonObject data, String error) {
        var completion = nativeReplies.remove(id);
        if (completion != null) {
            if (data == null) { status.setText(error); var notice = webEvent("notice"); notice.addProperty("kind", "info"); notice.addProperty("message", error); webEvents.add(notice); }
            completion.accept(new cn.modelghost.codeghost.bridge.WorkspaceQuery.Reply(data, error)); return;
        }
        JsonObject reply = webEvent("reply"); reply.addProperty("id", id);
        reply.add("data", data); reply.addProperty("error", error); webEvents.add(reply);
    }

    private void inspectWorkbench(JsonObject message) {
        webQueries.add(message);
        drainWorkbenchQueries();
    }

    /** 独立的有界本地取消信号，让原转写完成finally记账；不杀其他查询或重发ASR。 */
    private void cancelVoiceTranscription(String token) {
        if (!token.matches("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}") || disposed || voiceCancellations.size() >= 4) return;
        var request = new JsonObject(); request.addProperty("protocolVersion", BridgeProtocol.VERSION);
        request.addProperty("workspace", project.getBasePath()); request.addProperty("operation", "workspace");
        var payload = new JsonObject(); payload.addProperty("action", "voiceInput"); payload.addProperty("command", "cancel"); payload.addProperty("token", token);
        request.add("payload", payload);
        var holder = new cn.modelghost.codeghost.bridge.WorkspaceQuery[1];
        holder[0] = new cn.modelghost.codeghost.bridge.WorkspaceQuery(List.of(CodeGhostSettings.getInstance().getState().executable, "ide", "inspect"),
            request, Duration.ofSeconds(20), reply -> ui(() -> voiceCancellations.remove(holder[0])));
        voiceCancellations.add(holder[0]); holder[0].start();
    }

    private void drainWorkbenchQueries() {
        if (disposed || discovering || webQuery != null || browser.busy()) { return; }
        if (submission != null) { drainSubmission(); return; }
        if (!runtimeDiscoveryCompleted) { discoverRuntime("", true); return; }
        var job = webQueries.next();
        if (job == null) { return; }
        try { startWorkbenchQuery(job); }
        catch (RuntimeException error) {
            for (String id : job.ids()) { webReply(id, null, error.getMessage()); }
            webQueries.complete();
        }
    }

    private void startWorkbenchQuery(WorkbenchQueries.Job job) {
        var message = job.message();
        var settings = CodeGhostSettings.getInstance().getState();
        if (active != null && job.mutation()) { throw new IllegalArgumentException("任务正在执行，设置草稿已保留，请在结束后重试保存。"); }
        if (settings.executable.isBlank() || project.getBasePath() == null) { throw new IllegalArgumentException("请先打开项目，并在环境设置识别或选择本地 CodeGhost 程序，无需启动PC窗口。"); }
        String operation = BridgeProtocol.text(message, "operation");
        if (operation.equals("sessions")) { pending.requireEmptyForHistory(); }
        if (!List.of("configuration", "models", "agents", "sessions", "workspace", "sync").contains(operation)) {
            throw new IllegalArgumentException("本地查询范围无效");
        }
        var payload = message.has("payload") ? message.getAsJsonObject("payload") : new JsonObject();
        String action = BridgeProtocol.text(payload, "action");
        if (action.startsWith("session") && !List.of("sessionList", "sessionInfo", "sessionPreview").contains(action)) { pending.requireEmptyForHistory(); }
        if (action.startsWith("delete") || action.equals("sessionDelete") || action.startsWith("worktree") && !action.equals("worktrees")
            || action.equals("review") && BridgeProtocol.text(payload, "decision").equals("restore")) {
            String question = action.equals("review") ? "撤回会还原所选文件，是否继续？" : "删除后无法从列表恢复，是否继续？";
            if (action.equals("worktreeCreate")) { question = "将在所选空目录创建工作副本和新分支，是否继续？"; }
            if (action.equals("worktreeRemove")) { question = "将移除所选工作副本目录，Git分支会保留。是否继续？"; }
            if (Messages.showYesNoDialog(project, question, "确认操作", Messages.getQuestionIcon()) != Messages.YES) {
                throw new IllegalArgumentException("已取消操作");
            }
        }
        JsonObject request = new JsonObject(); request.addProperty("protocolVersion", BridgeProtocol.VERSION);
        request.addProperty("workspace", project.getBasePath()); request.addProperty("operation", operation);
        if (List.of("configuration", "workspace", "sync").contains(operation) && message.has("payload")) { request.add("payload", message.get("payload")); }
        webQuery = new cn.modelghost.codeghost.bridge.WorkspaceQuery(List.of(settings.executable, "ide", "inspect"),
            request, Duration.ofSeconds(180), reply -> ui(() -> {
                webQuery = null;
                if (reply.success() && action.equals("workProfiles") && payload.has("request")
                    && BridgeProtocol.text(payload.getAsJsonObject("request"), "command").equals("activate")) {
                    var route = reply.data().getAsJsonObject("current");
                    if (route != null) {
                        state.providerId = BridgeProtocol.text(route, "providerId"); state.model = BridgeProtocol.text(route, "model");
                        state.routeRevision = BridgeProtocol.text(route, "routeRevision"); state.reasoning = "";
                        grants.clear();
                    }
                }
                if (reply.success() && List.of("sessionRename", "sessionDelete", "sessionArchive").contains(action)) {
                    CodeGhostToolWindowFactory.sessionChanged(project, BridgeProtocol.text(payload, "sessionId"),
                        action.equals("sessionDelete") || action.equals("sessionArchive") && payload.get("archived").getAsBoolean(), BridgeProtocol.text(payload, "title"));
                }
                for (String id : job.ids()) {
                    if (action.equals("diff") && reply.success()) {
                        try { IdeWorkspaceHost.showDiff(project, reply.data().getAsJsonObject("file")); webReply(id, new JsonObject(), ""); }
                        catch (java.io.IOException error) { webReply(id, null, error.getMessage()); }
                    } else { webReply(id, reply.data(), reply.success() ? "" : reply.error()); }
                }
                webQueries.complete(); drainWorkbenchQueries();
            }), inspection);
        webQuery.start();
    }

    private void editQueued(int index) {
        if (!input.getText().isBlank() && Messages.showYesNoDialog(project, "编辑任务会替换当前草稿，是否继续？",
            "编辑待执行任务", Messages.getQuestionIcon()) != Messages.YES) { return; }
        var prompt = pending.items().get(index);
        draft.clear(); draft.addAll(prompt.references()); state.model = prompt.model(); state.providerId = prompt.providerId();
        state.routeRevision = prompt.routeRevision(); state.reasoning = prompt.reasoning(); profileId = prompt.profileId();
        webAttachments.clear();
        for (String path : prompt.attachmentPaths()) { if (webAttachmentCatalog.containsKey(path)) { webAttachments.add(webAttachmentCatalog.get(path)); } }
        input.setText(prompt.text()); pending.remove(index); renderReferences(); renderQueue();
        var restored = webEvent("draftRestored"); restored.addProperty("text", prompt.text()); webEvents.add(restored);
    }

    private void saveWorkbenchSettings(String id, JsonObject json) {
        var gson = new com.google.gson.Gson();
        var data = gson.fromJson(json, CodeGhostSettings.Data.class);
        var old = CodeGhostSettings.getInstance().getState();
        boolean environmentChanged = !java.util.Objects.equals(old.executable, data.executable)
            || !java.util.Objects.equals(old.nodeExecutable, data.nodeExecutable)
            || !java.util.Objects.equals(old.proxy, data.proxy) || !java.util.Objects.equals(old.noProxy, data.noProxy)
            || !java.util.Objects.equals(old.permissionMode, data.permissionMode) || old.maxMinutes != data.maxMinutes;
        if (environmentChanged && (active != null || webQueries.mutating())) {
            throw new IllegalArgumentException("请等待执行结束后保存环境设置");
        }
        if (environmentChanged) { WorkbenchEnvironment.validate(data); }
        if (!List.of("ide", "light", "dark").contains(data.theme)
            || !List.of("zh-CN", "en").contains(data.language) || data.fontSize < 12 || data.fontSize > 22
            || !data.accent.matches("#[a-fA-F0-9]{6}")) { throw new IllegalArgumentException("外观设置无效"); }
        CodeGhostSettings.getInstance().loadState(data);
        webReply(id, gson.toJsonTree(CodeGhostSettings.getInstance().getState()).getAsJsonObject(), "");
    }

    private void probeWorkbench(String id, String kind, String path) {
        if (!List.of("cli", "node").contains(kind) || path.isBlank()) { throw new IllegalArgumentException("请选择程序路径"); }
        var validation = new CodeGhostSettings.Data();
        validation.executable = path; WorkbenchEnvironment.validate(validation);
        ApplicationManager.getApplication().executeOnPooledThread(() -> {
            try {
                String result = WorkbenchEnvironment.probe(path, kind.equals("node"));
                JsonObject data = new JsonObject(); data.addProperty("message", result); webReply(id, data, "");
            } catch (Exception error) { webReply(id, null, "程序检查未完成，请稍后重新识别。"); }
        });
    }

    private void discoverRuntime(String id, boolean automatic) {
        if (discovering) { if (!id.isBlank()) discoveryReplies.add(id); return; }
        if (active != null || webQueries.mutating()) {
            if (!automatic) { webReply(id, null, "请等待当前操作结束。"); } return;
        }
        if (!id.isBlank()) discoveryReplies.add(id);
        discovering = true; status.setText("正在识别 CodeGhost…");
        String selected = CodeGhostSettings.getInstance().getState().executable;
        ApplicationManager.getApplication().executeOnPooledThread(() -> {
            try {
                var runtime = RuntimeLocator.discover(selected);
                ui(() -> {
                    discovering = false; runtimeDiscoveryCompleted = true; CodeGhostSettings.getInstance().getState().executable = runtime.path();
                    inspection.configure(runtime.capabilities().contains("inspection-stdio")); supportsSync = runtime.capabilities().contains("sync");
                    supportsCodeIntelligence = runtime.capabilities().contains("code-workspace");
                    runtimeDescription = runtime.description(); status.setText("已连接 " + runtimeDescription);
                    var result = new JsonObject(); result.addProperty("path", runtime.path());
                    result.addProperty("message", runtimeDescription);
                    for (String replyId : discoveryReplies) webReply(replyId, result, ""); discoveryReplies.clear();
                    if (automatic && !state.sessionId.isBlank()) { browser.loadHistory(state.sessionId, null, true); }
                });
            } catch (Exception error) {
                ui(() -> { discovering = false; runtimeDiscoveryCompleted = true; status.setText("请选择已下载的 CodeGhost 程序，无需打开PC窗口。");
                    for (String replyId : discoveryReplies) webReply(replyId, null, "未找到本地核心，请选择已下载的 CodeGhost 程序；无需打开PC窗口。"); discoveryReplies.clear(); });
            }
        });
    }

    private void flushWorkbench() {
        if (workbench == null || disposed || !webReady) { return; }
        drainWorkbenchQueries();
        JsonObject data = webEvent("snapshot"); data.addProperty("workspace", project.getBasePath());
        data.addProperty("title", sessionTitle.getText()); data.addProperty("sessionId", state.sessionId);
        data.addProperty("pluginVersion", WorkbenchVersion.current());
        data.addProperty("nativeTabs", true); data.addProperty("supportsSync", supportsSync);
        data.addProperty("supportsCodeIntelligence", supportsCodeIntelligence);
        data.addProperty("draft", input.getText()); data.addProperty("running", active != null);
        data.addProperty("runtime", runtimeDescription); data.addProperty("discovering", discovering);
        data.addProperty("status", status.getText()); data.addProperty("model", state.model);
        data.addProperty("providerId", state.providerId); data.addProperty("routeRevision", state.routeRevision);
        data.addProperty("reasoning", state.reasoning);
        data.addProperty("querying", browser.busy() || webQueries.mutating() || discovering || choosingReferenceRoot);
        data.addProperty("permission", CodeGhostSettings.getInstance().getState().permissionMode);
        data.addProperty("interactionMode", state.interactionMode);
        data.addProperty("accessScope", state.accessScope.isBlank() ? CodeGhostSettings.getInstance().getState().permissionMode.equals("fullauto") ? "machine" : "project" : state.accessScope);
        if (!computerTarget.isBlank()) { var target = new JsonObject(); target.addProperty("id", computerTarget); target.addProperty("title", computerTargetTitle); data.add("computerTarget", target); }
        var gson = new com.google.gson.Gson();
        data.add("settings", gson.toJsonTree(CodeGhostSettings.getInstance().getState()));
        data.addProperty("ideDark", !JBColor.isBright());
        data.add("themeColors", WorkbenchTheme.snapshot());
        data.add("panels", CodeGhostToolWindowFactory.panels(project));
        data.add("conversations", CodeGhostToolWindowFactory.conversations(project, state.panelId));
        data.add("referenceRoots", gson.toJsonTree(referenceRoots));
        data.add("references", gson.toJsonTree(draft.references().stream().map(ContextDraft.Reference::label).toList()));
        data.add("queue", gson.toJsonTree(pending.items().stream().map(PendingPrompts.Prompt::text).toList()));
        var attachments = new com.google.gson.JsonArray();
        for (var item : webAttachments) { var metadata = item.deepCopy(); metadata.remove("content"); attachments.add(metadata); }
        data.add("attachments", attachments);
        String serialized = data.toString();
        if (!serialized.equals(webSnapshot)) { webSnapshot = serialized; workbench.emit(data); }
        persistWorkbenchState();
        var batch = new com.google.gson.JsonArray();
        synchronized (webEvents) { webEvents.forEach(batch::add); webEvents.clear(); }
        if (!batch.isEmpty()) {
            for (var event : batch) { webReplay.remember(event.getAsJsonObject()); }
            JsonObject envelope = webEvent("events"); envelope.add("events", batch); workbench.emit(envelope);
        }
    }

    private void persistWorkbenchState() {
        if (!persistenceRestored) { return; }
        if (savedQueueRevision != pending.revision()) {
            state.queueJson = WorkbenchPersistence.saveQueue(pending.items()); savedQueueRevision = pending.revision();
        }
        var retained = retainedAttachments(); var savedAttachments = new com.google.gson.JsonArray();
        String pathsIdentity = retained.stream().sorted().collect(java.util.stream.Collectors.joining("\n"));
        if (!pathsIdentity.equals(savedAttachmentPaths)) {
            for (String path : retained) {
                if (webAttachmentCatalog.containsKey(path)) { var metadata = webAttachmentCatalog.get(path).deepCopy(); metadata.remove("content"); savedAttachments.add(metadata); }
            }
            state.attachmentJson = savedAttachments.toString(); savedAttachmentPaths = pathsIdentity;
        }
        state.draftAttachmentsJson = new com.google.gson.Gson().toJson(webAttachments.stream().map(item -> BridgeProtocol.text(item, "path")).toList());
        state.referenceJson = new com.google.gson.Gson().toJson(draft.references());
    }

    private java.util.Set<String> retainedAttachments() {
        var retained = new java.util.HashSet<String>();
        for (var prompt : pending.items()) { retained.addAll(prompt.attachmentPaths()); }
        for (var attachment : webAttachments) { retained.add(BridgeProtocol.text(attachment, "path")); }
        return retained;
    }

    public boolean confirmClose() {
        if ((active != null || !pending.items().isEmpty()) && Messages.showYesNoDialog(project,
            "关闭面板将停止当前执行，草稿和待执行任务会保留，是否继续？", "关闭会话面板", Messages.getQuestionIcon()) != Messages.YES) { return false; }
        persistWorkbenchState(); state.panelOpen = false; state.closedAt = System.currentTimeMillis(); return true;
    }

    public boolean isRunning() { return active != null; }
    public void prepareConversationSwitch() {
        if (active != null || discovering || webQueries.mutating()) { throw new IllegalArgumentException("当前操作结束后可切换对话；可新建一级标签并行处理。"); }
        persistWorkbenchState();
    }
    public boolean isEmptyPanel() { persistWorkbenchState(); return active == null && PanelLifecycle.empty(state); }
    public void renamePanel(String title) { state.conversationTitle = title; }
    /** 原生标签菜单与网页菜单共用共享会话存储，不能只改一个窗口标题。 */
    public void manageSession(String action) {
        if (active != null) { throw new IllegalArgumentException("请在本轮结束后管理会话。"); }
        if (state.sessionId.isBlank()) {
            if (!action.equals("sessionRename")) { throw new IllegalArgumentException("当前是新对话，没有需要删除的历史。"); }
            String title = Messages.showInputDialog(project, "对话名称", "重命名标签", null, PanelLifecycle.title(state), null);
            if (title != null) { CodeGhostToolWindowFactory.panelAction(project, "rename", state.panelId, title); }
            return;
        }
        String sessionId = state.sessionId;
        var info = new JsonObject(); info.addProperty("action", "sessionInfo"); info.addProperty("sessionId", sessionId);
        inspectNative(info, reply -> {
            if (!reply.success() || !state.sessionId.equals(sessionId)) { return; }
            String title = action.equals("sessionRename") ? Messages.showInputDialog(project, "对话名称", "重命名对话", null,
                BridgeProtocol.text(reply.data(), "title"), null) : "";
            if (title == null) { return; }
            var mutation = new JsonObject(); mutation.addProperty("action", action); mutation.addProperty("sessionId", sessionId);
            mutation.addProperty("revision", BridgeProtocol.text(reply.data(), "revision")); mutation.addProperty("title", title);
            inspectNative(mutation, result -> { if (result.success()) { status.setText(action.equals("sessionDelete") ? "已删除共享对话" : "对话名称已同步"); } });
        });
    }

    private void inspectNative(JsonObject payload, java.util.function.Consumer<cn.modelghost.codeghost.bridge.WorkspaceQuery.Reply> callback) {
        String id = "native-" + java.util.UUID.randomUUID(); nativeReplies.put(id, callback);
        var message = new JsonObject(); message.addProperty("id", id); message.addProperty("operation", "workspace"); message.add("payload", payload);
        try { inspectWorkbench(message); }
        catch (RuntimeException error) { webReply(id, null, error.getMessage()); }
    }

    public void sharedSessionChanged(String sessionId, boolean deleted, String title) {
        if (!state.sessionId.equals(sessionId)) { return; }
        if (deleted) {
            state.sessionId = ""; state.conversationTitle = ""; sessionTitle.setText(PanelLifecycle.title(state));
            transcript.clear(); webEvents.add(webEvent("clear")); historyBefore = null;
        } else if (!title.isBlank()) { state.conversationTitle = title; sessionTitle.setText(title); }
        CodeGhostToolWindowFactory.sessionTitle(project, state.panelId, sessionTitle.getText());
    }
    public String sessionId() { return state.sessionId; }
    public void copyRoute(CodeGhostProjectState.Data target) {
        target.providerId = state.providerId; target.model = state.model; target.routeRevision = state.routeRevision; target.reasoning = state.reasoning;
    }
    public void prepareBranch(boolean retry, boolean reattach) { retryBranch = retry && !reattach; reattachBranch = reattach; }
    public JsonObject processSnapshot() { return active == null ? null : active.processSnapshot(); }
    public void stopProcess(String requestId) {
        if (active == null || !BridgeProtocol.text(active.processSnapshot(), "requestId").equals(requestId)) {
            throw new IllegalArgumentException("此任务已结束或发生变化，未停止其他任务。");
        }
        if (Messages.showYesNoDialog(project, "停止此窗口的当前任务及其托管进程？草稿和待执行任务继续保留。",
            "停止任务", Messages.getQuestionIcon()) == Messages.YES) { stop.doClick(); }
    }

    @Override
    public void dispose() {
        persistWorkbenchState();
        disposed = true;
        voiceRecorder.close();
        for (var cancellation : java.util.List.copyOf(voiceCancellations)) cancellation.close();
        voiceCancellations.clear();
        grants.clear(); referenceRoots.clear();
        timer.stop();
        browser.close();
        inspection.close();
        webQueries.clear();
        if (active != null) { active.cancel(); active = null; }
        if (webQuery != null) { webQuery.close(); webQuery = null; }
        if (workbench != null) { com.intellij.openapi.util.Disposer.dispose(workbench); }
        if (attachmentStore != null) {
            try { attachmentStore.retain(retainedAttachments()); }
            catch (java.io.IOException error) { com.intellij.openapi.diagnostic.Logger.getInstance(CodeGhostPanel.class).warn("临时附件清理未完成", error); }
        }
        if (project.getUserData(KEY) == this) { project.putUserData(KEY, null); }
    }
}
