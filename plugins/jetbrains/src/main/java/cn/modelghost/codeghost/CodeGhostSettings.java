package cn.modelghost.codeghost;

import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.components.PersistentStateComponent;
import com.intellij.openapi.components.State;
import com.intellij.openapi.components.Storage;
import org.jetbrains.annotations.NotNull;

@State(name = "CodeGhostSettings", storages = @Storage("codeghost.xml"))
public final class CodeGhostSettings implements PersistentStateComponent<CodeGhostSettings.Data> {
    public static final class Data {
        public int schemaVersion;
        public String executable = "";
        public int maxMinutes = 360;
        public String permissionMode = "confirm-changes";
        public String nodeExecutable = "";
        public String proxy = "";
        public String noProxy = "localhost,127.0.0.1,::1";
        public String theme = "ide";
        public String language = "zh-CN";
        public int fontSize = 14;
        public String accent = "#54a8ef";
    }

    private Data data = new Data();

    public static CodeGhostSettings getInstance() {
        return ApplicationManager.getApplication().getService(CodeGhostSettings.class);
    }

    @Override
    public @NotNull Data getState() { return data; }

    @Override
    public void loadState(@NotNull Data state) {
        if (state.schemaVersion < 2 && state.maxMinutes == 30) { state.maxMinutes = 360; }
        state.schemaVersion = 2;
        state.maxMinutes = Math.max(1, Math.min(1440, state.maxMinutes));
        if (state.permissionMode == null || !java.util.List.of("read-only", "confirm-changes", "safe", "ask-all", "plan", "fullauto").contains(state.permissionMode)) {
            state.permissionMode = "confirm-changes";
        }
        data = state;
    }
}
