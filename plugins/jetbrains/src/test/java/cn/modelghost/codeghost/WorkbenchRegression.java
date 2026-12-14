package cn.modelghost.codeghost;

import com.google.gson.JsonObject;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.List;

/** 检查附件快照和临时路径边界，不访问用户项目或凭据。 */
public final class WorkbenchRegression {
    private static int passed;
    private static void profileArchiveCases() throws Exception {
        Path directory = Files.createTempDirectory("codeghost-profile-fixture-");
        Path file = directory.resolve("profiles.json");
        String content = "{\"format\":\"codeghost-work-profiles\",\"version\":1,\"profiles\":[]}";
        try {
            WorkProfileArchive.write(file, content);
            check(WorkProfileArchive.read(file).equals(content), "画像JSON可导出与读回");
            boolean rejected = false;
            try { WorkProfileArchive.write(file, content); } catch (java.io.IOException expected) { rejected = true; }
            check(rejected && Files.readString(file).equals(content), "画像不覆盖已有文件");
            rejected = false;
            try { WorkProfileArchive.write(directory.resolve("bad.json"), "{}"); }
            catch (IllegalArgumentException expected) { rejected = true; }
            check(rejected, "画像拒绝非法格式");
            rejected = false;
            try { WorkProfileArchive.write(directory.resolve("bad.txt"), content); }
            catch (IllegalArgumentException expected) { rejected = true; }
            check(rejected, "画像拒绝其他扩展名");
            rejected = false;
            try { WorkProfileArchive.write(directory.resolve("large.json"), "x".repeat(2 * 1024 * 1024 + 1)); }
            catch (IllegalArgumentException expected) { rejected = true; }
            check(rejected, "画像拒绝超限内容");
        } finally { Files.deleteIfExists(file); Files.delete(directory); }
    }

    public static void main(String[] args) throws Exception {
        if (args.length == 1 && args[0].equals("--runtime-discovery")) {
            var runtime = RuntimeLocator.discover("");
            var result = new JsonObject(); result.addProperty("path", runtime.path()); result.addProperty("version", runtime.version());
            result.addProperty("history", runtime.capabilities().contains("history"));
            System.out.println(result); return;
        }
        if (args.length == 2 && args[0].equals("--runtime-file")) {
            var runtime = RuntimeLocator.inspect(Path.of(args[1]));
            check(!runtime.legacy() && runtime.capabilities().contains("history"), "真实无版本号文件通过能力识别");
            System.out.println(runtime.description() + " · " + runtime.capabilities().size() + " capabilities"); return;
        }
        historyQueueCases();
        submissionCases();
        documentCases(); replayCases();
        modelRouteCases();
        runtimeCases(); persistenceCases();
        queryCases();
        profileArchiveCases();
        VoiceRecorderRegression.run();
        themeCases();
        panelCases(); conversationCases(); clipboardCases(); attachmentBatchCases();
        Path captured;
        try (var store = new WorkbenchAttachment()) {
            JsonObject image = new JsonObject();
            image.addProperty("kind", "image"); image.addProperty("mime", "image/png");
            image.addProperty("name", "clipboard://example.png");
            image.addProperty("content", Base64.getEncoder().encodeToString(new byte[] { 1, 2, 3 }));
            var result = store.capture(image);
            captured = Path.of(result.get("path").getAsString());
            check(Files.size(captured) == 3, "图片内容保存");
            check(!result.get("name").getAsString().contains("/"), "标识不会成为文件路径");
            var text = image.deepCopy(); text.addProperty("kind", "text"); text.addProperty("mime", "text/plain");
            text.addProperty("content", "中文代码与说明");
            var plain = store.capture(text);
            check(Files.readString(Path.of(plain.get("path").getAsString())).equals("中文代码与说明"), "文本原样保留");
            var invalid = image.deepCopy(); invalid.addProperty("mime", "image/svg+xml");
            rejects(() -> store.capture(invalid));
            var corrupt = image.deepCopy(); corrupt.addProperty("content", "not-base64!");
            rejects(() -> store.capture(corrupt));
            var empty = image.deepCopy(); empty.addProperty("content", ""); rejects(() -> store.capture(empty));
        }
        check(!Files.exists(captured) && !Files.exists(captured.getParent()), "关闭面板精确删除自有附件");
        System.out.println("PASS " + passed + " IDEA attachment, document and recovery checks");
    }
    private static void submissionCases() throws Exception {
        WorkbenchSubmission.requireBinding("session", "D:/fixture", "session", "D:/fixture");
        rejects(() -> WorkbenchSubmission.requireBinding("old", "D:/fixture", "session", "D:/fixture"));
        rejects(() -> WorkbenchSubmission.requireBinding("session", "D:/old", "session", "D:/fixture"));
        var submission = new WorkbenchSubmission("request", "原始任务", 123L, "context-v1");
        submission.requireCurrent("context-v1", "原始任务");
        rejects(() -> submission.requireCurrent("context-v2", "原始任务"));
        rejects(() -> submission.requireCurrent("context-v1", "等待时的新输入"));
        check(submission.text().equals("原始任务"), "等待启动不改写原始发送快照");
    }
    private static void clipboardCases() throws Exception {
        var html = "<div data-codeghost-message-v1=\"fixture\">中文和图片</div>";
        var content = WorkbenchClipboard.content("中文和图片", html);
        check(content.isDataFlavorSupported(WorkbenchClipboard.HTML), "完整图文包含HTML格式");
        check(content.getTransferData(WorkbenchClipboard.HTML).equals(html), "HTML原样存储，不执行或读取外链");
        check(content.getTransferData(java.awt.datatransfer.DataFlavor.stringFlavor).equals("中文和图片"), "其他应用可取得纯文本");
        check(!WorkbenchClipboard.content("文字", "").isDataFlavorSupported(WorkbenchClipboard.HTML), "纯文字不伪造HTML");
        boolean unsupported = false;
        try { content.getTransferData(java.awt.datatransfer.DataFlavor.imageFlavor); }
        catch (java.awt.datatransfer.UnsupportedFlavorException error) { unsupported = true; }
        check(unsupported, "未声明格式明确拒绝");
        rejects(() -> WorkbenchClipboard.content("", "x".repeat(WorkbenchClipboard.MAX_CHARS + 1)));
    }

    private static void attachmentBatchCases() throws Exception {
        try (var store = new WorkbenchAttachment()) {
            var image = new JsonObject(); image.addProperty("kind", "image"); image.addProperty("mime", "image/png");
            image.addProperty("name", "fixture.png"); image.addProperty("content", "AQID");
            var batch = new com.google.gson.JsonArray(); for (int i = 0; i < 20; i++) { batch.add(image); }
            var captured = store.captureAll(batch, 0); check(captured.size() == 20, "一次支持20个附件");
            var parent = Path.of(captured.getFirst().get("path").getAsString()).getParent();
            batch.add(image); rejects(() -> store.captureAll(batch, 0));
            var one = new com.google.gson.JsonArray(); one.add(image);
            check(store.captureAll(one, 40L * 1024 * 1024 - 3).size() == 1, "40MiB总量边界允许");
            rejects(() -> store.captureAll(one, 40L * 1024 * 1024));
            var broken = new com.google.gson.JsonArray(); broken.add(image); var invalid = image.deepCopy();
            invalid.addProperty("content", "invalid!"); broken.add(invalid); rejects(() -> store.captureAll(broken, 0));
            try (var files = Files.list(parent)) { check(files.count() == 21, "失败精确回收本批，已有草稿附件完整保留"); }
            check(store.captureAll(one, 0).size() == 1, "失败后可以继续粘贴");
            invalid.addProperty("kind", "audio"); rejects(() -> store.capture(invalid));
        }
    }
    private static void themeCases() {
        String key = "Panel.background";
        Object previous = javax.swing.UIManager.get(key);
        try {
            javax.swing.UIManager.put(key, new java.awt.Color(0x23272C));
            var colors = WorkbenchTheme.snapshot(true);
            check(colors.get("background").getAsString().equals("#23272c"), "宿主背景按实际颜色传递");
            check(colors.size() == 8, "只传八个主题颜色字段");
            for (var color : colors.entrySet()) {
                check(color.getValue().getAsString().matches("#[0-9a-f]{6}"), "主题颜色是安全十六进制值");
            }
            check(WorkbenchTheme.snapshot(false).get("background").getAsString().equals("#23272c"), "实际颜色不因明暗回退而被覆盖");
        } finally {
            if (previous == null) { javax.swing.UIManager.getDefaults().remove(key); }
            else { javax.swing.UIManager.put(key, previous); }
        }
    }

    private static void panelCases() throws Exception {
        var root = new CodeGhostProjectState.Data();
        root.draft = "主窗口草稿"; root.providerId = "provider"; root.model = "model";
        check(PanelLifecycle.open(root).size() == 1, "初始主面板单独统计");
        var second = PanelLifecycle.create(root);
        check(second.draft.isBlank() && second.model.equals("model") && !second.panelId.equals(root.panelId), "新窗口清空草稿并继承选模");
        second.panelOpen = false; second.closedAt = 12; second.draft = "关闭草稿";
        var third = PanelLifecycle.create(root);
        check(third != second && third.draft.isBlank() && second.draft.equals("关闭草稿"), "新建不冒充恢复旧窗口");
        check(PanelLifecycle.title(third).equals("标签页 3"), "窗口序号不会因关闭重用");
        check(PanelLifecycle.reopen(root) == second && second.panelOpen, "显式恢复最近关闭草稿");
        rejects(() -> PanelLifecycle.reopen(root));
        second.panelTitle = "审查"; check(PanelLifecycle.title(second).equals("审查"), "自定义窗口名保持");
        while (PanelLifecycle.open(root).size() < 8) { PanelLifecycle.create(root); }
        rejects(() -> PanelLifecycle.create(root));
        rejects(() -> PanelLifecycle.reopen(root));
        third.panelOpen = false; third.closedAt = 14; third.draft = "暂存";
        check(PanelLifecycle.create(root).draft.isBlank() && root.panels.contains(third), "关闭草稿不占打开名额");
        var empty = new CodeGhostProjectState.Data();
        check(PanelLifecycle.empty(empty), "无内容窗口可批量关闭"); empty.referenceJson = "[{}]";
        check(!PanelLifecycle.empty(empty), "文件引用不被当成空窗口"); empty.referenceJson = "[]"; empty.draftAttachmentsJson = "[{}]";
        check(!PanelLifecycle.empty(empty), "附件不被当成空窗口");
        var queue = new PendingPrompts();
        queue.add(new PendingPrompts.Prompt("第一条", java.util.List.of(), "a", "read-only", "", ""));
        queue.add(new PendingPrompts.Prompt("第二条", java.util.List.of(), "b", "read-only", "", ""));
        queue.moveToFront(1); check(queue.items().getFirst().model().equals("b") && queue.items().size() == 2, "立即执行保留完整排队快照");
        rejects(() -> queue.moveToFront(5));
        var retained = new CodeGhostProjectState.Data();
        for (int index = 1; index <= 63; index++) {
            var item = new CodeGhostProjectState.Data(); item.panelOpen = false; item.closedAt = index; item.sessionId = "history-" + index; retained.panels.add(item);
        }
        PanelLifecycle.create(retained);
        check(retained.panels.size() == 63 && retained.panels.stream().noneMatch(item -> item.sessionId.equals("history-1")), "有历史无草稿的旧标签可回收打开名额");
        for (var item : retained.panels) { item.panelOpen = false; item.draft = "待处理"; }
        rejects(() -> PanelLifecycle.create(retained));
    }

    private static void conversationCases() throws Exception {
        var tab = new CodeGhostProjectState.Data(); tab.panelTitle = "工作台"; tab.draft = "第一份草稿";
        tab.sessionId = "history-one"; tab.conversationTitle = "项目分析"; tab.providerId = "provider";
        var child = ConversationLifecycle.create(tab, tab); child.draft = "第二份草稿";
        check(ConversationLifecycle.entries(tab).size() == 2 && ConversationLifecycle.active(tab) == child, "一级标签可包含两个二级对话");
        check(!child.panelId.equals(tab.panelId) && !child.conversationId.equals(tab.conversationId), "二级附件和草稿有独立身份");
        check(tab.draft.equals("第一份草稿") && child.providerId.equals("provider"), "新对话保留旧草稿并继承模型来源");
        check(PanelLifecycle.title(tab).equals("工作台") && ConversationLifecycle.title(tab).equals("项目分析"), "标签名称与会话名称分离");
        ConversationLifecycle.move(tab, child.conversationId, tab.conversationId);
        check(ConversationLifecycle.entries(tab).getFirst() == child, "二级拖动只重排当前标签");
        rejects(() -> ConversationLifecycle.move(tab,"missing",child.conversationId));
        child.conversationOpen = false; child.conversationClosedAt = 5;
        check(ConversationLifecycle.active(tab) == tab, "关闭选中对话回退打开窗口");
        check(ConversationLifecycle.reopen(tab) == child && child.draft.equals("第二份草稿"), "恢复二级窗口保留原草稿");
        rejects(() -> ConversationLifecycle.reopen(tab));
        while (ConversationLifecycle.entries(tab).size() < 32) { ConversationLifecycle.create(tab,tab); }
        rejects(() -> ConversationLifecycle.create(tab,tab));
        rejects(() -> ConversationLifecycle.reopen(tab));
        var retained = new CodeGhostProjectState.Data(); var closed = ConversationLifecycle.create(retained, retained);
        closed.conversationOpen = false; closed.queueJson = "[{\"text\":\"排队任务\"}]";
        check(!PanelLifecycle.empty(retained), "隐藏二级队列保护一级标签不被空窗口回收");
        var copyTab = new CodeGhostProjectState.Data(); copyTab.draft = "未发送的需求";
        copyTab.referenceJson = "[\"src/main.ts\"]"; copyTab.draftAttachmentsJson = "[{\"name\":\"demo\"}]";
        copyTab.queueJson = "[{\"text\":\"不得自动重放\"}]";
        var copied = ConversationLifecycle.duplicate(copyTab, copyTab);
        check(copied.draft.equals(copyTab.draft) && copied.referenceJson.equals(copyTab.referenceJson), "复制会话保留草稿和引用");
        check(copied.draftAttachmentsJson.equals(copyTab.draftAttachmentsJson) && copied.queueJson.equals("[]"), "复制会话保留附件但不重放队列");
        check(!copied.conversationId.equals(copyTab.conversationId), "复制会话使用独立身份");
        copyTab.sessionId = "saved"; rejects(() -> ConversationLifecycle.duplicate(copyTab, copyTab));
    }

    private static void modelRouteCases() {
        var prompt = new PendingPrompts.Prompt("原任务", java.util.List.of(), "same-model", "read-only", "", "",
            java.util.List.of(), "provider-a", "revision-a", java.util.Map.of());
        var queue = new PendingPrompts(); queue.add(prompt);
        check(queue.items().getFirst().providerId().equals("provider-a"), "队列保存供应商身份");
        var request = new cn.modelghost.codeghost.bridge.BridgeRequest(Path.of(System.getProperty("user.dir")), prompt.text(), "", false,
            "read-only", java.util.List.of(), prompt.model(), "", "", java.util.List.of(), prompt.providerId(), prompt.routeRevision(), java.util.Map.of());
        var frame = request.frame("fixture-route");
        check(frame.get("providerId").getAsString().equals("provider-a") && frame.get("routeRevision").getAsString().equals("revision-a"), "模型连接快照进入执行协议");
    }

    private static void runtimeCases() throws Exception {
        Path directory = Files.createTempDirectory("codeghost-locator-test-");
        Path portable = directory.resolve("CodeGhost.exe"), renamed = directory.resolve("我的开发助手.exe");
        Files.writeString(portable, "fixture"); Files.writeString(renamed, "fixture");
        String info = "{\"productId\":\"cn.modelghost.codeghost\",\"version\":\"0.0.5.22\",\"protocolVersion\":1,"
            + "\"capabilities\":[\"inspect\",\"configuration\",\"history\",\"model-route\"]}";
        check(RuntimeLocator.parse(portable, info).version().equals("0.0.5.22"), "无版本号文件名按协议识别版本");
        check(RuntimeLocator.parse(renamed, info).version().equals("0.0.5.22"), "改名不影响能力识别");
        rejects(() -> RuntimeLocator.parse(portable, info.replace("cn.modelghost.codeghost", "other")));
        rejects(() -> RuntimeLocator.parse(portable, info.replace("\"protocolVersion\":1", "\"protocolVersion\":2")));
        rejects(() -> RuntimeLocator.parse(portable, info.replace("\"history\",", "")));
        var chosen = RuntimeLocator.choose(java.util.List.of(portable, renamed), (path, timeout) -> {
            if (path.equals(portable)) throw new java.io.IOException("不可用候选");
            return RuntimeLocator.parse(path, info);
        });
        check(chosen.path().equals(renamed.toString()), "候选失败继续发现兼容程序");
        var preferred = RuntimeLocator.choose(java.util.List.of(portable, renamed), (path, timeout) -> path.equals(portable)
            ? new RuntimeLocator.Runtime(path.toString(), "", java.util.Set.of("inspect"), true) : RuntimeLocator.parse(path, info));
        check(!preferred.legacy(), "完整兼容程序优于旧帮助协议");
        var explicit = RuntimeLocator.choosePreferred(List.of(portable), () -> {
            throw new AssertionError("已选程序可用时不应扫描公共目录");
        }, (path, timeout) -> RuntimeLocator.parse(path, info));
        check(explicit.path().equals(portable.toString()), "显式程序直接返回，设置读取不等待公开目录枚举");
        var attempts = new java.util.concurrent.atomic.AtomicInteger();
        var recovered = RuntimeLocator.choosePreferred(List.of(portable), () -> List.of(portable, renamed), (path, timeout) -> {
            attempts.incrementAndGet();
            if (path.equals(portable)) { throw new java.io.IOException("失效显式路径"); }
            return RuntimeLocator.parse(path, info);
        });
        check(recovered.path().equals(renamed.toString()) && attempts.get() == 2, "失效路径仅尝试一次，回退不重复探测");
        var modern = RuntimeLocator.choosePreferred(List.of(portable), () -> List.of(renamed), (path, timeout) -> path.equals(portable)
            ? new RuntimeLocator.Runtime(path.toString(), "", java.util.Set.of("inspect"), true) : RuntimeLocator.parse(path, info));
        check(!modern.legacy(), "快速入口保留完整协议优于旧版的选择规则");
        check(RuntimeLocator.choosePreferred(List.of(portable), () -> List.of(renamed), (path, timeout) ->
            new RuntimeLocator.Runtime(path.toString(), "", java.util.Set.of("inspect"), true)).legacy(), "只有旧协议时完整扫描后仍可兼容");
        try {
            RuntimeLocator.choosePreferred(List.of(portable), () -> List.of(renamed), (path, timeout) -> { throw new java.io.IOException("均不可用"); });
            throw new AssertionError("不可用程序不能伪装连接成功");
        } catch (java.io.IOException expected) { check(expected.getMessage().contains("未找到"), "无兼容候选时明确失败"); }
        try {
            RuntimeLocator.choosePreferred(List.of(), () -> { throw new InterruptedException("合成取消"); }, (path, timeout) -> RuntimeLocator.parse(path, info));
            throw new AssertionError("发现取消必须传播");
        } catch (InterruptedException expected) { check(Thread.currentThread().isInterrupted(), "公开目录取消保持线程中断标记"); }
        finally { Thread.interrupted(); }
        String hello = "{\"type\":\"hello\",\"engine\":\"CodeGhost\",\"protocolVersion\":1,\"capabilities\":[\"stream\",\"model-route\",\"scoped-approval\"]}\n{\"type\":\"result\",\"success\":false}";
        check(RuntimeLocator.parseLegacy(renamed, hello).legacy(), "无 info 的旧版通过无任务握手兼容");
        try { RuntimeLocator.parseLegacy(renamed, hello.replace("model-route", "unknown")); throw new AssertionError("不得跳过固定模型连接能力"); }
        catch (java.io.IOException expected) { check(expected.getMessage().contains("旧版"), "旧版缺少能力给出准确升级说明"); }
        var badPath = new java.util.HashMap<String, String>();
        badPath.put("PATH", "invalid\u0000path" + java.io.File.pathSeparator + directory);
        check(RuntimeLocator.candidates("", badPath, directory).contains(portable), "隔离坏 PATH 段后仍发现免安装程序");
        var locations = ProgramLocations.parse("{\"programs\":[" + new com.google.gson.Gson().toJson(renamed.toString()) + "],\"directories\":[]}");
        check(RuntimeLocator.candidates("", java.util.Map.of(), directory, locations).contains(renamed), "无需PC运行或定位记录即可发现公开登记的自定义安装位置");
        var downloads = Files.createDirectory(directory.resolve("重定向下载"));
        var downloaded = Files.writeString(downloads.resolve("CodeGhost-免安装.exe"), "fixture");
        check(RuntimeLocator.candidates("", java.util.Map.of(), directory, new ProgramLocations.Locations(java.util.List.of(), java.util.List.of(downloads.toString()))).contains(downloaded), "支持系统重定向的下载目录");
        for (String invalid : java.util.List.of("{}", "[]", "{\"programs\":[1],\"directories\":[]}", "{\"programs\":[\"bad\\npath\"],\"directories\":[]}")) {
            try { ProgramLocations.parse(invalid); throw new AssertionError("应拒绝坏公开位置"); }
            catch (RuntimeException expected) { check(true, "坏公开位置不执行程序"); }
        }
        check(ProgramLocations.parse("{\"programs\":[],\"directories\":[]}").programs().isEmpty(), "缺少系统登记可安全回退");
        var cache = Files.createDirectories(directory.resolve("CodeGhost/portable-releases/" + "a".repeat(64)));
        var extracted = Files.writeString(cache.resolve("CodeGhost.exe"), "fixture");
        check(!RuntimeLocator.candidates(extracted.toString(), java.util.Map.of(), directory).contains(extracted), "旧选择的解压缓存不能绕过启动器校验");
        try { RuntimeLocator.inspect(extracted); throw new AssertionError("不能启动缓存内程序"); }
        catch (java.io.IOException expected) { check(expected.getMessage().contains("解压缓存"), "缓存位置提示重新选择稳定程序"); }
        Files.delete(extracted); Files.delete(cache); Files.delete(cache.getParent()); Files.delete(cache.getParent().getParent());
        Files.delete(downloaded); Files.delete(downloads);
        var failure = com.google.gson.JsonParser.parseString("{\"failure\":{\"code\":\"storage_unavailable\"},\"error\":\"private-details\"}").getAsJsonObject();
        check(cn.modelghost.codeghost.bridge.WorkspaceQuery.failureMessage(failure).contains("本地记录"), "存储故障不误报升级");
        check(!cn.modelghost.codeghost.bridge.WorkspaceQuery.failureMessage(failure).contains("private-details"), "不回显私有错误正文");
        Files.delete(portable); Files.delete(renamed); Files.delete(directory);
    }

    private static void queryCases() {
        var queries = new WorkbenchQueries();
        var configuration = com.google.gson.JsonParser.parseString("{\"id\":\"first\",\"operation\":\"configuration\"}").getAsJsonObject();
        queries.add(configuration);
        var first = queries.next(); check(first != null && !queries.mutating(), "后台初始化读取不锁住用户操作");
        var duplicate = configuration.deepCopy(); duplicate.addProperty("id", "second"); queries.add(duplicate);
        check(first.ids().size() == 2, "打开设置与启动读取合并回执");
        var memory = com.google.gson.JsonParser.parseString("{\"id\":\"memory\",\"operation\":\"workspace\",\"payload\":{\"action\":\"memory\"}}").getAsJsonObject();
        queries.add(memory); check(queries.next() == null, "读取排队而非报请等待");
        queries.complete(); check(queries.next().ids().getFirst().equals("memory"), "前一次读取完成后记忆页继续加载");
        check(!queries.mutating(), "记忆读取不误判为写入"); queries.complete();
        var save = com.google.gson.JsonParser.parseString("{\"id\":\"save\",\"operation\":\"configuration\",\"payload\":{\"action\":\"saveProvider\"}}").getAsJsonObject();
        queries.add(save); queries.add(save); queries.next(); check(queries.mutating(), "配置写入按顺序隔离"); queries.complete();
        check(queries.next() != null, "写入不合并吞掉单次操作"); queries.complete();
        check(queries.next() == null, "空闲时没有残留忙状态");
        var code = com.google.gson.JsonParser.parseString("{\"operation\":\"workspace\",\"payload\":{\"action\":\"codeWorkspace\",\"command\":\"status\"}}").getAsJsonObject();
        check(!WorkbenchQueries.mutation(code),"索引状态读取不阻塞发送");
        for(String command:List.of("savePolicy","clear","rebuild")) {
            code.getAsJsonObject("payload").addProperty("command",command);
            check(WorkbenchQueries.mutation(code),"索引与策略写入保序且不可合并");
        }
        var createProvider = com.google.gson.JsonParser.parseString("{\"operation\":\"configuration\",\"payload\":{\"action\":\"createProvider\"}}").getAsJsonObject();
        check(WorkbenchQueries.mutation(createProvider), "创建渠道必须保序，不能按只读合并");
        var gitRemote = com.google.gson.JsonParser.parseString("{\"operation\":\"workspace\",\"payload\":{\"action\":\"gitRemote\",\"command\":\"git_pull\"}}").getAsJsonObject();
        check(WorkbenchQueries.mutation(gitRemote), "远程Git下载必须保序且禁止只读合并");
        var catalog=com.google.gson.JsonParser.parseString("{\"operation\":\"configuration\",\"payload\":{\"action\":\"refreshModels\"}}").getAsJsonObject();
        check(WorkbenchQueries.mutation(catalog),"手动目录刷新隔离在途任务");
        var enhance = new com.google.gson.JsonObject(); enhance.addProperty("operation", "workspace");
        var enhancePayload = new com.google.gson.JsonObject(); enhancePayload.addProperty("action", "enhancePrompt");
        enhance.add("payload", enhancePayload);
        check(WorkbenchQueries.mutation(enhance), "付费增强不能只读合并或自动重试");
        var voice = com.google.gson.JsonParser.parseString("{\"id\":\"voice-one\",\"operation\":\"workspace\",\"payload\":{\"action\":\"voiceInput\",\"token\":\"voice-token\",\"command\":\"transcribe\"}}").getAsJsonObject();
        check(WorkbenchQueries.mutation(voice), "语音请求不得合并或重放");
        var voiceQueries = new WorkbenchQueries(); voiceQueries.add(enhance); voiceQueries.add(voice);
        voiceQueries.next(); check(!voiceQueries.cancelVoice("voice-one"), "取消排队语音不停止另一个请求");
        voiceQueries.complete(); check(voiceQueries.next() == null, "排队语音取消后不会再执行");
        voiceQueries.add(voice); voiceQueries.next();
        check(voiceQueries.voiceToken("voice-one").equals("voice-token"), "取消携带所属语音标记");
        check(voiceQueries.cancelVoice("voice-one") && !voiceQueries.cancelVoice("unrelated"), "只取消对应语音查询");
        var personalization = new JsonObject(); var personalizationPayload = new JsonObject(); var personalizationRequest = new JsonObject();
        personalizationPayload.addProperty("action", "personalization"); personalizationPayload.add("request", personalizationRequest);
        personalization.add("payload", personalizationPayload);
        personalizationRequest.addProperty("command", "read");
        check(!WorkbenchQueries.mutation(personalization), "个性化读取仍是可合并的只读操作");
        for (String command : List.of("save", "selectMain")) {
            personalizationRequest.addProperty("command", command);
            check(WorkbenchQueries.mutation(personalization), "个性化保存与选模保序，不能按只读合并");
        }
        var external = new JsonObject(); var externalPayload = new JsonObject(); var cliRequest = new JsonObject();
        externalPayload.addProperty("action", "externalAgent"); externalPayload.add("request", cliRequest); external.add("payload", externalPayload);
        for (String command : List.of("start", "save", "probe")) {
            cliRequest.addProperty("command", command);
            check(WorkbenchQueries.mutation(external), "CLI 启动与保存按写操作排队，不合并付费任务");
        }
        for (String command : List.of("read", "status", "stop")) {
            cliRequest.addProperty("command", command);
            check(!WorkbenchQueries.mutation(external), "CLI 读取与准确停止不被在途 Agent 设置屏障阻断");
        }
    }

    private static void persistenceCases() throws Exception {
        Path root = Files.createTempDirectory("codeghost-panel-persistence-");
        var store = new WorkbenchAttachment(root, "panel-one");
        var attachment = new JsonObject(); attachment.addProperty("kind", "text"); attachment.addProperty("mime", "text/plain");
        attachment.addProperty("content", "用户附件快照"); attachment.addProperty("name", "note.txt");
        var captured = store.capture(attachment); String path = captured.get("path").getAsString();
        var prompt = new PendingPrompts.Prompt("重启后继续", java.util.List.of(), "same-model", "read-only", "", "", java.util.List.of(path), "provider-one", "revision-one", java.util.Map.of());
        String json = WorkbenchPersistence.saveQueue(java.util.List.of(prompt));
        store.retain(java.util.Set.of(path));
        var reopened = new WorkbenchAttachment(root, "panel-one");
        var restored = WorkbenchPersistence.restoreQueue(json, reopened);
        check(restored.size() == 1 && restored.getFirst().providerId().equals("provider-one"), "队列重启保留选模与文本");
        check(Files.readString(Path.of(restored.getFirst().attachmentPaths().getFirst())).equals("用户附件快照"), "队列附件跨重启原样保留");
        check(!reopened.owns(root.resolve("outside.txt").toString()), "拒绝面板外附件");
        rejects(() -> WorkbenchPersistence.restoreQueue(json.replace(path.replace("\\", "\\\\"), "D:/outside.txt"), reopened));
        reopened.retain(java.util.Set.of()); check(!Files.exists(Path.of(path)), "移除任务后精确清理自有缓存");
        Files.delete(root);
    }

    private static void documentCases() {
        var document = new WorkbenchDocument();
        check(document.allows(document.url()), "允许 JCEF 内存 file 文档");
        check(document.allows(document.url() + "#heading"), "允许正文内跳转");
        check(!document.allows("https://codeghost.local/"), "拒绝远程顶层页面");
        check(!document.allows(document.url() + "/../other"), "拒绝相邻本机路径");
        check(!document.allows(new WorkbenchDocument().url()), "面板文档互不混用");
        check(!document.allows(null), "空地址拒绝");
    }

    private static void replayCases() {
        var replay = new WorkbenchReplay(); var turn = new JsonObject(); turn.addProperty("type", "turn"); turn.addProperty("text", "原任务");
        replay.remember(turn); turn.addProperty("text", "外部修改");
        check(replay.events().get(0).getAsJsonObject().get("text").getAsString().equals("原任务"), "恢复记录独立快照");
        var reply = new JsonObject(); reply.addProperty("type", "reply"); replay.remember(reply);
        check(replay.events().size() == 1, "不回放已经完成的操作回执");
        var context = new JsonObject(); context.addProperty("type", "contextAdded"); replay.remember(context);
        check(replay.events().size() == 1, "重载不重复追加文件引用或抢走输入焦点");
        var clear = new JsonObject(); clear.addProperty("type", "clear"); replay.remember(clear);
        check(replay.events().size() == 1, "新会话移除原展示记录");
        var large = new JsonObject(); large.addProperty("type", "text"); large.addProperty("text", "x".repeat(1_000_001)); replay.remember(large);
        check(replay.events().get(0).getAsJsonObject().get("type").getAsString().equals("replayOmitted"), "恢复超限有省略说明");
    }

    private static void historyQueueCases() throws Exception {
        var pending = new PendingPrompts();
        pending.requireEmptyForHistory();
        check(pending.items().isEmpty(), "空队列允许历史切换");
        var prompt = new PendingPrompts.Prompt("保留原会话", java.util.List.of(), "", "read-only", "", "");
        pending.add(prompt);
        rejects(pending::requireEmptyForHistory);
        check(pending.items().getFirst().equals(prompt), "拒绝历史切换时保留待执行任务");
        pending.remove(0);
        pending.requireEmptyForHistory();
        pending.add(prompt); pending.clear(); pending.requireEmptyForHistory();
        check(pending.items().isEmpty(), "队列移除或清空后允许历史切换");
    }

    private static void check(boolean passed, String label) {
        if (!passed) { throw new AssertionError(label); }
        WorkbenchRegression.passed++;
    }
    private static void rejects(Attempt action) throws Exception {
        try { action.run(); }
        catch (IllegalArgumentException error) { passed++; return; }
        throw new AssertionError("无效附件应被拒绝");
    }
    private interface Attempt { void run() throws Exception; }
}
