package cn.modelghost.codeghost;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.intellij.openapi.Disposable;
import com.intellij.openapi.util.Disposer;
import com.intellij.ui.jcef.JBCefApp;
import com.intellij.ui.jcef.JBCefBrowser;
import com.intellij.ui.jcef.JBCefJSQuery;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.function.Consumer;
import javax.swing.JComponent;
import javax.swing.JPanel;
import javax.swing.JLabel;
import javax.swing.JButton;
import javax.swing.Timer;
import java.awt.BorderLayout;
import org.cef.browser.CefBrowser;
import org.cef.browser.CefFrame;
import org.cef.handler.CefRequestHandlerAdapter;
import org.cef.network.CefRequest;

/** 仅承载打包的界面与白名单消息，Agent 执行继续使用宿主的 stdio 进程。 */
public final class WorkbenchView implements Disposable {
    private final WorkbenchDocument document = new WorkbenchDocument();
    private final JBCefBrowser browser;
    private final JBCefJSQuery query;
    private final JPanel container = new JPanel(new BorderLayout());
    private final JPanel recovery = new JPanel(new BorderLayout(8, 0));
    private final JLabel status = new JLabel("正在打开 CodeGhost…");
    private final Timer startup;
    private boolean disposed;

    public static boolean supported() { return JBCefApp.isSupported(); }

    public WorkbenchView(Consumer<JsonObject> messages, Runnable fallback) throws IOException {
        String html;
        try (var stream = WorkbenchView.class.getResourceAsStream("/web/index.html")) {
            if (stream == null) { throw new IOException("工作台资源缺失"); }
            html = new String(stream.readAllBytes(), StandardCharsets.UTF_8);
        }
        browser = new JBCefBrowser();
        startup = new Timer(15000, event -> showFailure()); startup.setRepeats(false);
        query = JBCefJSQuery.create((com.intellij.ui.jcef.JBCefBrowserBase) browser);
        Disposer.register(this, browser);
        Disposer.register(this, query);
        query.addHandler(raw -> {
            try {
                if (raw.length() > 15_000_000) { throw new IllegalArgumentException("附件过大"); }
                JsonObject message = JsonParser.parseString(raw).getAsJsonObject();
                com.intellij.openapi.application.ApplicationManager.getApplication().invokeLater(() -> {
                    if (disposed) { return; }
                    if ("ready".equals(message.has("type") ? message.get("type").getAsString() : "")) {
                        startup.stop(); recovery.setVisible(false); container.revalidate();
                    }
                    if ("viewError".equals(message.has("type") ? message.get("type").getAsString() : "")) {
                        showFailure(); return;
                    }
                    messages.accept(message);
                });
                return new JBCefJSQuery.Response("ok");
            } catch (RuntimeException error) {
                return new JBCefJSQuery.Response(null, 400, "界面消息无效");
            }
        });
        browser.getJBCefClient().addRequestHandler(new CefRequestHandlerAdapter() {
            @Override public boolean onBeforeBrowse(CefBrowser source, CefFrame frame, CefRequest request,
                boolean gesture, boolean redirect) {
                return !document.allows(request.getURL()) && !request.getURL().equals("about:blank");
            }
        }, browser.getCefBrowser());
        JPanel actions = new JPanel();
        JButton reload = new JButton("重新打开");
        reload.addActionListener(event -> { status.setText("正在打开 CodeGhost…"); startup.restart(); browser.loadURL(document.url()); });
        JButton nativeView = new JButton("使用兼容界面");
        nativeView.addActionListener(event -> fallback.run());
        actions.add(reload); actions.add(nativeView);
        recovery.add(status, BorderLayout.CENTER); recovery.add(actions, BorderLayout.SOUTH);
        recovery.setBorder(javax.swing.BorderFactory.createEmptyBorder(8, 8, 8, 8));
        container.add(recovery, BorderLayout.NORTH); container.add(browser.getComponent(), BorderLayout.CENTER);
        String bridge = "window.codeghostPost=function(value){" + query.inject("JSON.stringify(value)") + "};";
        browser.loadHTML(html.replace("/*CODEGHOST_BRIDGE*/", bridge), document.url());
        startup.start();
    }

    private void showFailure() {
        startup.stop(); status.setText("界面未能打开，任务和草稿仍保留。"); recovery.setVisible(true); container.revalidate();
    }

    public JComponent component() { return container; }

    public void emit(JsonObject message) {
        if (disposed) { return; }
        browser.getCefBrowser().executeJavaScript("window.dispatchEvent(new CustomEvent('codeghost',{detail:"
            + message + "}));", document.url(), 0);
    }

    @Override public void dispose() { disposed = true; startup.stop(); }
}
