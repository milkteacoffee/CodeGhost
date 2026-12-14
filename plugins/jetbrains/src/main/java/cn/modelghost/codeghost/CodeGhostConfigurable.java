package cn.modelghost.codeghost;

import com.intellij.openapi.fileChooser.FileChooserDescriptorFactory;
import com.intellij.openapi.options.Configurable;
import com.intellij.openapi.options.ConfigurationException;
import com.intellij.openapi.ui.TextFieldWithBrowseButton;
import com.intellij.util.ui.JBUI;
import java.awt.BorderLayout;
import java.awt.GridLayout;
import java.nio.file.Path;
import javax.swing.JComponent;
import javax.swing.JLabel;
import javax.swing.JPanel;
import javax.swing.JSpinner;
import javax.swing.SpinnerNumberModel;
import org.jetbrains.annotations.NotNull;

public final class CodeGhostConfigurable implements Configurable {
    private TextFieldWithBrowseButton executable;
    private JSpinner minutes;
    private javax.swing.JComboBox<String> permission;
    private static final String[] MODES = {"confirm-changes", "safe", "ask-all", "read-only", "plan", "fullauto"};

    @Override
    public @NotNull String getDisplayName() { return "CodeGhost"; }

    @Override
    public JComponent createComponent() {
        executable = new TextFieldWithBrowseButton();
        executable.addBrowseFolderListener(null,
            FileChooserDescriptorFactory.singleFile().withTitle("选择 CodeGhost 运行程序"));
        minutes = new JSpinner(new SpinnerNumberModel(360, 1, 1440, 30));
        permission = new javax.swing.JComboBox<>(new String[] {"每次更改前确认", "自动允许安全操作", "手动审批全部工具", "只读分析", "先看计划", "放手去做"});
        JPanel fields = new JPanel(new GridLayout(0, 1, 0, JBUI.scale(10)));
        fields.add(new JLabel("CodeGhost 可执行文件"));
        fields.add(executable);
        fields.add(new JLabel("单次最长运行时间（分钟，1–1440）"));
        fields.add(minutes);
        fields.add(new JLabel("默认权限策略"));
        fields.add(permission);
        fields.add(new JLabel("命令、删除、预算和项目强制审批不会被会话授权跳过。"));
        fields.add(new JLabel("模型和密钥沿用桌面版设置；插件不单独保存密钥。"));
        JPanel panel = new JPanel(new BorderLayout());
        panel.setBorder(JBUI.Borders.empty(16));
        panel.add(fields, BorderLayout.NORTH);
        reset();
        return panel;
    }

    @Override
    public boolean isModified() {
        var saved = CodeGhostSettings.getInstance().getState();
        return !saved.executable.equals(executable.getText().trim()) || saved.maxMinutes != (int) minutes.getValue()
            || !saved.permissionMode.equals(MODES[permission.getSelectedIndex()]);
    }

    @Override
    public void apply() throws ConfigurationException {
        String candidate = executable.getText().trim();
        if (!candidate.isEmpty()) {
            try {
                Path file = Path.of(candidate);
                if (!file.isAbsolute()
                    || candidate.matches("(?i).*\\.(bat|cmd|ps1|sh)$")) {
                    throw new ConfigurationException("请选择官方 CodeGhost 可执行文件的绝对路径，不支持脚本");
                }
            } catch (java.nio.file.InvalidPathException error) {
                throw new ConfigurationException("运行程序路径无效");
            }
        }
        var saved = CodeGhostSettings.getInstance().getState();
        saved.executable = candidate;
        saved.maxMinutes = (int) minutes.getValue();
        saved.permissionMode = MODES[permission.getSelectedIndex()];
    }

    @Override
    public void reset() {
        var saved = CodeGhostSettings.getInstance().getState();
        executable.setText(saved.executable);
        minutes.setValue(saved.maxMinutes);
        permission.setSelectedIndex(Math.max(0, java.util.Arrays.asList(MODES).indexOf(saved.permissionMode)));
    }

    @Override
    public void disposeUIResources() {
        if (executable != null) { executable.dispose(); }
        executable = null;
        minutes = null;
        permission = null;
    }
}
