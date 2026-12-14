package cn.modelghost.codeghost.ui;

import java.awt.BorderLayout;
import java.awt.Dimension;
import java.awt.FlowLayout;
import javax.swing.BorderFactory;
import javax.swing.Icon;
import javax.swing.JButton;
import javax.swing.JLabel;
import javax.swing.JPanel;
import javax.swing.UIManager;

public final class ContextBar extends JPanel {
    private final JLabel project = compactLabel();
    private final JLabel file = compactLabel();
    private final JButton reference = new JButton("@");
    private final JButton selection = new JButton();
    private final JPanel editorRow = new JPanel(new BorderLayout(8, 0));

    public ContextBar(Runnable chooseReference, Runnable addSelection) {
        super(new BorderLayout(0, 4));
        setOpaque(false);
        JPanel projectRow = new JPanel(new BorderLayout(8, 0));
        projectRow.setOpaque(false);
        JPanel actions = new JPanel(new FlowLayout(FlowLayout.RIGHT, 2, 0));
        actions.setOpaque(false);
        reference.setToolTipText("引用项目文件或目录（不自动发送）");
        reference.getAccessibleContext().setAccessibleName("引用项目文件或目录");
        reference.addActionListener(event -> chooseReference.run());
        selection.setToolTipText("将编辑器当前选区加入本次对话，不自动发送");
        selection.addActionListener(event -> addSelection.run());
        compactButton(reference);
        compactButton(selection);
        actions.add(reference);
        projectRow.add(project, BorderLayout.CENTER);
        projectRow.add(actions, BorderLayout.EAST);
        editorRow.setOpaque(false);
        editorRow.add(file, BorderLayout.CENTER);
        editorRow.add(selection, BorderLayout.EAST);
        add(projectRow, BorderLayout.NORTH);
        add(editorRow, BorderLayout.CENTER);
    }

    public void updateContext(String name, String root, String filename, String path, Icon fileIcon, int lines) {
        project.setText(root == null ? name : "@" + root);
        project.setToolTipText(root);
        project.getAccessibleContext().setAccessibleName("当前项目：" + name);
        file.setText(filename == null ? "" : filename);
        file.setToolTipText(path);
        file.setIcon(fileIcon);
        selection.setVisible(lines > 0);
        selection.setText(lines > 0 ? "添加 " + lines + " 行" : "");
        selection.getAccessibleContext().setAccessibleName("已选择 " + lines + " 行代码，添加到对话");
        editorRow.setVisible(filename != null);
        revalidate();
        repaint();
    }

    public void setProjectIcon(Icon icon) { project.setIcon(icon); }
    public void setReferenceVisible(boolean visible) { reference.setVisible(visible); }
    public void setProjectAction(Runnable action) {
        project.setCursor(java.awt.Cursor.getPredefinedCursor(java.awt.Cursor.HAND_CURSOR));
        project.setFocusable(true);
        project.addMouseListener(new java.awt.event.MouseAdapter() {
            @Override public void mouseClicked(java.awt.event.MouseEvent event) { if (event.getButton() == java.awt.event.MouseEvent.BUTTON1) { action.run(); } }
        });
        project.getInputMap().put(javax.swing.KeyStroke.getKeyStroke("ENTER"), "choose-project");
        project.getActionMap().put("choose-project", new javax.swing.AbstractAction() {
            @Override public void actionPerformed(java.awt.event.ActionEvent event) { action.run(); }
        });
    }

    public static void compactButton(JButton button) {
        button.setBorder(BorderFactory.createEmptyBorder(4, 6, 4, 6));
        button.setBorderPainted(false);
        button.setContentAreaFilled(false);
        button.setRolloverEnabled(true);
        button.putClientProperty("JButton.buttonType", "toolBarButton");
        button.putClientProperty("html.disable", Boolean.TRUE);
    }

    private static JLabel compactLabel() {
        JLabel label = new JLabel() {
            @Override public Dimension getMinimumSize() { return new Dimension(0, getPreferredSize().height); }
        };
        label.putClientProperty("html.disable", Boolean.TRUE);
        var subdued = UIManager.getColor("Label.infoForeground");
        if (subdued != null) { label.setForeground(subdued); }
        return label;
    }
}
