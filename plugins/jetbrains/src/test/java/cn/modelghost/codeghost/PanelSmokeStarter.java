package cn.modelghost.codeghost;

import com.google.gson.JsonObject;
import com.intellij.openapi.application.ApplicationStarter;
import com.intellij.openapi.project.ProjectManager;
import com.intellij.openapi.util.Disposer;
import com.intellij.ui.jcef.JBCefBrowser;
import com.intellij.ui.jcef.JBCefJSQuery;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import javax.swing.JFrame;
import javax.swing.Timer;

/** 真实 Panel + JCEF + 独立延迟 CLI，覆盖首次识别期间连续读取；不调用供应商。 */
public final class PanelSmokeStarter implements ApplicationStarter {
    private CodeGhostPanel panel;
    private JFrame frame;
    private JBCefJSQuery resultQuery;
    private boolean preReadyQueued;
    @Override public boolean isHeadless() { return false; }
    @Override public void main(List<String> args) {
        try {
            com.intellij.openapi.application.ApplicationManager.getApplication().getService(Class.forName("com.intellij.util.net.internal.ProxyMigrationService"));
            var workspace = Path.of(System.getProperty("codeghost.smoke.workspace")); Files.createDirectories(workspace);
            var project = ProjectManager.getInstance().createProject("CodeGhost independent lifecycle", workspace.toString());
            CodeGhostSettings.getInstance().getState().executable = "";
            panel = new CodeGhostPanel(project, new CodeGhostProjectState.Data(), () -> { });
            // 在 Webview 的 ready 到达前发送读取，确定性覆盖首次初始化尚未开始的窗口。
            var webMessage = CodeGhostPanel.class.getDeclaredMethod("webMessage", JsonObject.class); webMessage.setAccessible(true);
            var early = new JsonObject(); early.addProperty("type", "inspect"); early.addProperty("id", "early-query"); early.addProperty("operation", "configuration");
            webMessage.invoke(panel, early);
            var eventsField = CodeGhostPanel.class.getDeclaredField("webEvents"); eventsField.setAccessible(true);
            var events = (java.util.List<?>) eventsField.get(panel);
            if (events.stream().anyMatch(item -> item.toString().contains("early-query") && item.toString().contains("打开一次"))) {
                throw new AssertionError("初始化前的查询被提前拒绝");
            }
            preReadyQueued = true;
            var viewField = CodeGhostPanel.class.getDeclaredField("workbench"); viewField.setAccessible(true);
            var view = (WorkbenchView) viewField.get(panel);
            if (view == null) { throw new IllegalStateException("未启动 JCEF"); }
            var browserField = WorkbenchView.class.getDeclaredField("browser"); browserField.setAccessible(true);
            var browser = (JBCefBrowser) browserField.get(view);
            resultQuery = JBCefJSQuery.create((com.intellij.ui.jcef.JBCefBrowserBase) browser);
            resultQuery.addHandler(raw -> {
                var report = com.google.gson.JsonParser.parseString(raw).getAsJsonObject();
                com.intellij.openapi.application.ApplicationManager.getApplication().invokeLater(() -> finish(report, report.get("success").getAsBoolean() ? 0 : 3));
                return new JBCefJSQuery.Response("ok");
            });
            frame = new JFrame("CodeGhost independent lifecycle"); frame.setSize(700, 900); frame.setLocation(-3000, 0); frame.add(panel); frame.setVisible(true);
            var install = new Timer(300, event -> {
                String script = "if(document.querySelector('textarea')&&!window.__panelSmoke){window.__panelSmoke=true;const results={};"
                    + "window.addEventListener('codeghost',event=>{for(const item of event.detail.events||[]){if(item.type==='reply'&&item.id?.startsWith('panel-'))results[item.id]=item;}});"
                    + "document.querySelector('button[aria-label=设置]').click();setTimeout(()=>document.querySelector('button[aria-label=记忆]')?.click(),100);"
                    + "for(const id of ['panel-first','panel-second'])window.codeghostPost({type:'inspect',id,operation:'configuration'});"
                    + "window.codeghostPost({type:'inspect',id:'panel-memory',operation:'workspace',payload:{action:'memory'}});"
                    + "const tick=setInterval(()=>{const body=document.body.innerText;const count=Object.keys(results).length;"
                    + "if(count===3&&document.querySelector('.ide-management')&&!body.includes('正在读取')){document.querySelector('nav[aria-label=设置分类] button[aria-label=环境]')?.click();}"
                    + "const field=Array.from(document.querySelectorAll('label')).find(el=>el.textContent.includes('CodeGhost CLI 路径'))?.querySelector('input');"
                    + "if(count===3&&field?.value){clearInterval(tick);const success=Object.values(results).every(item=>!item.error)&&!body.includes('请等待当前操作完成');"
                    + resultQuery.inject("JSON.stringify({success,replies:results,text:body,pathFilled:!!field.value,realPanel:true,realJcef:true,syntheticRuntime:true})") + ";}},150);} ";
                browser.getCefBrowser().executeJavaScript(script, "", 0);
            }); install.start();
            var timeout = new Timer(35000, event -> finish(new JsonObject(), 5)); timeout.setRepeats(false); timeout.start();
        } catch (Throwable error) { var report = new JsonObject(); report.addProperty("error", error.toString()); finish(report, 6); }
    }
    private void finish(JsonObject report, int code) {
        report.addProperty("exitCode", code);
        report.addProperty("preReadyQueued", preReadyQueued);
        try { Files.writeString(Path.of(System.getProperty("codeghost.smoke.report")), report.toString()); }
        catch (Exception error) { error.printStackTrace(); }
        if (resultQuery != null) Disposer.dispose(resultQuery);
        if (panel != null) panel.dispose();
        if (frame != null) frame.dispose();
        System.exit(code);
    }
}
