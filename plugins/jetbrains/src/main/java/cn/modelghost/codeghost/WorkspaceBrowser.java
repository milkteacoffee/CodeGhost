package cn.modelghost.codeghost;

import cn.modelghost.codeghost.bridge.BridgeProtocol;
import cn.modelghost.codeghost.bridge.WorkspaceQuery;
import com.google.gson.JsonObject;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.ui.Messages;
import com.intellij.openapi.ui.popup.JBPopupFactory;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import java.util.function.BiConsumer;
import javax.swing.JComponent;

public final class WorkspaceBrowser implements AutoCloseable {
    public interface Host {
        boolean agentRunning();
        void querying(boolean loading, String status);
        void historyLoaded(JsonObject data, boolean prepend, boolean preserveDraft);
        void modelSelected();
    }
    private record Choice(String label, String id) { @Override public String toString() { return label; } }
    private final Project project;
    private final CodeGhostProjectState.Data state;
    private final Host host;
    private WorkspaceQuery query;
    private boolean closed;
    private int generation;
    private cn.modelghost.codeghost.bridge.InspectionConnection connection;
    public void setConnection(cn.modelghost.codeghost.bridge.InspectionConnection value) { connection = value; }

    private static javax.swing.ListCellRenderer<Object> literalRenderer() {
        var renderer = new javax.swing.DefaultListCellRenderer();
        renderer.putClientProperty("html.disable", Boolean.TRUE);
        return renderer;
    }

    public WorkspaceBrowser(Project project, CodeGhostProjectState.Data state, Host host) {
        this.project = project; this.state = state; this.host = host;
    }

    public boolean busy() { return query != null; }

    public void history(JComponent trigger) {
        inspect("sessions", null, null, data -> {
            var choices = new ArrayList<Choice>();
            for (var value : data.getAsJsonArray("sessions")) {
                JsonObject session = value.getAsJsonObject();
                String id = BridgeProtocol.text(session, "id");
                if (id.matches("[A-Za-z0-9_-]{1,256}")) {
                    choices.add(new Choice(BridgeProtocol.text(session, "title"), id));
                }
            }
            if (choices.isEmpty()) { host.querying(false, "本项目暂无可恢复的历史会话"); return; }
            String title = "本项目历史会话";
            if (data.get("omittedSessions").getAsInt() > 0) { title += "（最近 100 条）"; }
            JBPopupFactory.getInstance().createPopupChooserBuilder(choices).setTitle(title).setRenderer(literalRenderer())
                .setItemChosenCallback(choice -> loadHistory(choice.id(), null)).createPopup().showUnderneathOf(trigger);
        });
    }

    public void loadHistory(String sessionId, Integer before) {
        loadHistory(sessionId, before, false);
    }

    public void loadHistory(String sessionId, Integer before, boolean preserveDraft) {
        inspect("history", sessionId, before, data -> {
            if (!BridgeProtocol.text(data, "sessionId").equals(sessionId)) { throw new IllegalArgumentException("历史身份不匹配"); }
            if (!state.sessionId.equals(sessionId)) {
                var selected = state.sessions.stream().filter(entry -> entry.id.equals(sessionId)).findFirst();
                state.providerId = selected.map(entry -> entry.providerId).orElse(""); state.model = selected.map(entry -> entry.model).orElse("");
                state.routeRevision = selected.map(entry -> entry.routeRevision).orElse(""); state.reasoning = selected.map(entry -> entry.reasoning).orElse("");
            }
            host.historyLoaded(data, before != null, preserveDraft);
            state.sessionId = sessionId;
            CodeGhostProjectState.remember(state, BridgeProtocol.text(data, "title"));
        });
    }

    public void models(JComponent trigger) {
        inspect("configuration", null, null, data -> {
            var choices = new ArrayList<Choice>();
            for (var item : data.getAsJsonArray("providers")) {
                var provider = item.getAsJsonObject();
                if (!provider.get("enabled").getAsBoolean()) { continue; }
                for (var entry : provider.getAsJsonArray("models")) {
                    var selected = entry.getAsJsonObject();
                    var identity = new JsonObject(); identity.addProperty("providerId", BridgeProtocol.text(provider, "id"));
                    identity.addProperty("model", BridgeProtocol.text(selected, "id"));
                    identity.addProperty("routeRevision", BridgeProtocol.text(selected, "routeRevision"));
                    choices.add(new Choice(BridgeProtocol.text(provider, "name") + " · " + BridgeProtocol.text(selected, "id"), identity.toString()));
                }
            }
            if (choices.isEmpty()) { host.querying(false, "请先配置供应商与模型"); return; }
            JBPopupFactory.getInstance().createPopupChooserBuilder(choices).setTitle("选择执行模型").setRenderer(literalRenderer())
                .setItemChosenCallback(choice -> {
                    var selected = com.google.gson.JsonParser.parseString(choice.id()).getAsJsonObject();
                    state.providerId = BridgeProtocol.text(selected, "providerId"); state.model = BridgeProtocol.text(selected, "model");
                    state.routeRevision = BridgeProtocol.text(selected, "routeRevision"); state.reasoning = ""; host.modelSelected();
                }).createPopup().showUnderneathOf(trigger);
        });
    }

    public void agents(JComponent trigger, BiConsumer<String, String> selected) {
        inspect("agents", null, null, data -> {
            var choices = new ArrayList<Choice>();
            choices.add(new Choice("默认 Agent", ""));
            for (var value : data.getAsJsonArray("agents")) {
                JsonObject agent = value.getAsJsonObject();
                String id = BridgeProtocol.text(agent, "id");
                if (id.matches("[A-Za-z0-9_-]{1,256}")) {
                    choices.add(new Choice(BridgeProtocol.text(agent, "name"), id));
                }
            }
            JBPopupFactory.getInstance().createPopupChooserBuilder(choices)
                .setTitle(choices.size() == 1 ? "在桌面设置启用自定义 Agent 后可选择" : "选择 Agent")
                .setRenderer(literalRenderer()).setItemChosenCallback(choice -> selected.accept(choice.id(), choice.label()))
                .createPopup().showUnderneathOf(trigger);
        });
    }

    public void reasoning(JComponent trigger) {
        inspect("configuration", null, null, data -> {
            JsonObject capability = new JsonObject();
            for (var value : data.getAsJsonArray("providers")) {
                var provider = value.getAsJsonObject();
                if (!BridgeProtocol.text(provider, "id").equals(state.providerId)) { continue; }
                for (var entry : provider.getAsJsonArray("models")) {
                    var selected = entry.getAsJsonObject();
                    if (BridgeProtocol.text(selected, "id").equals(state.model) && selected.has("reasoning")) {
                        capability = selected.getAsJsonObject("reasoning");
                    }
                }
            }
            var choices = new ArrayList<Choice>();
            choices.add(new Choice("跟随运行程序默认", ""));
            String kind = BridgeProtocol.text(capability, "kind");
            if (capability.has("canDisable") && capability.get("canDisable").getAsBoolean()) { choices.add(new Choice("关闭思考", "off")); }
            if (kind.equals("toggle")) { choices.add(new Choice("开启思考", "on")); }
            if (capability.has("levels")) {
                for (var level : capability.getAsJsonArray("levels")) { choices.add(new Choice(level.getAsString() + "思考", level.getAsString())); }
            }
            String title = choices.size() == 1 ? "跟随默认 · 可在桌面模型设置确认能力" : "模型思考设置";
            JBPopupFactory.getInstance().createPopupChooserBuilder(choices).setTitle(title).setRenderer(literalRenderer())
                .setItemChosenCallback(choice -> { state.reasoning = choice.id(); host.modelSelected(); })
                .createPopup().showUnderneathOf(trigger);
        });
    }

    private void inspect(String operation, String sessionId, Integer before, Consumer<JsonObject> apply) {
        if (closed || busy() || host.agentRunning()) { return; }
        var settings = CodeGhostSettings.getInstance().getState();
        if (settings.executable.isBlank() || project.getBasePath() == null) {
            host.querying(false, "请先在设置中选择配套 CodeGhost 运行程序并打开本地项目"); return;
        }
        var request = WorkspaceQuery.request(Path.of(project.getBasePath()), operation, sessionId, before);
        int current = ++generation;
        query = new WorkspaceQuery(List.of(settings.executable, "ide", "inspect"), request, Duration.ofSeconds(180), reply ->
            ApplicationManager.getApplication().invokeLater(() -> {
                if (closed || project.isDisposed() || current != generation) { return; }
                query = null;
                host.querying(false, reply.success() ? "就绪" : reply.error());
                if (reply.success()) {
                    try { apply.accept(reply.data()); }
                    catch (RuntimeException error) { host.querying(false, "本地数据格式无效；原会话与文件未被修改"); }
                }
            }), connection);
        host.querying(true, switch (operation) {
            case "models" -> "正在读取已配置模型…";
            case "agents" -> "正在读取已启用的 Agent…";
            default -> "正在读取本地历史…";
        });
        query.start();
    }

    public void cancel() {
        generation++;
        if (query != null) { var running = query; query = null; running.close(); host.querying(false, "已取消读取"); }
    }

    @Override public void close() { closed = true; cancel(); }
}
