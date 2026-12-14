package cn.modelghost.codeghost.ui;

import java.awt.BorderLayout;
import java.awt.FlowLayout;
import java.util.function.Consumer;
import javax.swing.BorderFactory;
import javax.swing.JButton;
import javax.swing.JPanel;
import javax.swing.JScrollPane;
import javax.swing.JTextArea;
import javax.swing.UIManager;

public final class ApprovalCard extends JPanel {
    private final JTextArea description = new JTextArea(2, 0);
    private final JTextArea preview = new JTextArea(4, 0);
    private final JButton once = new JButton("允许一次");
    private final JButton session = new JButton("本会话允许同类修改");
    private final JButton reject = new JButton("拒绝");

    public ApprovalCard(Consumer<String> decide) {
        super(new BorderLayout(0, 8));
        setBorder(BorderFactory.createEmptyBorder(12, 12, 12, 12));
        var background = UIManager.getColor("TextField.background");
        if (background != null) { setBackground(background); }
        for (JTextArea field : new JTextArea[] { description, preview }) {
            field.setEditable(false); field.setLineWrap(true); field.setWrapStyleWord(true);
            field.setOpaque(false); field.setBorder(BorderFactory.createEmptyBorder());
        }
        JPanel actions = new JPanel(new FlowLayout(FlowLayout.LEFT, 4, 0));
        actions.setOpaque(false);
        once.addActionListener(event -> decide.accept("approve"));
        session.addActionListener(event -> decide.accept("approve-session"));
        reject.addActionListener(event -> decide.accept("reject"));
        session.setToolTipText("仅本项目、当前会话的同种文件操作；命令、删除、预算和强制审批不受影响，重开 IDE 后失效");
        for (JButton button : new JButton[] { once, session, reject }) {
            ContextBar.compactButton(button); actions.add(button);
        }
        JScrollPane scroll = new JScrollPane(preview);
        scroll.setBorder(BorderFactory.createEmptyBorder());
        scroll.setOpaque(false); scroll.getViewport().setOpaque(false);
        add(description, BorderLayout.NORTH); add(scroll, BorderLayout.CENTER); add(actions, BorderLayout.SOUTH);
        setVisible(false);
    }

    public void showRequest(String summary, String details, boolean eligible, boolean highRisk) {
        description.setText((highRisk ? "需单独确认 · " : "待确认 · ") + summary.substring(0, Math.min(400, summary.length())));
        preview.setText(details); preview.setCaretPosition(0);
        session.setVisible(eligible);
        for (JButton button : new JButton[] { once, session, reject }) { button.setEnabled(true); }
        setVisible(true); revalidate(); repaint();
    }

    public void pending() {
        for (JButton button : new JButton[] { once, session, reject }) { button.setEnabled(false); }
    }
}
