package cn.modelghost.codeghost;

import com.google.gson.JsonObject;
import com.intellij.openapi.application.ApplicationStarter;
import com.intellij.openapi.util.Disposer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import javax.swing.JFrame;
import javax.swing.Timer;

/** 在隔离 IDEA 配置中执行真实 JCEF 启动检查；仅测试插件注册，不进入发行包。 */
public final class JcefSmokeStarter implements ApplicationStarter {
    private WorkbenchView view;
    private JFrame frame;
    private int ready;
    @Override public boolean isHeadless() { return false; }
    @Override public void main(List<String> args) {
        try {
            com.intellij.openapi.application.ApplicationManager.getApplication().getService(Class.forName("com.intellij.util.net.internal.ProxyMigrationService"));
            view = new WorkbenchView(message -> {
                String type = message.has("type") ? message.get("type").getAsString() : "";
                if (type.equals("ready")) {
                    ready++;
                    var snapshot = new JsonObject(); snapshot.addProperty("type", "snapshot");
                    snapshot.addProperty("workspace", "D:/isolated-codeghost-smoke"); snapshot.addProperty("title", "启动检查");
                    snapshot.addProperty("sessionId", ""); snapshot.addProperty("draft", "独立检查草稿");
                    snapshot.addProperty("running", false); snapshot.addProperty("querying", false); snapshot.addProperty("status", "已连接");
                    snapshot.addProperty("model", ""); snapshot.addProperty("permission", "read-only"); snapshot.addProperty("ideDark", true);
                    snapshot.add("themeColors", WorkbenchTheme.snapshot());
                    snapshot.add("attachments", new com.google.gson.JsonArray()); snapshot.add("references", new com.google.gson.JsonArray());
                    snapshot.add("queue", new com.google.gson.JsonArray());
                    snapshot.add("settings", com.google.gson.JsonParser.parseString("{\"executable\":\"\",\"nodeExecutable\":\"\",\"proxy\":\"\",\"noProxy\":\"localhost\",\"theme\":\"ide\",\"language\":\"zh-CN\",\"fontSize\":14,\"accent\":\"#54a8ef\",\"maxMinutes\":30,\"permissionMode\":\"read-only\"}"));
                    view.emit(snapshot);
                    Timer rendered = new Timer(600, event -> {
                        try {
                            cef().getCefBrowser().executeJavaScript("window.codeghostPost({type:'smokeResult',input:document.querySelectorAll('textarea').length,text:document.body.innerText,url:location.href,hostBackground:getComputedStyle(document.documentElement).getPropertyValue('--ide-background').trim(),narrowNoOverflow:document.querySelector('.ide-workbench').scrollWidth<=innerWidth,modelRow:getComputedStyle(document.querySelector('.cg-model-trigger')).display})", "", 0);
                        } catch (Exception error) { finish(new JsonObject(), 7); }
                    }); rendered.setRepeats(false); rendered.start();
                }
                if (type.equals("smokeResult")) {
                    if (!message.has("input") || message.get("input").getAsInt() != 1
                        || !message.get("hostBackground").getAsString().equals(WorkbenchTheme.snapshot().get("background").getAsString())
                        || !message.get("narrowNoOverflow").getAsBoolean() || !message.get("modelRow").getAsString().equals("flex")) { finish(message, 3); }
                    else if (ready >= 2) { finish(message, 0); }
                    else {
                        try { cef().getCefBrowser().reload(); }
                        catch (Exception error) { finish(message, 8); }
                    }
                }
            }, () -> finish(new JsonObject(), 4));
            frame = new JFrame("CodeGhost 独立 JCEF 验证"); frame.setSize(360, 800); frame.setLocation(-3000, 0);
            frame.add(view.component()); frame.setVisible(true);
            Timer timeout = new Timer(25000, event -> finish(new JsonObject(), 5)); timeout.setRepeats(false); timeout.start();
        } catch (Exception error) {
            var result = new JsonObject(); result.addProperty("error", error.toString()); finish(result, 6);
        }
    }

    private com.intellij.ui.jcef.JBCefBrowser cef() throws Exception {
        var field = WorkbenchView.class.getDeclaredField("browser"); field.setAccessible(true);
        return (com.intellij.ui.jcef.JBCefBrowser) field.get(view);
    }

    private void finish(JsonObject report, int code) {
        report.addProperty("exitCode", code); report.addProperty("ready", ready); report.addProperty("realJcef", true);
        try { Files.writeString(Path.of(System.getProperty("codeghost.smoke.report")), report.toString()); }
        catch (Exception error) { error.printStackTrace(); }
        if (view != null) Disposer.dispose(view);
        if (frame != null) frame.dispose();
        System.exit(code);
    }
}
